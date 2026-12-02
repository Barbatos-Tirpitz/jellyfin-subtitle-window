import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { interpretManual, pageAssRequest } from "../extension/model.mjs";

const origin = "https://jellyfin.example:8096";
const token = "test-token-never-returned";
const playing = {
  Id: "session", UserId: "user", DeviceId: "device", NowPlayingItem: { Id: "item" },
  PlayState: { MediaSourceId: "source", PlayMethod: "DirectPlay" }
};
const events = [
  { StartPositionTicks: 10000000, EndPositionTicks: 40000000, Text: "First" },
  { StartPositionTicks: 50000000, EndPositionTicks: 80000000, Text: "Second" }
];
const metadata = {
  Id: "item", VideoType: "VideoFile", MediaSources: [{
    Id: "source", VideoType: "VideoFile", Protocol: "File",
    IsRemote: false, IsInfiniteStream: false, IsoType: null
  }]
};
const staticUrl = `${origin}/Videos/item/stream.mkv?Static=true&MediaSourceId=source`;

async function fixture(run) {
  const keys = ["location", "document", "MutationObserver", "crypto", "ApiClient", "fetch", "__subtitleWindowVideoIdentity"];
  const saved = new Map(keys.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  const listeners = {};
  const textTracks = [];
  textTracks.addEventListener = (event, listener) => { (listeners[event] ||= []).push(listener); };
  const video = {
    currentSrc: `${staticUrl}&ApiKey=${token}`,
    textTracks, getAttribute: () => null, querySelectorAll: () => [],
    addEventListener: () => {}, contains: () => false
  };
  const env = { video, sessions: [playing], metadata: structuredClone(metadata), events, calls: [], token, server: origin, user: "user", device: "device",
    trackEvent: event => { for (const listener of listeners[event] || []) listener(); } };
  const set = (key, value) => Object.defineProperty(globalThis, key, { value, writable: true, configurable: true });
  set("location", { origin });
  set("document", { querySelectorAll: () => env.videos || [video] });
  set("MutationObserver", class {
    constructor(callback) { this.callback = callback; }
    observe() {}
    takeRecords() { return []; }
  });
  let id = 0;
  set("crypto", { getRandomValues: bytes => { bytes.fill(++id); return bytes; } });
  set("ApiClient", {
    serverAddress: () => env.server, accessToken: () => env.token,
    getCurrentUserId: () => env.user, deviceId: () => env.device
  });
  set("fetch", async (url, options) => {
    env.calls.push({ url, options });
    if (env.onFetch) await env.onFetch(url);
    if (env.response) return env.response(url);
    const data = url.includes("/Sessions?") ? env.sessions :
      url.includes("/Items/") ? env.metadata : { TrackEvents: env.events };
    return new Response(JSON.stringify(data), { status: 200 });
  });
  delete globalThis.__subtitleWindowVideoIdentity;
  try { await run(env); }
  finally {
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  }
}

test("manual index requests only the chosen stream and converts ticks for playback", async () => {
  await fixture(async env => {
    const result = await pageAssRequest(origin, "load", 3, null);
    assert.deepEqual(result.cues, [
      { start: 1, end: 4, text: "First" }, { start: 5, end: 8, text: "Second" }
    ]);
    assert.equal(env.calls.length, 5);
    assert.equal(env.calls[1].url, `${origin}/Items/item?userId=user&Fields=MediaSources`);
    assert.equal(env.calls[2].url, `${origin}/Videos/item/source/Subtitles/3/0/Stream.json`);
    for (const call of env.calls) {
      assert.equal(call.options.redirect, "error");
      assert.equal(call.options.credentials, "same-origin");
      assert.equal(call.options.headers.Authorization, `MediaBrowser Token="${token}"`);
      assert.ok(!call.url.includes(token));
      assert.ok(!call.url.includes("private=secret"));
    }
    assert.ok(!JSON.stringify(result).includes(token));
    assert.ok(!JSON.stringify(result).includes(env.video.currentSrc));
    assert.equal(result.sessionId, undefined);
    assert.equal(result.userId, undefined);
    assert.equal(result.deviceId, undefined);
    const snapshot = { videoCount: 1, time: 1, paused: true };
    assert.equal(interpretManual(snapshot, { ...result, index: 3 }).active[0].text, "First");
    assert.equal(interpretManual({ ...snapshot, time: 4 }, result).active.length, 0);
    assert.equal(interpretManual({ ...snapshot, time: 5 }, result).active[0].text, "Second");
    assert.equal(interpretManual({ videoCount: 0 }, result).status, "no-video");
  });
});

test("invalid index, origin and ambiguous sessions fail without selecting a track", async () => {
  await fixture(async env => {
    assert.equal((await pageAssRequest(origin, "load", -1, null)).error, "invalid-index");
    assert.equal((await pageAssRequest(origin, "load", 1.5, null)).error, "invalid-index");
    globalThis.location.origin = "https://other.example";
    assert.equal((await pageAssRequest(origin, "load", 0, null)).error, "origin-mismatch");
    globalThis.location.origin = origin;
    env.server = "https://other.example";
    assert.equal((await pageAssRequest(origin, "load", 0, null)).error, "origin-mismatch");
    env.server = `${origin}/proxy`;
    assert.equal((await pageAssRequest(origin, "load", 0, null)).error, "origin-mismatch");
    assert.equal(env.calls.length, 0);
    env.server = origin;
    env.sessions = [playing, playing];
    assert.equal((await pageAssRequest(origin, "load", 0, null)).error, "ambiguous-session");
    assert.equal(env.calls.length, 1);
    env.sessions = [{ ...playing, PlayState: { ...playing.PlayState, PlayMethod: "Transcode" } }];
    assert.equal((await pageAssRequest(origin, "load", 0, null)).error, "unsupported-playback");
    env.videos = [];
    assert.equal((await pageAssRequest(origin, "load", 0, null)).error, "no-video");
    env.videos = [env.video, env.video];
    assert.equal((await pageAssRequest(origin, "load", 0, null)).error, "ambiguous-video");
  });
});

test("HTTP errors, invalid JSON and oversized responses fail closed", async () => {
  await fixture(async env => {
    env.response = () => new Response("", { status: 401 });
    assert.equal((await pageAssRequest(origin, "load", 0, null)).error, "auth-error");
    env.response = () => new Response("{");
    assert.equal((await pageAssRequest(origin, "load", 0, null)).error, "invalid-response");
    env.response = () => new Response("x".repeat(8 * 1024 * 1024 + 1));
    assert.equal((await pageAssRequest(origin, "load", 0, null)).error, "invalid-response");
  });
});

test("malformed and oversized event data is rejected", async () => {
  await fixture(async env => {
    for (const bad of [
      [], [{ ...events[0], Text: {} }], [{ ...events[0], Text: "x".repeat(10001) }],
      [{ ...events[0], StartPositionTicks: -1 }],
      [{ ...events[0], EndPositionTicks: 10000000 }],
      [{ ...events[0], EndPositionTicks: Number.MAX_SAFE_INTEGER + 1 }],
      Array(20001).fill(events[0])
    ]) {
      env.events = bad;
      assert.equal((await pageAssRequest(origin, "load", 0, null)).error, "invalid-response");
    }
  });
});

test("video and session changes during or after loading invalidate results", async () => {
  await fixture(async env => {
    env.onFetch = url => { if (url.includes("/Subtitles/")) env.video.currentSrc = "replacement"; };
    assert.equal((await pageAssRequest(origin, "load", 0, null)).error, "identity-changed");
    env.video.currentSrc = staticUrl;
    env.onFetch = url => {
      if (url.includes("/Subtitles/")) env.sessions = [{ ...playing, NowPlayingItem: { Id: "other" } }];
    };
    assert.equal((await pageAssRequest(origin, "load", 0, null)).error, "unsupported-source");
    env.sessions = [playing];
    env.onFetch = null;
    const result = await pageAssRequest(origin, "load", 0, null);
    assert.ok(result.cues);
    env.sessions = [{ ...playing, NowPlayingItem: { Id: "other" } }];
    assert.equal((await pageAssRequest(origin, "session", null, result)).error, "unsupported-source");
    env.video.currentSrc = "another-replacement";
    assert.equal((await pageAssRequest(origin, "identity", null, result)).error, "identity-changed");
    const newIdentity = await pageAssRequest(origin, "identity", null, null);
    env.video.srcObject = {};
    assert.equal((await pageAssRequest(origin, "identity", null, newIdentity)).error, "identity-changed");
  });
});

test("only an unambiguous same-origin DirectPlay item and source URL is accepted", async () => {
  await fixture(async env => {
    env.video.currentSrc = `${origin}/videos/%69TEM/STREAM.MKV?mEdIaSoUrCeId=SOURCE&STATIC=TRUE&DeviceId=device&Tag=tag#t=10`;
    assert.ok((await pageAssRequest(origin, "load", 0, null)).cues);
    for (const source of [
      "", "not a URL", "blob:https://jellyfin.example/id", "https://other.example/Videos/item/stream?MediaSourceId=source",
      `${origin}/Videos/item-extra/stream?MediaSourceId=source`,
      `${origin}/Videos/other/stream?MediaSourceId=source`,
      `${origin}/Videos/item/stream`, `${origin}/Videos/item/stream?MediaSourceId=`,
      `${origin}/Videos/item/stream?MediaSourceId=other`,
      `${origin}/Videos/item/stream?MediaSourceId=source&mediasourceid=source`,
      `${origin}/Videos/item/Videos/item/stream?MediaSourceId=source`,
      `${origin}/Videos/%ZZ/stream?MediaSourceId=source`,
      `${origin}/prefix/Videos/item/stream.mkv?Static=true&MediaSourceId=source`,
      `${origin}/Videos/item/master.m3u8?Static=true&MediaSourceId=source`,
      `${origin}/Videos/item/stream.m3u8?Static=true&MediaSourceId=source`,
      `${origin}/Videos/item/stream.mkv?MediaSourceId=source`,
      `${staticUrl}&StartTimeTicks=10000000`,
      `${staticUrl}&PlaySessionId=abc`,
      `${staticUrl}&DeviceId=other`,
      `${staticUrl}&LiveStreamId=abc`,
      `${staticUrl}&unknown=x`,
      `${staticUrl}&static=true`,
      `${staticUrl}&MediaSourceId=source`,
      `${origin}/Videos/item/stream.mkv?Static=false&MediaSourceId=source`,
      `${origin}/Videos/item/stream.mkv?Static=&MediaSourceId=source`,
      `${staticUrl}&tag=%ZZ`,
      `${staticUrl}&apikey=`,
      `${staticUrl}&&tag=test`
    ]) {
      env.video.currentSrc = source;
      const before = env.calls.length;
      const result = await pageAssRequest(origin, "load", 0, null);
      assert.equal(result.error, "unsupported-source");
      assert.equal(env.calls.length - before, 1);
      assert.ok(!JSON.stringify(result).includes(token));
      if (source) assert.ok(!JSON.stringify(result).includes(source));
    }
    env.video.currentSrc = staticUrl;
    env.sessions = [{ ...playing, PlayState: { PlayMethod: "DirectPlay" } }];
    assert.equal((await pageAssRequest(origin, "load", 0, null)).error, "missing-identity");
    env.sessions = [{ ...playing, Id: "" }];
    assert.equal((await pageAssRequest(origin, "load", 0, null)).error, "missing-identity");
  });
});

test("metadata must independently establish one local finite video file before and after cues", async () => {
  await fixture(async env => {
    const source = metadata.MediaSources[0];
    for (const item of [
      { ...metadata, Id: "other" },
      { ...metadata, VideoType: "Dvd" },
      { ...metadata, VideoType: "BluRay" },
      { ...metadata, MediaSources: [] },
      { ...metadata, MediaSources: [source, source] },
      ...[
        { VideoType: "Dvd" }, { VideoType: "BluRay" }, { VideoType: undefined },
        { Protocol: "Http" }, { Protocol: undefined }, { IsRemote: true }, { IsRemote: undefined },
        { IsInfiniteStream: true }, { IsInfiniteStream: undefined }, { IsoType: "Dvd" }
      ].map(change => ({ ...metadata, MediaSources: [{ ...source, ...change }] }))
    ]) {
      env.metadata = item;
      assert.equal((await pageAssRequest(origin, "load", 0, null)).error, "unsupported-playback");
    }
    env.metadata = structuredClone(metadata);
    delete env.metadata.MediaSources[0].IsoType;
    const loaded = await pageAssRequest(origin, "load", 0, null);
    assert.ok(loaded.cues);
    env.metadata.MediaSources[0].IsInfiniteStream = true;
    const rejected = await pageAssRequest(origin, "session", null, loaded);
    assert.equal(rejected.error, "unsupported-playback");
    assert.equal(rejected.cues, undefined);
    assert.ok(!JSON.stringify(rejected).includes(token));
    env.metadata.MediaSources[0].IsInfiniteStream = false;
    env.onFetch = url => {
      if (url.includes("/Subtitles/")) env.metadata.MediaSources[0].IsRemote = true;
    };
    assert.equal((await pageAssRequest(origin, "load", 0, null)).error, "unsupported-playback");
    env.metadata = structuredClone(metadata);
    env.onFetch = url => {
      if (url.includes("/Subtitles/")) env.video.currentSrc = `${origin}/Videos/item/stream.mkv?MediaSourceId=source`;
    };
    const changed = await pageAssRequest(origin, "load", 0, null);
    assert.equal(changed.error, "identity-changed");
    assert.ok(!JSON.stringify(changed).includes(token));
  });
});

test("session, user and device changes invalidate manual identities and late loads", async () => {
  await fixture(async env => {
    for (const change of [
      () => { env.sessions = [{ ...playing, Id: "new-session" }]; },
      () => { env.user = "new-user"; env.sessions = [{ ...playing, UserId: env.user }]; },
      () => { env.device = "new-device"; env.sessions = [{ ...playing, DeviceId: env.device }]; }
    ]) {
      env.user = "user"; env.device = "device"; env.sessions = [playing];
      const result = await pageAssRequest(origin, "load", 0, null);
      assert.ok(result.cues);
      change();
      assert.equal((await pageAssRequest(origin, "session", null, result)).error, "identity-changed");
      env.user = "user"; env.device = "device"; env.sessions = [playing];
      env.onFetch = url => { if (url.includes("/Subtitles/")) change(); };
      assert.equal((await pageAssRequest(origin, "load", 0, null)).error, "identity-changed");
      env.onFetch = null;
    }
  });
});

test("observable track changes invalidate identities and in-flight loads without invalidating stable tracks", async () => {
  await fixture(async env => {
    const track = { kind: "subtitles", mode: "showing" };
    env.video.textTracks.push(track);
    const result = await pageAssRequest(origin, "load", 0, null);
    env.trackEvent("change");
    assert.ok(!(await pageAssRequest(origin, "identity", null, result)).error);
    assert.ok(!(await pageAssRequest(origin, "session", null, result)).error);
    track.mode = "disabled";
    env.trackEvent("change");
    assert.equal((await pageAssRequest(origin, "identity", null, result)).error, "identity-changed");

    track.mode = "showing";
    env.onFetch = url => {
      if (url.includes("/Subtitles/")) {
        track.mode = "disabled";
        env.trackEvent("change");
        track.mode = "showing";
        env.trackEvent("change");
      }
    };
    assert.equal((await pageAssRequest(origin, "load", 0, null)).error, "identity-changed");
  });
});

async function windowFixture(run, options = {}) {
  const keys = ["document", "chrome", "Option", "performance", "setTimeout", "clearTimeout", "fetch", "WebSocket"];
  const saved = new Map(keys.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  const set = (key, value) => Object.defineProperty(globalThis, key, { value, writable: true, configurable: true });
  let now = 0;
  let nextTimer = 0;
  const timers = new Map();
  const flush = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };
  const advance = async amount => {
    const end = now + amount;
    while (true) {
      const due = [...timers].filter(([, timer]) => timer.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      now = due[1].at;
      timers.delete(due[0]);
      due[1].callback();
      await flush();
    }
    now = end;
    await flush();
  };
  class Element {
    constructor() {
      this.value = "";
      this.textUpdates = 0;
      this.textContent = "";
      this.children = [];
      this.listeners = {};
      this.classList = { add() {} };
      this.options = this.children;
      this.style = {};
      this.validity = { badInput: false };
    }
    addEventListener(event, callback) { this.listeners[event] = callback; }
    set textContent(value) { this._textContent = value; this.textUpdates++; }
    get textContent() { return this._textContent; }
    set innerHTML(value) { throw new Error("HTML insertion is not allowed"); }
    emit(event) { return this.listeners[event]?.({ key: "" }); }
    append(child) { this.children.push(child); }
    add(child) { this.children.push(child); }
    replaceChildren(...children) { this.children = children; this.options = this.children; }
  }
  const elements = new Map();
  const element = id => {
    if (!elements.has(id)) elements.set(id, new Element());
    return elements.get(id);
  };
  element("#origin").value = origin;
  element("#tabs").value = "1";
  element("#mode").value = "current";
  const env = { element, advance, flush, time: 1, snapshots: 0, actions: [], resolveRefresh: null, created: [], network: 0, cueOffset: 0, sockets: [], loadHandler: options.loadHandler || null, gateHandler: options.gateHandler || null, sessionHandler: options.sessionHandler || null, sessionKey: "session", tracks: options.tracks || [], identity: "video", events: {}, disconnected: false };
  const event = name => ({ addListener(fn) { env.events[name] = fn; } });
  set("document", {
    querySelector: element, createElement: tag => {
      env.created.push(tag);
      const created = new Element();
      created.offsetTop = env.cueOffset;
      return created;
    },
    createDocumentFragment: () => new Element()
  });
  set("WebSocket", class {
    constructor(url) { this.url = url; this.sent = []; this.closed = false; env.sockets.push(this); }
    send(data) { this.sent.push(JSON.parse(data)); }
    open() { this.onopen?.(); }
    message(data) { return this.onmessage?.({ data: JSON.stringify(data) }); }
    close(code) { this.closed = true; this.onclose?.({ code }); }
  });
  set("fetch", () => { env.network++; throw new Error("Unexpected network request"); });
  set("Option", class { constructor(text, value) { this.text = text; this.value = value; } });
  set("performance", { now: () => now });
  set("setTimeout", (callback, delay) => {
    const id = ++nextTimer;
    timers.set(id, { callback, at: now + delay });
    return id;
  });
  set("clearTimeout", id => timers.delete(id));
  set("chrome", {
    storage: { local: {
      remove: async keys => { for (const key of keys) delete (options.storage || {})[key]; },
      get: async () => {
        if (options.failGet) throw new Error("storage");
        return { ...options.storage };
      },
      set: async values => {
        if (options.failSet) throw new Error("storage");
        Object.assign(options.storage || {}, values);
      }
    } },
    tabs: {
      get: async () => { if (env.disconnected) throw new Error("offline"); return { url: origin, status: "complete" }; },
      sendMessage: async () => { env.snapshots++; return { videoCount: 1, time: env.time, paused: false, tracks: env.tracks }; },
      onUpdated: event("updated"), onRemoved: event("removed")
    },
    scripting: { executeScript: async ({ args }) => {
      const action = args[1];
      env.actions.push(action);
      if (action === "session" && !args[3]) {
        if (env.gateHandler) return await env.gateHandler();
        return [{ result: { videoId: env.identity, sessionKey: env.sessionKey } }];
      }
      if (action === "session") {
        if (env.sessionHandler) return await env.sessionHandler(args[3]);
        return await new Promise(resolve => { env.resolveRefresh = result => resolve([{ result }]); });
      }
      if (action === "identity") return [{ result: args[3]?.videoId === env.identity ? { videoId: env.identity } : { error: "identity-changed" } }];
      if (env.loadHandler) return await env.loadHandler(args[2]);
      return [{ result: { videoId: env.identity, sessionKey: env.sessionKey, cues: options.cues || [
        { start: 0, end: 5, text: "First" }, { start: 5, end: 100, text: "Second" }
      ] } }];
    } },
    runtime: { id: "extension", onMessage: event("message") },
    permissions: { onRemoved: event("permission") }
  });
  try {
    const script = (await readFile(new URL("../extension/window.js", import.meta.url), "utf8"))
      .replace('"./model.mjs"', JSON.stringify(new URL("../extension/model.mjs", import.meta.url).href));
    await import(`data:text/javascript;base64,${Buffer.from(script + `\n// ${Math.random()}`).toString("base64")}`);
    element("#connect").emit("click");
    await flush();
    await advance(500);
    await run(env);
  } finally {
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  }
}

test("pending eligibility refresh keeps snapshots responsive, expires, and cannot revive cues", async () => {
  await windowFixture(async env => {
    await env.advance(10000);
    assert.equal(env.actions.filter(action => action === "session").length, 2);
    const before = env.snapshots;
    env.time = 6;
    await env.advance(1000);
    assert.ok(env.snapshots >= before + 2);
    assert.equal(env.element("#current-announcement").textContent, "Second");
    assert.equal(env.actions.filter(action => action === "session").length, 2);
    await env.advance(8500);
    assert.match(env.element("#status").textContent, /verification expired/i);
    assert.equal(env.element("#current-announcement").textContent, "");
    env.resolveRefresh({ videoId: "video", sessionKey: "session" });
    await env.flush();
    await env.advance(500);
    assert.match(env.element("#status").textContent, /verification expired/i);
    assert.equal(env.element("#current-announcement").textContent, "");
  });
});

test("successful refresh renews freshness from request start, not its delayed completion", async () => {
  await windowFixture(async env => {
    await env.advance(14500);
    env.resolveRefresh({ videoId: "video", sessionKey: "session" });
    await env.flush();
    await env.advance(6000);
    assert.match(env.element("#status").textContent, /Connected/);
    assert.equal(env.actions.filter(action => action === "session").length, 3);
    await env.advance(9000);
    assert.match(env.element("#status").textContent, /verification expired/i);
    assert.equal(env.element("#current-announcement").textContent, "");
  });
});

test("failed refresh clears cues and does not retry detection", async () => {
  await windowFixture(async env => {
    await env.advance(10000);
    env.resolveRefresh({ error: "api-error" });
    await env.flush();
    assert.equal(env.element("#current-announcement").textContent, "");
    const loads = env.actions.filter(x => x === "load").length;
    await env.advance(5000);
    assert.equal(env.actions.filter(x => x === "load").length, loads);
  });
});

test("both cue sources clean display and announcement as text without executing markup", async () => {
  const sample = "\u200e<font face=\"Roboto Medium\" size=\"26\">Since you're gonna be on stage,\n\u200ewhy not pull Mafuyu up from there?</font>";
  const expected = "Since you're gonna be on stage, why not pull Mafuyu up from there?";
  const cues = [
    { start: 0, end: 5, text: sample },
    { start: 5, end: 10, text: "<B>Styled</B><br/>  <i>line</i>\r\n <u>under</u> <s>strike</s>" },
    { start: 10, end: 15, text: "a < b and <img src=\"https://example.invalid/x\"> &amp; <unknown>text</unknown>" },
    { start: 15, end: 20, text: "\u200eمرحبا <b>العالم</b>\n\u200ehello" },
    { start: 20, end: 25, text: "\u200eHello \u200fworld\u200d" },
    { start: 25, end: 30, text: "a<b>c" },
    { start: 30, end: 35, text: "Type <b>literal</b>" },
    { start: 35, end: 40, text: "two  spaces \n  next\r\n\n line  end" },
    { start: 40, end: 45, text: "<font face=\"Roboto Medium\" size=\"26\">\u200eمرحبا\n\u200eالعالم</font>" },
    { start: 45, end: 50, text: "outside <font face=\"Roboto\">literal</font>" },
    { start: 50, end: 55, text: "<font face=\"Roboto\" other=\"x\">literal</font>" },
    { start: 55, end: 60, text: "<font face=\"Roboto\">unclosed" },
    { start: 60, end: 65, text: "\u200eEnglish \u200ewords" },
    { start: 65, end: 70, text: "<font face=\"Roboto\">one</font> outside <font face=\"Roboto\">two</font>" }
  ];
  const track = { kind: "subtitles", mode: "showing", cues, label: "English" };
  await windowFixture(async env => {
    const text = node => node.children.length ? node.children.map(text).join("") : node.textContent;
    const lines = () => env.element("#output").children[0].children.map(text);
    assert.deepEqual(lines(), [expected]);
    assert.equal(env.element("#current-announcement").textContent, expected);
    env.element("#mode").value = "transcript";
    env.element("#mode").emit("change");
    assert.deepEqual(lines(), [
      expected, "Styled   line under strike",
      "a < b and <img src=\"https://example.invalid/x\"> &amp; text",
      "\u200eمرحبا العالم \u200ehello", "\u200eHello \u200fworld\u200d",
      "a<b>c", "Type literal", "two  spaces next line  end",
      "\u200eمرحبا \u200eالعالم", "outside literal",
      "literal", "<font face=\"Roboto\">unclosed",
      "\u200eEnglish \u200ewords", "one outside two"
    ]);
    const second = env.element("#output").children[0].children[1];
    assert.deepEqual(second.children.map(span => [span.textContent, span.style.fontWeight, span.style.fontStyle, span.style.textDecoration]), [
      ["Styled", "bold", undefined, undefined], ["   ", undefined, undefined, undefined],
      ["line", undefined, "italic", undefined], [" ", undefined, undefined, undefined],
      ["under", undefined, undefined, "underline"], [" strike", undefined, undefined, undefined]
    ]);
    env.element("#use-style").checked = false;
    env.element("#use-style").emit("change");
    assert.equal(text(env.element("#output").children[0].children[1]), "Styled   line under strike");
    assert.equal(env.element("#output").children[0].children[1].children.length, 0);
    env.element("#use-style").checked = true;
    env.element("#use-style").emit("change");
    assert.equal(env.element("#current-announcement").textContent, "");
    await env.advance(500);
    assert.equal(lines()[0], expected);
    env.element("#mode").value = "current";
    env.element("#mode").emit("change");
    assert.deepEqual(lines(), [expected]);
    assert.equal(env.element("#current-announcement").textContent, expected);
    assert.ok(env.created.every(tag => tag === "p" || tag === "span"));
    assert.equal(env.network, 0);
    assert.deepEqual(cues[0], { start: 0, end: 5, text: sample });
  }, { cues, tracks: [track] });
});

test("font changes recenter an active transcript only while auto-scroll is enabled", async () => {
  await windowFixture(async env => {
    const output = env.element("#output");
    const announcement = env.element("#current-announcement");
    output.offsetTop = 10;
    output.clientHeight = 90;
    env.cueOffset = 200;
    env.element("#mode").value = "transcript";
    env.element("#mode").emit("change");
    assert.equal(output.scrollTop, 160);
    const updates = announcement.textUpdates;

    env.cueOffset = 400;
    env.element("#font-family").value = "roboto";
    env.element("#font-family").emit("change");
    assert.equal(output.scrollTop, 360);
    env.cueOffset = 600;
    env.element("#font-size").value = "26";
    env.element("#font-size").emit("input");
    assert.equal(output.scrollTop, 560);
    assert.equal(announcement.textUpdates, updates);

    output.emit("wheel");
    output.scrollTop = 42;
    const fragment = output.children[0];
    env.cueOffset = 800;
    env.element("#font-family").value = "arial";
    env.element("#font-family").emit("change");
    env.element("#font-size").value = "30";
    env.element("#font-size").emit("input");
    assert.equal(output.scrollTop, 42);
    assert.equal(output.children[0], fragment);
    assert.equal(env.element("#resume").hidden, false);
    assert.equal(announcement.textUpdates, updates);
    env.element("#resume").emit("click");
    assert.equal(output.scrollTop, 760);
    assert.equal(announcement.textUpdates, updates);
  });
});

test("subtitle font settings apply immediately, validate and persist across windows", async () => {
  const storage = {};
  await windowFixture(async env => {
    const family = env.element("#font-family");
    const size = env.element("#font-size");
    const output = env.element("#output");
    assert.equal(output.style.fontFamily, undefined);
    assert.equal(output.style.fontSize, undefined);
    family.value = "roboto";
    family.emit("change");
    size.value = "26";
    size.emit("input");
    await env.flush();
    assert.equal(output.style.fontFamily, "Roboto, sans-serif");
    assert.equal(output.style.fontSize, "26px");
    assert.deepEqual(storage, { fontFamily: "roboto", fontSize: 26 });
    env.element("#mode").value = "transcript";
    env.element("#mode").emit("change");
    assert.equal(output.style.fontFamily, "Roboto, sans-serif");
    assert.equal(output.style.fontSize, "26px");
    for (const invalid of ["13", "49", "14.5"]) {
      size.value = invalid;
      size.emit("input");
      assert.match(env.element("#preference-error").textContent, /14 to 48/);
      assert.equal(output.style.fontSize, "26px");
      assert.equal(storage.fontSize, 26);
    }
    size.value = "";
    size.validity.badInput = true;
    size.emit("input");
    assert.equal(storage.fontSize, 26);
    size.validity.badInput = false;
    size.value = "14";
    size.emit("input");
    assert.equal(output.style.fontSize, "14px");
    size.value = "48";
    size.emit("input");
    assert.equal(output.style.fontSize, "48px");
    size.value = "26";
    size.emit("input");
    family.value = "url(https://example.invalid/font)";
    family.emit("change");
    assert.match(env.element("#preference-error").textContent, /Invalid subtitle font/);
    assert.equal(output.style.fontFamily, "Roboto, sans-serif");
    assert.equal(storage.fontFamily, "roboto");
  }, { storage });
  await windowFixture(async env => {
    assert.equal(env.element("#font-family").value, "roboto");
    assert.equal(env.element("#font-size").value, "26");
    assert.equal(env.element("#output").style.fontFamily, "Roboto, sans-serif");
    assert.equal(env.element("#output").style.fontSize, "26px");
    env.element("#font-family").value = "";
    env.element("#font-family").emit("change");
    env.element("#font-size").value = "";
    env.element("#font-size").emit("input");
    assert.equal(env.element("#output").style.fontFamily, "");
    assert.equal(env.element("#output").style.fontSize, "");
  }, { storage });
  assert.deepEqual(storage, { fontFamily: "", fontSize: "", mode: "transcript" });
});

test("invalid saved settings and storage failures are reported without applying them", async () => {
  for (const storage of [{ fontFamily: "url(https://example.invalid/x)" }, { fontSize: 49 }, { fontSize: "26" }]) {
    await windowFixture(async env => {
      assert.match(env.element("#preference-error").textContent, /Invalid saved subtitle/);
      assert.equal(env.element("#preference-error").hidden, false);
      assert.equal(env.element("#output").style.fontFamily, undefined);
      assert.equal(env.element("#output").style.fontSize, undefined);
      assert.equal(env.network, 0);
    }, { storage });
  }
  await windowFixture(async env => {
    assert.match(env.element("#preference-error").textContent, /Could not load/);
  }, { failGet: true });
  await windowFixture(async env => {
    env.element("#font-size").value = "20";
    env.element("#font-size").emit("input");
    await env.flush();
    assert.equal(env.element("#output").style.fontSize, "20px");
    assert.match(env.element("#preference-error").textContent, /Could not save/);
  }, { failSet: true });
  await windowFixture(async env => {
    env.element("#font-family").value = "roboto";
    env.element("#font-family").emit("change");
    await env.flush();
    assert.equal(env.element("#output").style.fontFamily, "Roboto, sans-serif");
    assert.match(env.element("#preference-error").textContent, /Could not save/);
  }, { failSet: true });
});


test("overlay waits for ready, sends cues and heartbeats, and persists opt-out", async () => {
  const storage = {};
  await windowFixture(async env => {
    const socket = env.sockets[0];
    assert.equal(socket.url, "ws://127.0.0.1:17896");
    socket.open();
    assert.match(env.element("#overlay-status").textContent, /approval/);
    assert.deepEqual(socket.sent, []);
    socket.message({ type: "ready" });
    assert.equal(socket.sent.at(-1).runs[0].t, "First");
    await env.advance(3000);
    assert.equal(socket.sent.filter(x => x.type === "cue").length, 2);
    env.element("#redetect").emit("click");
    assert.equal(socket.sent.at(-1).type, "clear");
    env.element("#overlay-enabled").checked = false;
    env.element("#overlay-enabled").emit("change");
    await env.flush();
    assert.equal(storage.overlayEnabled, false);
    assert.equal(socket.closed, true);
  }, { storage });
});

test("overlay retries refused ports in order and approval denials with backoff", async () => {
  await windowFixture(async env => {
    for (let i = 0; i < 5; i++) {
      const socket = env.sockets[i];
      assert.equal(socket.url, `ws://127.0.0.1:${17896+i}`);
      socket.close();
    }
    assert.equal(env.element("#overlay-status").textContent, "Overlay not running");
    await env.advance(500);
    const socket = env.sockets[5];
    socket.open(); socket.close(1008);
    assert.match(env.element("#overlay-status").textContent, /approval/);
    assert.deepEqual(socket.sent, []);
    await env.advance(1000);
    assert.equal(env.sockets.length, 7);
  });
});

test("detection skips failures, locks first success, and does not probe again", async () => {
  const indexes = [];
  await windowFixture(async env => {
    assert.deepEqual(indexes, [0, 1, 2, 3]);
    assert.match(env.element("#status").textContent, /ASS stream 3/);
    await env.advance(5000);
    assert.deepEqual(indexes, [0, 1, 2, 3]);
  }, { loadHandler: async index => { indexes.push(index); return [{ result: index < 3 ? { error: index === 1 ? "invalid-response" : "api-error" } : { videoId: "video", sessionKey: "session", cues: [{ start: 0, end: 5, text: "found" }] } }]; } });
});

test("none found fails closed without retry, but re-detect and identity change retry", async () => {
  const indexes = [];
  await windowFixture(async env => {
    assert.deepEqual(indexes, [0,1,2,3,4,5,6,7,8,9]);
    assert.match(env.element("#status").textContent, /No subtitle source found/);
    assert.equal(env.element("#current-announcement").textContent, "");
    await env.advance(5000); assert.equal(indexes.length, 10);
    env.element("#redetect").emit("click"); await env.advance(500);
    assert.equal(indexes.length, 20);
    env.identity = "new"; await env.advance(3500);
    assert.equal(indexes.length, 30);
  }, { loadHandler: async index => { indexes.push(index); return [{ result: { error: "invalid-response" } }]; } });
});

test("redetect clicks are rate limited and ignored throughout a pending scan", async () => {
  await windowFixture(async env => {
    const gates = [], pending = [];
    env.gateHandler = () => new Promise(resolve => gates.push(resolve));
    env.loadHandler = index => new Promise(resolve => pending.push({ index, resolve }));
    env.element("#redetect").emit("click");
    await env.advance(2000);
    assert.equal(gates.length, 0);
    await env.advance(500);
    assert.equal(gates.length, 1);
    env.element("#redetect").emit("click");
    await env.advance(3000);
    assert.equal(gates.length, 1);
    gates[0]([{ result: { videoId: "video", sessionKey: "session" } }]);
    await env.flush();
    assert.equal(pending.length, 1);
    env.element("#redetect").emit("click");
    await env.advance(500);
    assert.equal(pending.length, 1);
    pending[0].resolve([{ result: { videoId: "video", sessionKey: "session", cues: [{ start: 0, end: 5, text: "fresh" }] } }]);
    await env.flush(); await env.advance(500);
    assert.equal(env.element("#current-announcement").textContent, "fresh");
    assert.equal(gates.length, 1);
  });
});

test("invalidating a pending gate serializes the next complete scan", async () => {
  await windowFixture(async env => {
    const gates = [];
    env.gateHandler = () => new Promise(resolve => gates.push(resolve));
    env.element("#redetect").emit("click"); await env.advance(3000);
    assert.equal(gates.length, 1);
    env.events.message({ type: "subtitle-video-changed" }, { id: "extension", tab: { id: 1 } });
    await env.advance(5000);
    assert.equal(gates.length, 1);
    gates[0]([{ result: { videoId: "video", sessionKey: "session" } }]);
    await env.flush(); await env.advance(500);
    assert.equal(gates.length, 2);
    assert.equal(env.element("#current-announcement").textContent, "");
    gates[1]([{ result: { videoId: "video", sessionKey: "session" } }]);
    await env.flush(); await env.advance(500);
    assert.equal(env.element("#current-announcement").textContent, "First");
  });
});

test("TextTracks take precedence, removal and disconnect unlock ASS", async () => {
  await windowFixture(async env => {
    const first = env.actions.filter(x => x === "load").length;
    env.tracks = [{ kind: "subtitles", mode: "showing", label: "English", cues: [{ start: 0, end: 5, text: "track" }] }];
    await env.advance(500);
    assert.match(env.element("#status").textContent, /TextTracks/);
    assert.equal(env.element("#current-announcement").textContent, "track");
    env.tracks = []; await env.advance(3500);
    assert.ok(env.actions.filter(x => x === "load").length > first);
    env.disconnected = true; await env.advance(500);
    assert.equal(env.element("#current-announcement").textContent, "");
    const count = env.actions.filter(x => x === "load").length;
    env.disconnected = false; await env.advance(3500);
    assert.ok(env.actions.filter(x => x === "load").length > count);
  });
});


test("ASS lock is dropped on video identity change and re-detected", async () => {
  await windowFixture(async env => {
    assert.match(env.element("#status").textContent, /ASS stream 0/);
    const before = env.actions.filter(x => x === "load").length;
    env.identity = "new";
    env.loadHandler = async () => [{ result: { videoId: "new", sessionKey: "session", cues: [{ start: 0, end: 5, text: "new video" }] } }];
    await env.advance(500);
    assert.equal(env.element("#current-announcement").textContent, "");
    await env.advance(3500);
    assert.ok(env.actions.filter(x => x === "load").length > before);
    assert.equal(env.element("#current-announcement").textContent, "new video");
  });
});

test("saved overlay opt-out prevents connections after reopening", async () => {
  await windowFixture(async env => {
    assert.equal(env.element("#overlay-enabled").checked, false);
    assert.equal(env.sockets.length, 0);
  }, { storage: { overlayEnabled: false, overlayPort: 19000, streamIndex: 5 } });
});


test("failed initial gate retries after the scan rate limit", async () => {
  let gates = 0;
  await windowFixture(async env => {
    assert.equal(gates, 1);
    await env.advance(2000); assert.equal(gates, 1);
    await env.advance(1000); assert.equal(gates, 2);
    await env.advance(500);
    assert.match(env.element("#status").textContent, /ASS stream 0/);
  }, { gateHandler: async () => [{ result: ++gates === 1 ? { error: "auth-error" } : { videoId: "video", sessionKey: "session" } }] });
});

test("none-found and blocked detect server session changes and scan again", async () => {
  for (const blocked of [false, true]) {
    let loads = 0, serverSession = "session";
    await windowFixture(async env => {
      const before = loads;
      env.sessionKey = serverSession = "new-session";
      await env.advance(4000);
      assert.ok(loads > before);
    }, {
      sessionHandler: async expected => [{ result: expected.sessionKey === serverSession ? { videoId: "video", sessionKey: serverSession } : { error: "identity-changed" } }],
      loadHandler: async () => { loads++; return [{ result: { error: blocked ? "unsupported-playback" : "invalid-response" } }]; }
    });
  }
});

test("locked server session change clears stale cues and scans again", async () => {
  await windowFixture(async env => {
    env.sessionHandler = async expected => [{ result: expected.sessionKey === env.sessionKey ? { videoId: env.identity, sessionKey: env.sessionKey } : { error: "identity-changed" } }];
    env.sessionKey = "new-session";
    await env.advance(10000);
    assert.equal(env.element("#current-announcement").textContent, "");
    await env.advance(1000);
    assert.match(env.element("#status").textContent, /ASS stream 0/);
  });
});

test("overlay denial and displacement suspend retries with distinct recovery actions", async () => {
  await windowFixture(async env => {
    const first = env.sockets[0]; first.open(); first.close(4001);
    assert.equal(env.element("#overlay-status").textContent, "Overlay approval denied");
    await env.advance(15000); assert.equal(env.sockets.length, 1);
    env.element("#redetect").emit("click");
    assert.equal(env.sockets.length, 2);
    const second = env.sockets[1]; second.open(); second.message({ type: "ready" }); second.close(4000);
    assert.equal(env.element("#overlay-status").textContent, "Overlay used by another window");
    env.element("#redetect").emit("click"); env.element("#connect").emit("click");
    await env.advance(15000); assert.equal(env.sockets.length, 2);
    env.element("#overlay-enabled").checked = false; env.element("#overlay-enabled").emit("change");
    env.element("#overlay-enabled").checked = true; env.element("#overlay-enabled").emit("change");
    assert.equal(env.sockets.length, 3);
  });
});


test("page identity check detects user, device, server and token changes without exposing them", async () => {
  for (const [field, changed] of [["user", "other-user"], ["device", "other-device"], ["server", "https://elsewhere.invalid"], ["token", "other-token"]]) {
    await fixture(async env => {
      const bound = await pageAssRequest(origin, "session", null, null);
      assert.equal((await pageAssRequest(origin, "identity", null, bound)).videoId, bound.videoId);
      env[field] = changed;
      const result = await pageAssRequest(origin, "identity", null, bound);
      assert.deepEqual(result, { error: "identity-changed" });
      assert.equal(JSON.stringify(result).includes(changed), false);
    });
  }
});


test("invalidating an in-flight probe waits before starting a new gate", async () => {
  await windowFixture(async env => {
    const pending = [];
    env.loadHandler = () => new Promise(resolve => pending.push(resolve));
    env.element("#redetect").emit("click"); await env.advance(3000);
    assert.equal(pending.length, 1);
    const gates = env.actions.filter(x => x === "session").length;
    env.events.message({ type: "subtitle-video-changed" }, { id: "extension", tab: { id: 1 } });
    await env.advance(4000);
    assert.equal(env.actions.filter(x => x === "session").length, gates);
    pending[0]([{ result: { videoId: "video", sessionKey: "session", cues: [{ start: 0, end: 5, text: "stale" }] } }]);
    await env.flush(); await env.advance(500);
    assert.equal(env.actions.filter(x => x === "session").length, gates + 1);
    assert.equal(pending.length, 2);
    assert.notEqual(env.element("#current-announcement").textContent, "stale");
    pending[1]([{ result: { videoId: "video", sessionKey: "session", cues: [{ start: 0, end: 5, text: "fresh" }] } }]);
    await env.flush(); await env.advance(500);
    assert.equal(env.element("#current-announcement").textContent, "fresh");
  });
});
