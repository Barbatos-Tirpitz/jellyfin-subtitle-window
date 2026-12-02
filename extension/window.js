import { applyResult, applyRunPrefs, buildOverlayMessage, createCueIndex, interpretManual, isCurrentManualRequest, newSession, pageAssRequest, parseStyledCue, runsToText } from "./model.mjs";

const originInput = document.querySelector("#origin");
const findButton = document.querySelector("#find");
const tabs = document.querySelector("#tabs");
const connectButton = document.querySelector("#connect");
const redetect = document.querySelector("#redetect");
const mode = document.querySelector("#mode");
const fontFamily = document.querySelector("#font-family");
const fontSize = document.querySelector("#font-size");
const useStyleInput = document.querySelector("#use-style");
const useColorsInput = document.querySelector("#use-colors");
const resumeButton = document.querySelector("#resume");
const status = document.querySelector("#status");
const preferenceError = document.querySelector("#preference-error");
const currentAnnouncement = document.querySelector("#current-announcement");
const output = document.querySelector("#output");
const overlayEnabled = document.querySelector("#overlay-enabled");
const overlayStatus = document.querySelector("#overlay-status");

let generation = 0;
let state = { generation, status: "disconnected" };
let session = null;
let timer;
let browsing = false;
let renderedKey = "";
let modeChanged = false;
let fontFamilyChanged = false;
let fontSizeChanged = false;
let manual = null;
let manualVersion = 0;
let detectionRunning = null;
let manualStatus = "no-source";
let detection = null;
let activeSource = null;
let nextDetectionAt = 0;
let manualExpiryTimer;
const manualRefreshInterval = 10000;
const manualMaxAge = 20000;

const messages = {
  disconnected: "Disconnected.",
  connecting: "Connecting…",
  "connection-error": "Connection lost or tab inaccessible. Retrying; check the tab, origin, and permission.",
  "no-video": "No video found in the tab's top page.",
  "ambiguous-video": "More than one video found; cannot choose safely.",
  unavailable: "No selected, available text cues are exposed yet. This does not establish subtitle or format support.",
  "ambiguous-track": "Multiple subtitle or caption tracks are selected; cannot choose safely.",
  inaccessible: "Selected track cues are inaccessible or not loaded.",
  "non-text": "Selected track contains non-text or invalid cues.",
  "no-source": "No subtitle source found (No readable subtitle track found (checked 0–9)).",
  "manual-loading": "Checking DirectPlay and loading the selected stream…",
  "verification-expired": "DirectPlay verification expired. Press Re-detect.",
  "origin-mismatch": "Page or server origin does not match the selected origin. Reverse-proxy paths are not supported.",
  "auth-error": "Jellyfin authentication failed. Sign in and retry.",
  "missing-identity": "No matching user, device, item or source session was found.",
  "ambiguous-session": "Multiple matching sessions found; cannot choose safely.",
  "unsupported-playback": "Playback is not a verified DirectPlay local video file.",
  "unsupported-source": "Video URL is not a verified static DirectPlay stream. Unsupported or duplicate URL parameters are not allowed.",
  "identity-changed": "Playback or track changed.",
  "invalid-index": "Enter a non-negative whole-number stream index.",
  "invalid-response": "Server returned invalid or oversized subtitle or metadata data.",
  "api-error": "Jellyfin request failed or timed out.",
  ready: "Connected"
};

function clearManual(reason = "no-source") {
  manualVersion++;
  clearTimeout(manualExpiryTimer);
  manual = null;
  detection = null;
  activeSource = null;
  manualStatus = reason;
}

function manualAge(selected) {
  // Either clock can advance while the other is adjusted or paused during sleep.
  return Math.max(performance.now() - selected.checkedAt, Date.now() - selected.checkedWall);
}

function expireManual(selected) {
  if (manual !== selected) return;
  const remaining = manualMaxAge - manualAge(selected);
  if (remaining > 0) {
    manualExpiryTimer = setTimeout(() => expireManual(selected), remaining);
    return;
  }
  const identity = { videoId: selected.videoId, sessionKey: selected.sessionKey };
  clearManual("verification-expired");
  detection = { phase: "blocked", identity };
  state = { generation, status: manualStatus };
  render();
}

