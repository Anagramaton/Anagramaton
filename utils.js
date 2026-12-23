// ▸ Create a hexagon's corner points as a polygon string for SVG
export function createHexPoints(cx, cy, r) {
  if (typeof cx !== 'number' || typeof cy !== 'number' || typeof r !== 'number') {
    throw new Error('Invalid arguments passed to createHexPoints');
  }

  const points = [];
  for (let i = 0; i < 6; i++) {
    const angle = Math.PI / 3 * i;
    const x = cx + r * Math.cos(angle);
    const y = cy + r * Math.sin(angle);
    points.push(`${x.toFixed(2)},${y.toFixed(2)}`);
  }
  return points.join(' ');
}

// ▸ Check if two hex tiles are neighbors using axial coordinates
export function areAxialNeighbors(a, b) {
  const deltaQ = Math.abs(a.q - b.q);
  const deltaR = Math.abs(a.r - b.r);
  const deltaS = Math.abs(a.s - b.s);
  return deltaQ + deltaR + deltaS === 2;
}

// ▸ Shuffle array (Fisher–Yates, non-mutating)
export function shuffledArray(arr = []) {
  const copy = Array.isArray(arr) ? arr.slice() : Array.from(arr);
  for (let i = copy.length - 1; i > 0; i--) {
    const j = (Math.random() * (i + 1)) | 0;
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

// ▸ Seeded RNG (LCG) — returns a () => [0,1) function. Used by the board generators and Hexacore.
export function mkSeededRng(seed) {
  let s = (seed >>> 0) || 1;
  return () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 0x100000000;
}

// ▸ FNV-1a 32-bit string hash (stable seeds for daily boards / campaign levels)
export function fnv1a32(input) {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

// ▸ Escape text for innerHTML (safe in element text and in quoted attribute values)
export function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// ▸ Date strings (YYYY-MM-DD)
const pad2 = (n) => String(n).padStart(2, '0');

/** Local-time date of `d`. */
export function isoDateLocal(d = new Date()) {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

/** UTC date of `d`. */
export function isoDateUTC(d = new Date()) {
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}

/** Fixed UTC-5 "EST" offset the board workflows and the daily-board lookup both use (not DST-adjusted). */
export const EST_OFFSET_MS = -5 * 60 * 60 * 1000;

/** Date at `nowMs` shifted by a fixed UTC offset (default: EST). */
export function estDateStr(nowMs = Date.now(), offsetMs = EST_OFFSET_MS) {
  return isoDateUTC(new Date(nowMs + offsetMs));
}

/** Date in America/New_York — daily boards reset at midnight ET. Falls back to local time without Intl. */
export function easternDateStr(d = new Date()) {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/New_York',
      year: 'numeric', month: '2-digit', day: '2-digit',
    }).formatToParts(d);
    const get = type => parts.find(p => p.type === type)?.value ?? '';
    return `${get('year')}-${get('month')}-${get('day')}`;
  } catch (_) {
    return isoDateLocal(d);
  }
}

// ▸ localStorage JSON helpers — never throw (private mode / quota / corrupt data).
//   loadJSON returns `fallback` when the key is missing, empty or unparsable.
export function loadJSON(key, fallback = null) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch (_) {
    return fallback;
  }
}

export function saveJSON(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch (_) {}
}
