import test from "node:test";
import assert from "node:assert/strict";
import { activeCues, applyResult, applyRunPrefs, buildOverlayMessage, createCueIndex, overlayFontFamily, interpretSnapshot, isCurrentManualRequest, newSession, parseStyledCue, runsToText, selectTrack } from "../extension/model.mjs";

const cues = [
  { start: 1, end: 4, text: "First" },
  { start: 5, end: 8, text: "Second" }
];
const track = { kind: "subtitles", mode: "showing", cues, label: "English" };
const snapshot = { videoCount: 1, tracks: [track], time: 1, paused: false };

test("cue start is inclusive and end is exclusive, including gaps and overlaps", () => {
  assert.deepEqual(activeCues(cues, 0), []);
  assert.deepEqual(activeCues(cues, 1), [cues[0]]);
  assert.deepEqual(activeCues(cues, 4), []);
  assert.deepEqual(activeCues(cues, 5), [cues[1]]);
  assert.deepEqual(activeCues(cues, 8), []);
  assert.equal(activeCues([...cues, { start: 2, end: 3, text: "Overlap" }], 2).length, 2);
  assert.deepEqual(activeCues(cues, NaN), []);
});

test("first enabled subtitle or caption track with cues is chosen", () => {
  assert.equal(selectTrack([]).status, "unavailable");
  assert.equal(selectTrack([{ ...track, mode: "disabled" }]).status, "unavailable");
  assert.equal(selectTrack([{ ...track, kind: "metadata" }]).status, "unavailable");
  assert.equal(selectTrack([track, { ...track, mode: "hidden" }]).track, track);
  assert.equal(selectTrack([{ ...track, mode: "hidden" }]).status, "ready");
  assert.equal(selectTrack([{ ...track, cues: [] }]).status, "unavailable");
});

test("inaccessible, non-text and invalid cues are distinct from an empty track list", () => {
  assert.equal(selectTrack([{ ...track, cues: null }]).status, "inaccessible");
  assert.equal(selectTrack([{ ...track, error: "inaccessible" }]).status, "inaccessible");
  assert.equal(selectTrack([{ ...track, error: "non-text" }]).status, "non-text");
  assert.equal(selectTrack([{ ...track, cues: [{ start: 0, end: 1, text: {} }] }]).status, "non-text");
  assert.equal(selectTrack([{ ...track, cues: [{ start: 1, end: 1, text: "bad" }] }]).status, "non-text");
});

test("playback, pause, seek and changed tracks are interpreted from each snapshot", () => {
  assert.deepEqual(interpretSnapshot(snapshot).active, [cues[0]]);
  const paused = interpretSnapshot({ ...snapshot, time: 6, paused: true });
  assert.equal(paused.paused, true);
  assert.deepEqual(paused.active, [cues[1]]);
  assert.deepEqual(interpretSnapshot({ ...snapshot, time: 0 }).active, []);
  assert.equal(interpretSnapshot({ ...snapshot, tracks: [] }).status, "unavailable");
  assert.equal(interpretSnapshot({ ...snapshot, tracks: [track, track] }).status, "ready");
  const replacement = { ...track, label: "Replacement", cues: [{ start: 0, end: 9, text: "New" }] };
  assert.equal(interpretSnapshot({ ...snapshot, tracks: [replacement] }).active[0].text, "New");
  assert.equal(interpretSnapshot({ videoCount: 0 }).status, "no-video");
  assert.equal(interpretSnapshot({ videoCount: 2 }).status, "ambiguous-video");
});

test("errors and unavailable tracks clear old cues; stale session replies are ignored", () => {
  let state = applyResult(newSession(1), 1, snapshot);
  assert.equal(state.status, "ready");
  state = applyResult(state, 1, { error: "connection" });
  assert.equal(state.status, "connection-error");
  assert.equal(state.cues, undefined);
  state = applyResult(newSession(2), 1, snapshot);
  assert.deepEqual(state, newSession(2));
  state = applyResult(newSession(2), 2, snapshot);
  state = applyResult(state, 2, { ...snapshot, tracks: [] });
  assert.equal(state.status, "unavailable");
  assert.equal(state.cues, undefined);
  state = applyResult(newSession(3), 3, snapshot);
  state = applyResult(state, 3, { ...snapshot, tracks: [track, track] });
  assert.equal(state.status, "ready");
  assert.deepEqual(state.active, [cues[0]]);
});

test("probe replies require the same session and request generation", () => {
  const session = {};
  assert.equal(isCurrentManualRequest(session, session, 1, 1, "auto"), true);
  assert.equal(isCurrentManualRequest({}, session, 1, 1, "auto"), false);
  assert.equal(isCurrentManualRequest(session, session, 1, 2, "auto"), false);
  assert.equal(isCurrentManualRequest(session, session, 1, 1, "texttracks"), false);
});