function parseOrigin(value) {
  const url = new URL(value.trim());
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password ||
      url.pathname !== "/" || url.search || url.hash) throw new Error("Enter an HTTP(S) origin only.");
  return url.origin;
}

function permissionPattern(origin) {
  const url = new URL(origin);
  // Chrome host permission patterns do not include ports. Runtime checks do.
  return `${url.protocol}//${url.hostname}/*`;
}

function sameOrigin(url, origin) {
  try { return new URL(url).origin === origin; } catch { return false; }
}

function resetTabs() {
  tabs.replaceChildren(new Option("No tab selected", ""));
}

function updateText(element, message) {
  if (element.textContent !== message) element.textContent = message;
}

let useStyle = true;
let useColors = true;
let styleChanged = false;
let colorsChanged = false;

function cueRuns(text) {
  return applyRunPrefs(parseStyledCue(text), useStyle, useColors);
}

function cleanCueText(text) {
  return runsToText(parseStyledCue(text));
}

function appendRuns(parent, runs) {
  if (runs.length === 1 && !runs[0].italic && !runs[0].bold && !runs[0].underline && !runs[0].color) {
    parent.textContent = runs[0].text;
    return;
  }
  for (const run of runs) {
    const span = document.createElement("span");
    span.textContent = run.text;
    if (run.italic) span.style.fontStyle = "italic";
    if (run.bold) span.style.fontWeight = "bold";
    if (run.underline) span.style.textDecoration = "underline";
    if (run.color) span.style.color = run.color;
    parent.append(span);
  }
}

let overlaySocket = null;
let overlayReady = false;
let overlayLastMessage = "";
let overlayTimer;
let overlayHandshakeTimer;
let overlayHeartbeatTimer;
let overlayDelay = 500;
let overlayEnabledChanged = false;
let overlayPortIndex = 0;
let overlaySuspended = null;
let appliedFamily = "";
let appliedSize = null;

function sendOverlay(force = false) {
  if (!overlayReady || !overlaySocket) return;
  const active = state.status === "ready" ? state.active : [];
  const message = buildOverlayMessage(active.map(cue => cueRuns(cue.text)), appliedFamily, appliedSize);
  const serialized = JSON.stringify(message);
  if (serialized === overlayLastMessage && (!force || message.type !== "cue")) return;
  try {
    overlaySocket.send(serialized);
    overlayLastMessage = serialized;
    clearTimeout(overlayHeartbeatTimer);
    if (message.type === "cue") {
      overlayHeartbeatTimer = setTimeout(() => {
        if (manual && manualAge(manual) >= manualMaxAge) render();
        else sendOverlay(true);
      }, 3000);
    }
  } catch {
    overlaySocket.close();
  }
}

function stopOverlay() {
  clearTimeout(overlayTimer);
  clearTimeout(overlayHandshakeTimer);
  clearTimeout(overlayHeartbeatTimer);
  if (overlaySocket) {
    if (overlayReady) {
      try { overlaySocket.send(JSON.stringify({ type: "clear" })); } catch {}
    }
    const socket = overlaySocket;
    overlaySocket = null;
    overlayReady = false;
    socket.close();
  }
  overlayLastMessage = "";
}

function connectOverlay() {
  if (!overlayEnabled.checked) { updateText(overlayStatus, "Overlay not running"); return; }
  let socket;
  try { socket = new WebSocket(`ws://127.0.0.1:${17896 + overlayPortIndex}`); }
  catch { overlayPortIndex = (overlayPortIndex + 1) % 5; scheduleOverlayRetry(); return; }
  overlaySocket = socket;
  let opened = false;
  socket.onopen = () => {
    if (overlaySocket !== socket) return;
    opened = true;
    updateText(overlayStatus, "Waiting for overlay approval…");
    overlayHandshakeTimer = setTimeout(() => socket.close(), 65000);
  };
  socket.onmessage = event => {
    if (overlaySocket !== socket || overlayReady) return;
    let message;
    try { message = JSON.parse(event.data); } catch { socket.close(); return; }
    if (message?.type !== "ready") { socket.close(); return; }
    clearTimeout(overlayHandshakeTimer);
    overlayReady = true;
    overlayDelay = 500;
    overlayLastMessage = "";
    updateText(overlayStatus, "Connected");
    sendOverlay();
  };
  socket.onerror = () => { if (overlaySocket === socket) socket.close(); };
  socket.onclose = event => {
    if (overlaySocket !== socket) return;
    clearTimeout(overlayHandshakeTimer);
    clearTimeout(overlayHeartbeatTimer);
    overlaySocket = null;
    overlayReady = false;
    overlayLastMessage = "";
    if (event?.code === 4001) {
      overlaySuspended = "denied";
      updateText(overlayStatus, "Overlay approval denied");
    } else if (event?.code === 4000) {
      overlaySuspended = "replaced";
      updateText(overlayStatus, "Overlay used by another window");
    } else if (opened || event?.code === 1008) {
      updateText(overlayStatus, "Waiting for overlay approval…");
      scheduleOverlayRetry();
    } else {
      overlayPortIndex++;
      if (overlayPortIndex < 5) connectOverlay();
      else { overlayPortIndex = 0; updateText(overlayStatus, "Overlay not running"); scheduleOverlayRetry(); }
    }
  };
}

