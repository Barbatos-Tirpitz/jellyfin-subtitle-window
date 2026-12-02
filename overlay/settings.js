'use strict';

const MIN_WIDTH = 200;
const MAX_COORD = 100000;

function validPosition(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const { x, y, width } = value;
  if (!Number.isFinite(x) || !Number.isFinite(y) || Math.abs(x) > MAX_COORD || Math.abs(y) > MAX_COORD) return null;
  const position = { x: Math.round(x), y: Math.round(y) };
  if (Number.isFinite(width) && width >= MIN_WIDTH && width <= MAX_COORD) position.width = Math.round(width);
  return position;
}

function parseSettings(raw) {
  let data;
  try { data = JSON.parse(typeof raw === 'string' ? raw : String(raw)); } catch { return { position: null }; }
  return { position: data && typeof data === 'object' ? validPosition(data.position) : null };
}

function overlap(a, b) {
  const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? w * h : 0;
}

// Returns bounds fully inside the work area of the best matching display, or null without displays.
function clampPosition(position, workAreas, height, defaultWidth) {
  const valid = validPosition(position);
  const areas = (Array.isArray(workAreas) ? workAreas : []).filter(a => a && [a.x, a.y, a.width, a.height].every(Number.isFinite) && a.width > 0 && a.height > 0);
  if (!valid || !areas.length) return null;
  const wanted = { x: valid.x, y: valid.y, width: valid.width || defaultWidth, height };
  let best = areas[0];
  let bestScore = -1;
  for (const area of areas) {
    const score = overlap(wanted, area);
    if (score > bestScore) { best = area; bestScore = score; }
  }
  const width = Math.max(1, Math.min(wanted.width, best.width));
  const h = Math.min(height, best.height);
  return {
    x: Math.min(Math.max(wanted.x, best.x), best.x + best.width - width),
    y: Math.min(Math.max(wanted.y, best.y), best.y + best.height - h),
    width,
    height: h
  };
}

module.exports = { parseSettings, clampPosition, validPosition };