test("cue index matches source ordering at boundaries, gaps and overlapping unsorted cues", () => {
  const unordered = [
    { start: 5, end: 9, text: "later" },
    { start: 0, end: 20, text: "long" },
    { start: 2, end: 5, text: "short" },
    { start: 5, end: 7, text: "same start" }
  ];
  const index = createCueIndex(unordered);
  for (const time of [-1, 0, 2, 5, 7, 9, 20, NaN, Infinity]) {
    assert.deepEqual(index.activeAt(time), activeCues(unordered, time));
  }
  assert.deepEqual(createCueIndex([]).activeAt(1), []);
  assert.deepEqual(unordered.map(cue => cue.text), ["later", "long", "short", "same start"]);
});

test("overlay helper builds capped styled single-line messages", () => {
  const run = (t, over = {}) => ({ t, i: 0, b: 0, u: 0, c: null, ...over });
  assert.deepEqual(buildOverlayMessage(["first\nline", "second"], "roboto", 26),
    { type: "cue", runs: [run("first line second")], fontFamily: "Roboto", fontSize: 26 });
  assert.deepEqual(buildOverlayMessage(["   "], "", null), { type: "clear" });
  const message = buildOverlayMessage(["x".repeat(1200)], "", null);
  assert.equal(message.runs[0].t.length, 1000);
  assert.equal(message.fontSize, null);
  assert.deepEqual(buildOverlayMessage([parseStyledCue("<i>a</i> <font color=red>b</font>")], "", null).runs,
    [run("a", { i: 1 }), run(" "), run("b", { c: "#ff0000" })]);
  const many = Array.from({ length: 40 }, (_, n) => ({ text: "x", italic: n % 2 === 0, bold: false, underline: false, color: null }));
  assert.equal(buildOverlayMessage([many], "", null).runs.length, 24);
});

test("parseStyledCue handles HTML-ish tags, ASS overrides and literal text", () => {
  const plain = { italic: false, bold: false, underline: false, color: null };
  const run = (text, over = {}) => ({ text, ...plain, ...over });
  assert.deepEqual(parseStyledCue("<i>Takes me back…</i>"), [run("Takes me back…", { italic: true })]);
  assert.deepEqual(parseStyledCue("a <b>b <i>bi</i></b> <u>u</u><s>s</s>"),
    [run("a "), run("b ", { bold: true }), run("bi", { bold: true, italic: true }), run(" "), run("u", { underline: true }), run("s")]);
  assert.deepEqual(parseStyledCue('<font color="#0F0">g</font><font color=Red>r</font><font color="bogus">n</font>'),
    [run("g", { color: "#00ff00" }), run("r", { color: "#ff0000" }), run("n")]);
  assert.deepEqual(parseStyledCue("<i>a<b>b</i>c</b>"), [run("a", { italic: true }), run("b", { italic: true, bold: true }), run("c", { bold: true })]);
  assert.deepEqual(parseStyledCue("<span>in</span> <img src=x> a<b>c a < b"), [run("in <img src=x> a<b>c a < b")]);
  assert.deepEqual(parseStyledCue("</i>x"), [run("</i>x")]);
  assert.deepEqual(parseStyledCue("{\\i1}it{\\i0} {\\b1\\u1}bu{\\r}{\\c&H0000FF&}red{\\1c&HFF0000&}blue{\\c}n{\\fs40\\blur2\\pos(1,2)}z{\\an8}\\Nq\\nr"),
    [run("it", { italic: true }), run(" "), run("bu", { bold: true, underline: true }), run("red", { color: "#ff0000" }),
      run("blue", { color: "#0000ff" }), run("nz q r")]);
  assert.deepEqual(parseStyledCue("{\\c&H0000FF&}a<font color=lime>b</font>"), [run("a", { color: "#ff0000" }), run("b", { color: "#00ff00" })]);
  assert.equal(runsToText(parseStyledCue("x".repeat(1200))).length, 1000);
  assert.deepEqual(applyRunPrefs(parseStyledCue("<i>a</i><font color=red>b</font>"), false, false), [run("ab")]);
  assert.deepEqual(applyRunPrefs(parseStyledCue("<i>a</i><font color=red>b</font>"), true, false), [run("a", { italic: true }), run("b")]);
});


test("protocol fonts match actual selectors and unknown choices fall back", () => {
  for (const [value, expected] of Object.entries({
    "": "system-ui", system: "system-ui", arial: "Arial", roboto: "Roboto",
    georgia: "Georgia", verdana: "Verdana", "sans-serif": "system-ui",
    serif: "Times New Roman", monospace: "Consolas", unknown: "system-ui"
  })) assert.equal(overlayFontFamily(value), expected);
});

test("overlay JSON frame limit counts UTF-8 bytes including escaped control characters", () => {
  assert.equal(buildOverlayMessage(["x"], "invalid", "x".repeat(5000)).fontSize, null);
  for (const text of ["\u0001".repeat(1000), "\u0001".repeat(550) + "\u{1f600}".repeat(300), "\u{1f600}".repeat(800)]) {
    const message = buildOverlayMessage([text], "roboto", 48);
    assert.equal(message.type, "cue");
    assert.ok(new TextEncoder().encode(JSON.stringify(message)).length <= 3500);
    const joined = message.runs.map(run => run.t).join("");
    assert.ok(new TextEncoder().encode(JSON.stringify(joined)).length <= 3072);
    assert.ok(text.startsWith(joined));
    assert.doesNotMatch(joined, /[\uD800-\uDBFF]$/);
  }
});