function scheduleOverlayRetry() {
  if (!overlayEnabled.checked || overlaySuspended) return;
  overlayTimer = setTimeout(connectOverlay, overlayDelay);
  overlayDelay = Math.min(overlayDelay * 2, 10000);
}
function restartOverlay() {
  stopOverlay();
  overlayDelay = 500;
  overlayPortIndex = 0;
  connectOverlay();
}
overlayEnabled.addEventListener("change", () => {
  overlaySuspended = null;
  overlayEnabledChanged = true;
  chrome.storage.local.set({ overlayEnabled: overlayEnabled.checked }).catch(() => preferenceProblem("Could not save overlay preference."));
  restartOverlay();
});

function disconnect(message = messages.disconnected) {
  generation++;
  session = null;
  clearManual();
  clearTimeout(timer);
  state = { generation, status: "disconnected" };
  renderedKey = "";
  output.replaceChildren();
  updateText(currentAnnouncement, "");
  updateText(status, message);
  sendOverlay();
}

function render() {
  if (manual && manualAge(manual) >= manualMaxAge) {
    const identity = { videoId: manual.videoId, sessionKey: manual.sessionKey };
    clearManual("verification-expired");
    detection = { phase: "blocked", identity };
    state = { generation, status: manualStatus };
  }
  sendOverlay();
  const message = state.status === "ready"
    ? `${messages.ready}: ${state.label} (${state.paused ? "paused" : "playing"}).`
    : messages[state.status] || messages["connection-error"];
  updateText(status, message);
  if (state.status !== "ready") {
    updateText(currentAnnouncement, "");
    output.replaceChildren();
    renderedKey = "";
    return;
  }
  const announcement = mode.value === "current"
    ? state.active.length ? state.active.map(cue => cleanCueText(cue.text)).join("\n") : "No cue at the current time."
    : "";
  updateText(currentAnnouncement, announcement);
  const shown = mode.value === "current" ? state.active : state.cues;
  const active = new Set(state.active);
  const key = JSON.stringify([mode.value, shown, state.active, useStyle, useColors]);
  if (key === renderedKey) return;
  renderedKey = key;
  const fragment = document.createDocumentFragment();
  let firstActive = null;
  for (const cue of shown) {
    const line = document.createElement("p");
    line.className = "cue";
    if (active.has(cue)) {
      line.classList.add("active");
      if (!firstActive) firstActive = line;
    }
    appendRuns(line, cueRuns(cue.text));
    fragment.append(line);
  }
  if (!shown.length && mode.value === "current") {
    const empty = document.createElement("p");
    empty.textContent = "No cue at the current time.";
    fragment.append(empty);
  }
  const previousScrollTop = output.scrollTop;
  output.replaceChildren(fragment);
  if (browsing) output.scrollTop = previousScrollTop;
  if (mode.value === "transcript" && !browsing && firstActive) {
    // Scroll the cue container only, not the extension window.
    output.scrollTop = Math.max(0, firstActive.offsetTop - output.offsetTop - output.clientHeight / 3);
  }
}

function pauseScrolling() {
  if (mode.value === "transcript" && !browsing) {
    browsing = true;
    resumeButton.hidden = false;
  }
}

