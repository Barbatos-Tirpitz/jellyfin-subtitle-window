// Snapshot interpretation is separate from the page-injected manual request below.
export function selectTrack(tracks) {
  const selected = tracks.filter(track =>
    (track.kind === "subtitles" || track.kind === "captions") &&
    (track.mode === "showing" || track.mode === "hidden")
  );
  if (selected.length === 0) return { status: "unavailable" };
  const usable = selected.find(track => !track.error && Array.isArray(track.cues) && track.cues.length > 0 &&
    track.cues.every(cue => typeof cue.text === "string" && Number.isFinite(cue.start) && Number.isFinite(cue.end) && cue.end > cue.start));
  if (usable) return { status: "ready", track: usable };
  if (selected.some(track => track.error === "non-text" || (Array.isArray(track.cues) && track.cues.some(cue => typeof cue.text !== "string" || !Number.isFinite(cue.start) || !Number.isFinite(cue.end) || cue.end <= cue.start)))) return { status: "non-text" };
  if (selected.some(track => track.error || !Array.isArray(track.cues))) return { status: "inaccessible" };
  return { status: "unavailable" };
}

export function activeCues(cues, time) {
  if (!Number.isFinite(time)) return [];
  return cues.filter(cue => cue.start <= time && time < cue.end);
}

export function createCueIndex(cues) {
  const sorted = cues.map((cue, order) => ({ cue, order })).sort((a, b) => a.cue.start - b.cue.start || a.order - b.order);
  const maxEnd = [];
  for (let i = 0; i < sorted.length; i++) {
    maxEnd.push(Math.max(i ? maxEnd[i - 1] : -Infinity, sorted[i].cue.end));
  }
  return {
    activeAt(time) {
      if (!Number.isFinite(time)) return [];
      let low = 0, high = sorted.length;
      while (low < high) {
        const mid = (low + high) >>> 1;
        if (sorted[mid].cue.start <= time) low = mid + 1;
        else high = mid;
      }
      const matches = [];
      for (let i = low - 1; i >= 0 && maxEnd[i] > time; i--) {
        if (time < sorted[i].cue.end) matches.push(sorted[i]);
      }
      return matches.sort((a, b) => a.order - b.order).map(item => item.cue);
    }
  };
}

export function overlayFontFamily(value) {
  const fonts = {
    arial: "Arial", roboto: "Roboto", georgia: "Georgia", verdana: "Verdana",
    serif: "Times New Roman", monospace: "Consolas"
  };
  return Object.hasOwn(fonts, value) ? fonts[value] : "system-ui";
}

const NAMED_COLORS = {
  white: "#ffffff", black: "#000000", red: "#ff0000", green: "#008000", blue: "#0000ff",
  yellow: "#ffff00", cyan: "#00ffff", aqua: "#00ffff", magenta: "#ff00ff", fuchsia: "#ff00ff",
  orange: "#ffa500", lime: "#00ff00", gray: "#808080", grey: "#808080", pink: "#ffc0cb",
  purple: "#800080", silver: "#c0c0c0", maroon: "#800000", navy: "#000080", teal: "#008080", olive: "#808000"
};

export function normalizeColor(value) {
  if (typeof value !== "string") return null;
  const text = value.trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(text)) return text;
  if (/^#[0-9a-f]{3}$/.test(text)) return "#" + [...text.slice(1)].map(digit => digit + digit).join("");
  return Object.hasOwn(NAMED_COLORS, text) ? NAMED_COLORS[text] : null;
}

