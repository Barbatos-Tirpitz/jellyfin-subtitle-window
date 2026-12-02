'use strict';

const MAX_FRAME_BYTES = 4096;
const MAX_TEXT_JSON_BYTES = 3072;
const FONTS = new Set([
  'system-ui', 'Arial', 'Segoe UI', 'Roboto', 'Verdana', 'Trebuchet MS',
  'Times New Roman', 'Georgia', 'Consolas', 'Comic Sans MS'
]);

function sanitizeStyle(fontFamily, fontSize) {
  return {
    fontFamily: FONTS.has(fontFamily) ? fontFamily : 'system-ui',
    fontSize: fontSize === null ? 32 : Math.max(14, Math.min(96, Math.round(fontSize)))
  };
}

const MAX_RUNS = 24;
const MAX_TEXT = 1000;

function parseRuns(frame) {
  if (Array.isArray(frame.runs)) {
    if (frame.runs.length > MAX_RUNS) return null;
    let length = 0;
    let jsonBytes = 2;
    const runs = [];
    for (const run of frame.runs) {
      if (!run || typeof run !== 'object' || Array.isArray(run) || typeof run.t !== 'string') return null;
      length += run.t.length;
      jsonBytes += Buffer.byteLength(JSON.stringify(run.t), 'utf8') - 2;
      if (length > MAX_TEXT || jsonBytes > MAX_TEXT_JSON_BYTES) return null;
      runs.push({
        t: run.t,
        i: run.i === 1 ? 1 : 0,
        b: run.b === 1 ? 1 : 0,
        u: run.u === 1 ? 1 : 0,
        c: typeof run.c === 'string' && /^#[0-9a-f]{6}$/i.test(run.c) ? run.c.toLowerCase() : null
      });
    }
    return runs;
  }
  if (typeof frame.text === 'string' && frame.text.length <= MAX_TEXT &&
      Buffer.byteLength(JSON.stringify(frame.text), 'utf8') <= MAX_TEXT_JSON_BYTES) {
    return [{ t: frame.text, i: 0, b: 0, u: 0, c: null }];
  }
  return null;
}

function parseFrame(raw) {
  if (typeof raw !== 'string' && !Buffer.isBuffer(raw)) return null;
  if (Buffer.byteLength(raw) > MAX_FRAME_BYTES) return null;
  let frame;
  try {
    frame = JSON.parse(raw.toString());
  } catch {
    return null;
  }
  if (!frame || typeof frame !== 'object' || Array.isArray(frame)) return null;
  if (frame.type === 'clear') return { type: 'clear' };
  if (frame.type === 'cue' && typeof frame.fontFamily === 'string' &&
      (frame.fontSize === null || (typeof frame.fontSize === 'number' && Number.isFinite(frame.fontSize)))) {
    const runs = parseRuns(frame);
    if (runs) return { type: 'cue', runs, ...sanitizeStyle(frame.fontFamily, frame.fontSize) };
  }
  return null;
}

function originAllowed(origin) {
  return typeof origin === 'string' && /^chrome-extension:\/\/[a-p]{32}$/.test(origin);
}

function isApproved(allowed, origin) {
  return originAllowed(origin) && Array.isArray(allowed) && allowed.includes(origin);
}

function addApproval(allowed, origin) {
  if (!originAllowed(origin)) throw new TypeError('Invalid extension origin');
  return [...new Set([...(Array.isArray(allowed) ? allowed.filter(originAllowed) : []), origin])];
}

module.exports = { parseFrame, originAllowed, isApproved, addApproval, sanitizeStyle };