for (const event of ["wheel", "touchstart", "pointerdown"]) {
  output.addEventListener(event, pauseScrolling, { passive: true });
}
output.addEventListener("keydown", event => {
  if (["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "].includes(event.key)) pauseScrolling();
});
resumeButton.addEventListener("click", () => {
  browsing = false;
  resumeButton.hidden = true;
  renderedKey = "";
  render();
});

mode.addEventListener("change", () => {
  modeChanged = true;
  chrome.storage.local.set({ mode: mode.value }).catch(() => {
    preferenceError.hidden = false;
    preferenceError.textContent = "Could not save display preference.";
  });
  renderedKey = "";
  render();
});
const fontFamilies = {
  "": "",
  system: "system-ui, sans-serif",
  arial: "Arial, sans-serif",
  roboto: "Roboto, sans-serif",
  georgia: "Georgia, serif",
  verdana: "Verdana, sans-serif",
  "sans-serif": "sans-serif",
  serif: "serif",
  monospace: "monospace"
};
const validFamily = value => typeof value === "string" && Object.hasOwn(fontFamilies, value);
const validSize = value => value === "" || (typeof value === "number" && Number.isInteger(value) && value >= 14 && value <= 48);
function preferenceProblem(message) {
  preferenceError.hidden = false;
  preferenceError.textContent = message;
}
function clearInputProblem() {
  if (preferenceError.textContent === "Enter a whole-number subtitle size from 14 to 48 px, or leave it blank.") {
    preferenceError.hidden = true;
    preferenceError.textContent = "";
  }
}
function reflowTranscript() {
  if (state.status === "ready" && mode.value === "transcript" && !browsing) {
    renderedKey = "";
    render();
  }
}
fontFamily.addEventListener("change", () => {
  fontFamilyChanged = true;
  if (!validFamily(fontFamily.value)) {
    preferenceProblem("Invalid subtitle font.");
    return;
  }
  output.style.fontFamily = fontFamilies[fontFamily.value];
  appliedFamily = fontFamily.value;
  sendOverlay();
  reflowTranscript();
  chrome.storage.local.set({ fontFamily: fontFamily.value }).catch(() => preferenceProblem("Could not save display preference."));
});
fontSize.addEventListener("input", () => {
  fontSizeChanged = true;
  const value = fontSize.value === "" ? "" : Number(fontSize.value);
  if (fontSize.validity.badInput || !validSize(value)) {
    preferenceProblem("Enter a whole-number subtitle size from 14 to 48 px, or leave it blank.");
    return;
  }
  clearInputProblem();
  output.style.fontSize = value === "" ? "" : `${value}px`;
  appliedSize = value === "" ? null : value;
  sendOverlay();
  reflowTranscript();
  chrome.storage.local.set({ fontSize: value }).catch(() => preferenceProblem("Could not save display preference."));
});
for (const [input, name, apply] of [
  [useStyleInput, "useStyle", value => { useStyle = value; styleChanged = true; }],
  [useColorsInput, "useColors", value => { useColors = value; colorsChanged = true; }]
]) {
  input.addEventListener("change", () => {
    apply(input.checked !== false);
    renderedKey = "";
    render();
    chrome.storage.local.set({ [name]: input.checked !== false }).catch(() => preferenceProblem("Could not save display preference."));
  });
}
chrome.storage.local.remove(["overlayPort", "streamIndex"]).catch(() => preferenceProblem("Could not remove obsolete settings."));
chrome.storage.local.get(["mode", "fontFamily", "fontSize", "overlayEnabled", "useStyle", "useColors"]).then(saved => {
  if (!styleChanged && typeof saved.useStyle === "boolean") { useStyle = saved.useStyle; useStyleInput.checked = useStyle; }
  if (!colorsChanged && typeof saved.useColors === "boolean") { useColors = saved.useColors; useColorsInput.checked = useColors; }
  if (saved.useStyle === false || saved.useColors === false) renderedKey = "";
  if (!modeChanged && (saved.mode === "current" || saved.mode === "transcript")) {
    mode.value = saved.mode;
    renderedKey = "";
    render();
  }
  let typographyApplied = false;
  if (!fontFamilyChanged && saved.fontFamily !== undefined) {
    if (validFamily(saved.fontFamily)) {
      fontFamily.value = saved.fontFamily;
      output.style.fontFamily = fontFamilies[saved.fontFamily];
      appliedFamily = saved.fontFamily;
      typographyApplied = true;
    } else {
      preferenceProblem("Invalid saved subtitle font.");
    }
  }
  if (!fontSizeChanged && saved.fontSize !== undefined) {
    if (validSize(saved.fontSize)) {
      fontSize.value = String(saved.fontSize);
      output.style.fontSize = saved.fontSize === "" ? "" : `${saved.fontSize}px`;
      appliedSize = saved.fontSize === "" ? null : saved.fontSize;
      typographyApplied = true;
    } else {
      preferenceProblem("Invalid saved subtitle size.");
    }
  }
  if (!overlayEnabledChanged) {
    overlayEnabled.checked = typeof saved.overlayEnabled === "boolean" ? saved.overlayEnabled : true;
    restartOverlay();
  }
  if (typographyApplied) { sendOverlay(); reflowTranscript(); }
}).catch(() => {
  preferenceError.hidden = false;
  preferenceError.textContent = "Could not load display preference.";
  if (!overlayEnabledChanged) { overlayEnabled.checked = true; restartOverlay(); }
});