// Whole-cue font wrapper with quoted face/size only; keeps the original LRM handling.
function normalizeCueSource(text) {
  let wrapper = /^(\u200e?)<font(?:\s+(?:face\s*=\s*(?:"[^"<>\r\n]+"|'[^'<>\r\n]+')|size\s*=\s*(?:"\d+"|'\d+')))+\s*>([\s\S]*)<\/font>$/i.exec(text);
  if (wrapper && /<\/?font(?=[\s/>])/i.test(wrapper[2])) wrapper = null;
  let cleaned = wrapper ? wrapper[1] + wrapper[2] : text;
  if (wrapper && /^[\x20-\x7e\r\n\u200e]*$/.test(cleaned) && /[a-z]/i.test(cleaned)) {
    cleaned = cleaned.replace(/(^|[\r\n])\u200e/g, "$1");
  }
  return cleaned.replace(/[ \t\f\v]*(?:(?:\r\n|\r|\n)[ \t\f\v]*)+/g, " ");
}

function assColor(value) {
  const match = /^&H([0-9a-f]{1,6})&?$/i.exec(value);
  if (!match) return null;
  const hex = match[1].padStart(6, "0");
  return "#" + (hex.slice(4, 6) + hex.slice(2, 4) + hex.slice(0, 2)).toLowerCase();
}

const TAG_PATTERN = /<(\/?)([a-z][a-z0-9]*)(\s[^<>]*?)?(\/?)>/iy;
const TEXT_LIMIT = 1000;

export function parseStyledCue(rawText) {
  const source = normalizeCueSource(typeof rawText === "string" ? rawText : "");
  const runs = [];
  const stack = [];
  const ass = { italic: false, bold: false, underline: false, color: null };
  let total = 0;

  function push(text) {
    if (!text || total >= TEXT_LIMIT) return;
    if (total + text.length > TEXT_LIMIT) {
      text = text.slice(0, TEXT_LIMIT - total);
      if (/[\uD800-\uDBFF]$/.test(text)) text = text.slice(0, -1);
    }
    total += text.length;
    const style = { italic: ass.italic, bold: ass.bold, underline: ass.underline, color: ass.color };
    for (const entry of stack) {
      if (entry.italic) style.italic = true;
      if (entry.bold) style.bold = true;
      if (entry.underline) style.underline = true;
      if (entry.color) style.color = entry.color;
    }
    const last = runs[runs.length - 1];
    if (last && last.italic === style.italic && last.bold === style.bold && last.underline === style.underline && last.color === style.color) {
      last.text += text;
    } else if (text) runs.push({ text, ...style });
  }

  function override(block) {
    for (const part of block.replace(/\([^()]*\)/g, "").split("\\")) {
      let match;
      if ((match = /^([ibu])([01]?)$/.exec(part))) {
        ass[{ i: "italic", b: "bold", u: "underline" }[match[1]]] = match[2] === "1";
      } else if ((match = /^b(\d+)$/.exec(part))) {
        ass.bold = Number(match[1]) >= 600 || match[1] === "1";
      } else if ((match = /^(?:1?c)(&H[0-9a-f]+&?)?$/i.exec(part))) {
        ass.color = match[1] ? assColor(match[1]) : null;
      } else if (/^r/.test(part)) {
        Object.assign(ass, { italic: false, bold: false, underline: false, color: null });
      }
    }
  }

  let index = 0;
  while (index < source.length && total < TEXT_LIMIT) {
    const character = source[index];
    if (character === "{" && source[index + 1] === "\\") {
      const end = source.indexOf("}", index + 1);
      if (end > 0 && !source.slice(index + 1, end).includes("{")) {
        override(source.slice(index + 1, end));
        index = end + 1;
        continue;
      }
    } else if (character === "<") {
      TAG_PATTERN.lastIndex = index;
      const match = TAG_PATTERN.exec(source);
      if (match) {
        const name = match[2].toLowerCase();
        if (name === "br") {
          push(" ");
          index = TAG_PATTERN.lastIndex;
          continue;
        }
        if (match[1]) {
          const position = stack.findLastIndex(entry => entry.name === name);
          if (position >= 0) {
            stack.splice(position, 1);
            index = TAG_PATTERN.lastIndex;
            continue;
          }
        } else if (!match[4] && new RegExp(`</${name}(?:\\s[^<>]*)?>`, "i").test(source.slice(TAG_PATTERN.lastIndex))) {
          const entry = { name, italic: name === "i", bold: name === "b", underline: name === "u", color: null };
          if (name === "font") {
            const color = /\bcolor\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(match[3] || "");
            entry.color = color ? normalizeColor(color[1] ?? color[2] ?? color[3]) : null;
          }
          stack.push(entry);
          index = TAG_PATTERN.lastIndex;
          continue;
        }
      }
    } else if (character === "\\" && (source[index + 1] === "N" || source[index + 1] === "n")) {
      push(" ");
      index += 2;
      continue;
    }
    let end = index + 1;
    while (end < source.length && !"{<\\".includes(source[end])) end++;
    push(source.slice(index, end));
    index = end;
  }
  return runs;
}

export function runsToText(runs) {
  return runs.map(run => run.text).join("");
}

export function applyRunPrefs(runs, useStyle, useColors) {
  const result = [];
  for (const run of runs) {
    const next = {
      text: run.text, italic: useStyle && run.italic, bold: useStyle && run.bold,
      underline: useStyle && run.underline, color: useColors ? run.color : null
    };
    const last = result[result.length - 1];
    if (last && last.italic === next.italic && last.bold === next.bold && last.underline === next.underline && last.color === next.color) last.text += next.text;
    else result.push(next);
  }
  return result;
}

const plainRun = text => ({ text, italic: false, bold: false, underline: false, color: null });

export function buildOverlayMessage(items, fontFamily, fontSize) {
  const joined = [];
  for (const item of items) {
    const runs = typeof item === "string" ? [plainRun(item.replace(/[\r\n\u2028\u2029]+/g, " "))] : item;
    if (!runs.some(run => run.text)) continue;
    if (joined.length) joined.push(plainRun(" "));
    joined.push(...runs);
  }
  const source = applyRunPrefs(joined, true, true).filter(run => run.text);
  if (source.length) {
    source[0] = { ...source[0], text: source[0].text.trimStart() };
    source[source.length - 1] = { ...source[source.length - 1], text: source[source.length - 1].text.trimEnd() };
  }
  const message = { type: "cue", runs: [], fontFamily: overlayFontFamily(fontFamily), fontSize: Number.isFinite(fontSize) ? fontSize : null };
  const encoder = new TextEncoder();
  const bytes = value => encoder.encode(value).length;
  let size = bytes(JSON.stringify(message));
  let textSize = 2;
  let chars = 0;
  let full = false;
  for (const run of source) {
    if (full || message.runs.length >= 24 || !run.text) break;
    const out = { t: "", i: run.italic ? 1 : 0, b: run.bold ? 1 : 0, u: run.underline ? 1 : 0, c: normalizeColor(run.color) };
    const overhead = bytes(JSON.stringify(out)) + (message.runs.length ? 1 : 0);
    if (size + overhead > 3500) break;
    size += overhead;
    for (const character of run.text) {
      const encodedSize = bytes(JSON.stringify(character).slice(1, -1));
      if (chars + character.length > 1000 || size + encodedSize > 3500 || textSize + encodedSize > 3072) { full = true; break; }
      out.t += character;
      chars += character.length;
      size += encodedSize;
      textSize += encodedSize;
    }
    if (out.t) message.runs.push(out);
  }
  return message.runs.length ? message : { type: "clear" };
}

export function interpretSnapshot(snapshot) {
  if (!snapshot || snapshot.error) return { status: "connection-error" };
  if (snapshot.videoCount === 0) return { status: "no-video" };
  if (snapshot.videoCount !== 1) return { status: "ambiguous-video" };
  if (!Array.isArray(snapshot.tracks) || !Number.isFinite(snapshot.time)) {
    return { status: "inaccessible" };
  }
  const selection = selectTrack(snapshot.tracks);
  if (selection.status !== "ready") return selection;
  return {
    status: "ready",
    cues: selection.track.cues,
    active: activeCues(selection.track.cues, snapshot.time),
    paused: Boolean(snapshot.paused),
    label: selection.track.label || selection.track.language || "Selected track"
  };
}

export function newSession(generation) {
  return { generation, status: "connecting" };
}

export function applyResult(state, generation, snapshot) {
  if (state.generation !== generation) return state;
  return { generation, ...interpretSnapshot(snapshot) };
}

export function interpretManual(snapshot, manual) {
  if (!snapshot || snapshot.error) return { status: "connection-error" };
  if (snapshot.videoCount === 0) return { status: "no-video" };
  if (snapshot.videoCount !== 1) return { status: "ambiguous-video" };
  if (!Number.isFinite(snapshot.time)) return { status: "inaccessible" };
  return {
    status: "ready", cues: manual.cues, active: manual.cueIndex ? manual.cueIndex.activeAt(snapshot.time) : activeCues(manual.cues, snapshot.time),
    paused: Boolean(snapshot.paused), label: `ASS stream ${manual.index}`
  };
}

export function isCurrentManualRequest(session, current, version, currentVersion, source) {
  return session === current && version === currentVersion && source === "auto";
}

// Serialized by executeScript: everything used here must remain inside this function.
export async function pageAssRequest(origin, action, index, expected) {
  try {
    if (location.origin !== origin) throw "origin-mismatch";
    const key = "__subtitleWindowVideoIdentity";
    if (!globalThis[key]) {
      const state = { video: null, signature: null, srcObject: null, id: null, dirty: false, tracks: null, binding: null };
      const relevant = node => node === state.video ||
        (node.nodeType === 1 && (node.contains(state.video) || node.tagName === "VIDEO" || node.querySelector("video") ||
          (state.video && state.video.contains(node) && (node.tagName === "SOURCE" || node.querySelector("source")))));
      state.inspect = records => {
        for (const record of records) {
          if (record.type === "attributes" && (record.target === state.video ||
              (state.video && state.video.contains(record.target)))) state.dirty = true;
          if (record.type === "childList" &&
              [...record.addedNodes, ...record.removedNodes].some(relevant)) state.dirty = true;
        }
      };
      state.observer = new MutationObserver(state.inspect);
      state.observer.observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ["src"] });
      globalThis[key] = state;
    }
    const videoState = globalThis[key];
    function trackState(video) {
      return Array.from(video.textTracks, track => [track, track.kind, track.mode]);
    }
    function tracksChanged(previous, next) {
      return !previous || previous.length !== next.length ||
        previous.some((track, i) => track.some((value, j) => value !== next[i][j]));
    }
    function opaqueId() {
      return Array.from(crypto.getRandomValues(new Uint8Array(16)),
        byte => byte.toString(16).padStart(2, "0")).join("");
    }
    function identity() {
      videoState.inspect(videoState.observer.takeRecords());
      const videos = document.querySelectorAll("video");
      if (videos.length !== 1) throw videos.length ? "ambiguous-video" : "no-video";
      const video = videos[0];
      const tracks = trackState(video);
      if (videoState.video === video && tracksChanged(videoState.tracks, tracks)) videoState.dirty = true;
      const signature = JSON.stringify([video.currentSrc, video.getAttribute("src"),
        Array.from(video.querySelectorAll("source"), source => source.getAttribute("src"))]);
      if (videoState.video !== video || videoState.signature !== signature ||
          videoState.srcObject !== video.srcObject || videoState.dirty) {
        const newVideo = videoState.video !== video;
        videoState.video = video;
        videoState.signature = signature;
        videoState.srcObject = video.srcObject;
        videoState.id = opaqueId();
        videoState.binding = null;
        videoState.dirty = false;
        if (newVideo) {
          video.addEventListener("emptied", () => { if (videoState.video === video) videoState.dirty = true; });
          video.addEventListener("loadstart", () => { if (videoState.video === video) videoState.dirty = true; });
          for (const event of ["change", "addtrack", "removetrack"]) {
            video.textTracks.addEventListener(event, () => {
              if (videoState.video === video && tracksChanged(videoState.tracks, trackState(video))) {
                videoState.dirty = true;
              }
            });
          }
        }
      }
      videoState.tracks = tracks;
      return videoState.id;
    }
    function correlate(itemId, sourceId, deviceId) {
      const video = videoState.video;
      if (video.srcObject || typeof video.currentSrc !== "string" || !video.currentSrc) throw "unsupported-source";
      let url;
      try { url = new URL(video.currentSrc); } catch { throw "unsupported-source"; }
      if (!["http:", "https:"].includes(url.protocol) || url.origin !== origin || url.username || url.password) {
        throw "unsupported-source";
      }
      let parts;
      try { parts = url.pathname.split("/").map(part => decodeURIComponent(part)); }
      catch { throw "unsupported-source"; }
      if (parts.length !== 4 || parts[0] !== "" || parts[1].toLowerCase() !== "videos" ||
          parts[2].toLowerCase() !== itemId.toLowerCase() ||
          !/^stream\.[a-z0-9]+$/i.test(parts[3]) ||
          /^stream\.(m3u8?|mpd)$/i.test(parts[3])) throw "unsupported-source";
      const params = new Map();
      try {
        for (const part of url.search.slice(1).split("&")) {
          if (!part || !part.includes("=")) throw "unsupported-source";
          decodeURIComponent(part.replace(/\+/g, " "));
        }
      } catch { throw "unsupported-source"; }
      for (const [name, value] of url.searchParams) {
        const key = name.toLowerCase();
        if (!["static", "mediasourceid", "deviceid", "apikey", "tag"].includes(key) ||
            params.has(key) || !value) throw "unsupported-source";
        params.set(key, value);
      }
      if (params.get("static")?.toLowerCase() !== "true" ||
          params.get("mediasourceid")?.toLowerCase() !== sourceId.toLowerCase() ||
          (params.has("deviceid") && params.get("deviceid") !== deviceId)) {
        throw "unsupported-source";
      }
    }
    const videoId = identity();
    if (expected && videoId !== expected.videoId) throw "identity-changed";
    if (action === "identity") {
      if (expected) {
        const binding = videoState.binding;
        if (!binding || binding.id !== expected.sessionKey || typeof ApiClient === "undefined") throw "identity-changed";
        try {
          if (ApiClient.getCurrentUserId() !== binding.userId || ApiClient.deviceId() !== binding.deviceId ||
              ApiClient.accessToken() !== binding.token || new URL(ApiClient.serverAddress()).href !== binding.server) throw "identity-changed";
        } catch { throw "identity-changed"; }
        correlate(binding.itemId, binding.sourceId, binding.deviceId);
      }
      return { videoId };
    }
    if (action !== "load" && action !== "session") throw "api-error";
    if (action === "load" && (!Number.isSafeInteger(index) || index < 0)) throw "invalid-index";
    if (typeof ApiClient === "undefined") throw "auth-error";
    const server = new URL(ApiClient.serverAddress());
    if (server.origin !== origin || server.username || server.password ||
        server.pathname !== "/" || server.search || server.hash) throw "origin-mismatch";
    const userId = ApiClient.getCurrentUserId();
    const deviceId = ApiClient.deviceId();
    const token = ApiClient.accessToken();
    if (typeof token !== "string" || !token || /["\r\n]/.test(token)) throw "auth-error";
    if (typeof userId !== "string" || !userId.trim() || userId.length > 1024 ||
        typeof deviceId !== "string" || !deviceId.trim() || deviceId.length > 1024) throw "missing-identity";

    async function getJson(path) {
      if (location.origin !== origin || new URL(ApiClient.serverAddress()).href !== server.href ||
          ApiClient.accessToken() !== token) throw "identity-changed";
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 8000);
      try {
        const response = await fetch(origin + path, {
          headers: { Authorization: `MediaBrowser Token="${token}"` },
          credentials: "same-origin", redirect: "error", signal: controller.signal
        });
        if (!response.ok) throw response.status === 401 || response.status === 403 ? "auth-error" : "api-error";
        if (!response.body) throw "invalid-response";
        const reader = response.body.getReader();
        const chunks = [];
        let size = 0;
        while (true) {
          const part = await reader.read();
          if (part.done) break;
          size += part.value.byteLength;
          if (size > 8 * 1024 * 1024) {
            await reader.cancel();
            throw "invalid-response";
          }
          chunks.push(part.value);
        }
        const bytes = new Uint8Array(size);
        let offset = 0;
        for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
        try { return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); }
        catch { throw "invalid-response"; }
      } finally {
        clearTimeout(timeout);
      }
    }
    async function sessionIdentity() {
      if (ApiClient.getCurrentUserId() !== userId || ApiClient.deviceId() !== deviceId) throw "identity-changed";
      const sessions = await getJson(`/Sessions?deviceId=${encodeURIComponent(deviceId)}`);
      if (ApiClient.getCurrentUserId() !== userId || ApiClient.deviceId() !== deviceId) throw "identity-changed";
      if (!Array.isArray(sessions)) throw "invalid-response";
      const matches = sessions.filter(s => s && s.UserId === userId && s.DeviceId === deviceId);
      if (matches.length > 1) throw "ambiguous-session";
      if (matches.length !== 1) throw "missing-identity";
      const match = matches[0];
      const sessionId = match.Id;
      const itemId = match.NowPlayingItem?.Id;
      const sourceId = match.PlayState?.MediaSourceId;
      if (typeof sessionId !== "string" || !sessionId.trim() || sessionId.length > 1024 ||
          typeof itemId !== "string" || !/^[a-zA-Z0-9_-]{1,256}$/.test(itemId) ||
          typeof sourceId !== "string" || !/^[a-zA-Z0-9_-]{1,256}$/.test(sourceId)) throw "missing-identity";
      if (match.PlayState.PlayMethod !== "DirectPlay") throw "unsupported-playback";
      if (ApiClient.getCurrentUserId() !== userId || ApiClient.deviceId() !== deviceId) throw "identity-changed";
      if (identity() !== videoId) throw "identity-changed";
      correlate(itemId, sourceId, deviceId);
      return { sessionId, userId, deviceId, itemId, sourceId };
    }
    async function verifyMetadata(session) {
      const item = await getJson(`/Items/${encodeURIComponent(session.itemId)}?userId=${encodeURIComponent(userId)}&Fields=MediaSources`);
      if (!item || typeof item.Id !== "string" || item.Id.toLowerCase() !== session.itemId.toLowerCase() ||
          item.VideoType !== "VideoFile" || !Array.isArray(item.MediaSources)) throw "unsupported-playback";
      const sources = item.MediaSources.filter(source => source && typeof source.Id === "string" &&
        source.Id.toLowerCase() === session.sourceId.toLowerCase());
      if (sources.length !== 1 || sources[0].VideoType !== "VideoFile" ||
          sources[0].Protocol !== "File" || sources[0].IsRemote !== false ||
          sources[0].IsInfiniteStream !== false || sources[0].IsoType != null) throw "unsupported-playback";
      if (identity() !== videoId || ApiClient.getCurrentUserId() !== userId ||
          ApiClient.deviceId() !== deviceId || ApiClient.accessToken() !== token ||
          location.origin !== origin || new URL(ApiClient.serverAddress()).href !== server.href) throw "identity-changed";
      correlate(session.itemId, session.sourceId, session.deviceId);
    }
    const first = await sessionIdentity();
    await verifyMetadata(first);
    function sameSession(a, b) {
      return a && b && a.sessionId === b.sessionId && a.userId === b.userId && a.deviceId === b.deviceId &&
        a.itemId.toLowerCase() === b.itemId.toLowerCase() && a.sourceId.toLowerCase() === b.sourceId.toLowerCase();
    }
    if (expected && (!videoState.binding || videoState.binding.id !== expected.sessionKey ||
        !sameSession(first, videoState.binding) || videoState.binding.token !== token || videoState.binding.server !== server.href)) throw "identity-changed";
    if (!sameSession(first, videoState.binding) || videoState.binding.token !== token || videoState.binding.server !== server.href) {
      videoState.binding = { ...first, token, server: server.href, id: opaqueId() };
    }
    const sessionKey = videoState.binding.id;
    if (action === "session") return { videoId, sessionKey };
    const data = await getJson(`/Videos/${encodeURIComponent(first.itemId)}/${encodeURIComponent(first.sourceId)}/Subtitles/${index}/0/Stream.json`);
    if (!data || !Array.isArray(data.TrackEvents) || !data.TrackEvents.length || data.TrackEvents.length > 20000) throw "invalid-response";
    let textSize = 0;
    const cues = data.TrackEvents.map(event => {
      if (!event || typeof event.Text !== "string" || event.Text.length > 10000 ||
          !Number.isSafeInteger(event.StartPositionTicks) || event.StartPositionTicks < 0 ||
          !Number.isSafeInteger(event.EndPositionTicks) || event.EndPositionTicks <= event.StartPositionTicks) throw "invalid-response";
      textSize += event.Text.length;
      if (textSize > 4000000) throw "invalid-response";
      return { start: event.StartPositionTicks / 10000000, end: event.EndPositionTicks / 10000000, text: event.Text };
    });
    const last = await sessionIdentity();
    await verifyMetadata(last);
    if (identity() !== videoId || !sameSession(first, last) ||
        !videoState.binding || videoState.binding.id !== sessionKey) throw "identity-changed";
    return { videoId, sessionKey, cues };
  } catch (error) {
    const allowed = ["origin-mismatch", "auth-error", "missing-identity", "ambiguous-session",
      "unsupported-playback", "unsupported-source", "identity-changed", "invalid-index", "invalid-response", "no-video", "ambiguous-video", "api-error"];
    return { error: allowed.includes(error) ? error : "api-error" };
  }
}