originInput.addEventListener("input", () => {
  disconnect("Origin changed. Grant access and find tabs again.");
  resetTabs();
});
tabs.addEventListener("change", () => disconnect("Tab changed. Connect to continue."));
redetect.addEventListener("click", () => {
  if (overlaySuspended === "denied") { overlaySuspended = null; restartOverlay(); }
  if (detectionRunning) return;
  clearManual();
  state = { generation, status: session ? "connecting" : "disconnected" };
  render();
});

findButton.addEventListener("click", () => {
  disconnect();
  resetTabs();
  let origin;
  try {
    origin = parseOrigin(originInput.value);
  } catch {
    updateText(status, "Enter an HTTP(S) origin without a path, credentials, query, or fragment.");
    return;
  }
  const requestGeneration = generation;
  // Must be called directly from the user gesture.
  chrome.permissions.request({ origins: [permissionPattern(origin)] }).then(async granted => {
    if (requestGeneration !== generation) return;
    if (!granted) {
      updateText(status, "Server access was not granted.");
      return;
    }
    const matches = await chrome.tabs.query({ url: permissionPattern(origin) });
    if (requestGeneration !== generation) return;
    for (const tab of matches) {
      if (tab.id != null && sameOrigin(tab.url, origin)) {
        tabs.add(new Option(tab.title || `Tab ${tab.id}`, String(tab.id)));
      }
    }
    updateText(status, tabs.options.length > 1 ? "Select a matching tab and connect." : "No tabs found at that exact origin.");
  }).catch(() => {
    if (requestGeneration === generation) updateText(status, "Could not request access or list tabs.");
  });
});

function withTimeout(promise, delay = 4000) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("Timed out")), delay);
    promise.then(value => { clearTimeout(timeout); resolve(value); }, error => { clearTimeout(timeout); reject(error); });
  });
}

async function manualRequest(current, action, index, expected) {
  const results = await withTimeout(chrome.scripting.executeScript({
    target: { tabId: current.tabId }, world: "MAIN",
    func: pageAssRequest, args: [current.origin, action, index, expected]
  }), 30000);
  return results?.[0]?.result || { error: "api-error" };
}

async function detectManual(current, version) {
  if (detectionRunning) return;
  const task = { phase: "scanning", identity: null, nextCheck: 0 };
  detectionRunning = task;
  detection = task;
  nextDetectionAt = performance.now() + 3000;
  manualStatus = "manual-loading";
  try {
    const gate = (await chrome.scripting.executeScript({ target: { tabId: current.tabId }, world: "MAIN",
      func: pageAssRequest, args: [current.origin, "session", null, null] }))?.[0]?.result || { error: "api-error" };
    if (!isCurrentManualRequest(session, current, version, manualVersion, "auto") || detection !== task) return;
    if (gate.error) { manualStatus = gate.error; task.phase = "blocked"; return; }
    task.identity = { videoId: gate.videoId, sessionKey: gate.sessionKey };
    for (let index = 0; index < 10; index++) {
      const startedAt = performance.now(), startedWall = Date.now();
      const result = (await chrome.scripting.executeScript({ target: { tabId: current.tabId }, world: "MAIN",
        func: pageAssRequest, args: [current.origin, "load", index, task.identity] }))?.[0]?.result || { error: "api-error" };
      if (!isCurrentManualRequest(session, current, version, manualVersion, "auto") || detection !== task) return;
      if (result?.error) {
        if (!["invalid-response", "api-error"].includes(result.error)) { manualStatus = result.error; task.phase = "blocked"; return; }
        continue;
      }
      if (result?.videoId !== gate.videoId || result?.sessionKey !== gate.sessionKey) { manualStatus = "identity-changed"; task.phase = "blocked"; return; }
      if (!Array.isArray(result.cues) || !result.cues.length || result.cues.some(cue => typeof cue.text !== "string" || !Number.isFinite(cue.start) || !Number.isFinite(cue.end) || cue.end <= cue.start)) continue;
      if (manualAge({ checkedAt: startedAt, checkedWall: startedWall }) >= manualMaxAge) { manualStatus = "verification-expired"; task.phase = "blocked"; return; }
      manual = { videoId: result.videoId, sessionKey: result.sessionKey, cues: result.cues, cueIndex: createCueIndex(result.cues), index, checkedAt: startedAt, checkedWall: startedWall };
      activeSource = "ass";
      task.phase = "locked";
      expireManual(manual);
      return;
    }
    task.phase = "none";
    manualStatus = "no-source";
  } catch {
    if (detection === task) { task.phase = "blocked"; manualStatus = "api-error"; }
  } finally {
    if (detectionRunning === task) detectionRunning = null;
    if (session === current && version === manualVersion && detection === task && !manual) {
      state = { generation, status: manualStatus };
      render();
    }
  }
}

async function refreshManual(current, version, selected) {
  selected.verifying = true;
  const startedAt = performance.now();
  const startedWall = Date.now();
  let result;
  try {
    result = await manualRequest(current, "session", null, {
      videoId: selected.videoId, sessionKey: selected.sessionKey
    });
  } catch {
    result = { error: "api-error" };
  }
  if (!isCurrentManualRequest(session, current, version, manualVersion, "auto") || manual !== selected) return;
  if (manualAge(selected) >= manualMaxAge) {
    expireManual(selected);
  } else if (result.error || result.videoId !== selected.videoId || result.sessionKey !== selected.sessionKey) {
    const reason = result.error || "identity-changed";
    const identity = { videoId: selected.videoId, sessionKey: selected.sessionKey };
    clearManual(reason);
    if (reason !== "identity-changed") detection = { phase: "blocked", identity, nextCheck: performance.now() + 3000 };
    state = { generation, status: manualStatus };
    render();
  } else {
    selected.checkedAt = startedAt;
    selected.checkedWall = startedWall;
    selected.verifying = false;
    clearTimeout(manualExpiryTimer);
    expireManual(selected);
  }
}

async function monitorDetection(current, version, task) {
  task.checking = true;
  task.nextCheck = performance.now() + 3000;
  let result;
  try { result = await manualRequest(current, "session", null, task.identity); }
  catch { result = { error: "api-error" }; }
  if (session !== current || version !== manualVersion || detection !== task) return;
  task.checking = false;
  if (result.error || result.videoId !== task.identity.videoId || result.sessionKey !== task.identity.sessionKey) {
    clearManual(result.error || "identity-changed");
    state = { generation, status: manualStatus };
    render();
  }
}

async function poll(current) {
  if (session !== current) return;
  const version = manualVersion;
  try {
    const tab = await withTimeout(chrome.tabs.get(current.tabId));
    if (session !== current) return;
    if (!sameOrigin(tab.url, current.origin)) throw new Error("Origin changed");
    if (tab.status === "loading") throw new Error("Tab is loading");
    let snapshot;
    try {
      snapshot = await withTimeout(chrome.tabs.sendMessage(current.tabId, { type: "subtitle-snapshot", origin: current.origin }));
    } catch {
      if (session !== current) return;
      await withTimeout(chrome.scripting.executeScript({ target: { tabId: current.tabId }, files: ["content.js"] }));
      if (session !== current) return;
      snapshot = await withTimeout(chrome.tabs.sendMessage(current.tabId, { type: "subtitle-snapshot", origin: current.origin }));
    }
    if (session !== current) return;
    if (version !== manualVersion) return;
    const textState = applyResult(state, current.generation, snapshot);
    if (textState.status === "ready") {
      if (activeSource !== "text") { clearManual(); activeSource = "text"; }
      state = { ...textState, label: `TextTracks: ${textState.label}` };
    } else if (snapshot?.error || snapshot?.videoCount !== 1 || !Number.isFinite(snapshot.time)) {
      clearManual("identity-changed");
      state = textState;
    } else {
      if (activeSource === "text") clearManual();
      if (!manual) {
        if (detection?.phase === "none" || detection?.phase === "blocked") {
          if (!detection.identity) {
            if (performance.now() >= nextDetectionAt) clearManual();
          } else {
            const result = await manualRequest(current, "identity", null, detection.identity);
            if (session !== current || version !== manualVersion) return;
            if (result.error === "identity-changed" || (!result.error && result.videoId !== detection.identity.videoId)) clearManual("identity-changed");
            else if (!detection.checking && performance.now() >= (detection.nextCheck || 0)) void monitorDetection(current, version, detection);
          }
        }
        if (!detection) {
          if (!detectionRunning && performance.now() >= nextDetectionAt) void detectManual(current, manualVersion);
          else manualStatus = "manual-loading";
        }
        state = { generation, status: manualStatus };
      } else {
        const selected = manual;
        const result = await manualRequest(current, "identity", null, { videoId: selected.videoId, sessionKey: selected.sessionKey });
        if (!isCurrentManualRequest(session, current, version, manualVersion, "auto") || manual !== selected) return;
        if (manualAge(selected) >= manualMaxAge) expireManual(selected);
        else if (result.error || result.videoId !== selected.videoId) {
          const reason = result.error || "identity-changed";
          const identity = { videoId: selected.videoId, sessionKey: selected.sessionKey };
          clearManual(reason);
          if (reason !== "identity-changed") detection = { phase: "blocked", identity, nextCheck: performance.now() + 3000 };
          state = { generation, status: manualStatus };
        } else {
          if (!selected.verifying && manualAge(selected) >= manualRefreshInterval) void refreshManual(current, version, selected);
          state = { generation, ...interpretManual(snapshot, selected) };
        }
      }
    }
  } catch {
    if (session !== current) return;
    if (version !== manualVersion) return;
    clearManual("identity-changed");
    state = applyResult(state, current.generation, { error: "connection" });
  } finally {
    if (session === current) {
      render();
      timer = setTimeout(() => poll(current), 500);
    }
  }
}

connectButton.addEventListener("click", () => {
  if (overlaySuspended === "denied") { overlaySuspended = null; restartOverlay(); }
  let origin;
  try { origin = parseOrigin(originInput.value); } catch {
    disconnect("Enter a valid server origin.");
    return;
  }
  if (!tabs.value) {
    disconnect("Select a matching tab first.");
    return;
  }
  disconnect();
  session = { origin, tabId: Number(tabs.value), generation };
  state = newSession(generation);
  render();
  poll(session);
});

chrome.tabs.onUpdated.addListener((tabId, change) => {
  if (!session || tabId !== session.tabId || (change.status !== "loading" && !change.url)) return;
  const previous = session;
  clearTimeout(timer);
  clearManual("identity-changed");
  generation++;
  session = { ...previous, generation };
  state = newSession(generation);
  renderedKey = "";
  render();
  const current = session;
  timer = setTimeout(() => poll(current), 500);
});

chrome.runtime.onMessage.addListener((message, sender) => {
  if (message?.type !== "subtitle-video-changed" || !session ||
      sender.id !== chrome.runtime.id || sender.tab?.id !== session.tabId) return;
  clearManual("identity-changed");
  state = { generation, status: manualStatus };
  render();
});

chrome.tabs.onRemoved.addListener(tabId => {
  if (session && session.tabId === tabId) {
    disconnect("Selected tab was closed.");
    resetTabs();
  }
});

chrome.permissions.onRemoved.addListener(removed => {
  if (removed.origins?.length) {
    disconnect("Site access changed or was revoked. Grant access and reconnect.");
    resetTabs();
  }
});
