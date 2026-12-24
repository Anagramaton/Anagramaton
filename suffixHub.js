// suffixHub.js
// Unlimited-mode bootstrap for the browser generator (gridLogic.js, Step 2b).
//
// Draws a suffix from the rotation deck (e.g. "MAN"), then lays a "hub": a few long words that all run through the
// same suffix tiles. The word base is every long word that CONTAINS the suffix — ending in it (GENTLEMAN) or merely
// holding it (ANTIROMANTIC). The hub is sized by SCORE, not by word count: each board draws a random target from
// HUB_SCORE_RANGE and words are added until the hub's combined score lands there. The score is the solver's own
// (reuse + length multipliers, via scoreWordSet), so a hub of nested relatives — HUMANIZING / UNHUMANIZED /
// REHUMANIZING — counts for what it is really worth in the Top 10. A modest target puts a few hub words among the
// board's best without crowding it out, and because the target, the seed and every pick are random, the same suffix
// gives different words and a different hub score each time it comes round.
//
// DOM-free and gameState-free: the caller passes in everything mutable (rotation memory, candidates, grid size).

import suffixList from './suffixList.js';
import { letterPoints } from './constants.js';
import { ADJ_DIRS } from './gridCoords.js';
import { findPath } from './pathfinding.js';
import { scoreWordSet, wordMultiplier } from './scoreLogic.js';
import { buildBoardEntries } from './scoringAndSolver.js';
import { OVERLAP_PATH_OPTS, makeStandardPlacer, pickWeighted, placeWordOnPath } from './boardGenCommon.js';
import { shuffledArray } from './utils.js';

// ─────────────────────────────────────────────────────────────────────────────
// Tunables
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Every board draws its hub's target score uniformly from this band. In the A/B, roughly 950 hub points claimed one
 * Top-10 slot, so 1,500–4,500 gives the hub about 2–5 of the 10 slots: part of the board's best words, never all.
 */
export const HUB_SCORE_RANGE = [1500, 4500];

const HUB_TOLERANCE      = 0.15;  // a hub within ±15% of its target counts as on target
const HUB_MAX_WORDS      = 8;     // hard cap, whatever the target
const HUB_SEED_SAMPLE    = 16;    // random base words the seed is drawn from (weighted by solo score)
const HUB_SHORTLIST      = 20;    // best-aligned candidates tried per growth step
const HUB_SHORTLIST_WILD = 4;     // plus a few less-aligned ones, so unrelated words still get a look
const HUB_ATTEMPTS       = 3;     // hubs grown per suffix; the one nearest the target wins
const HUB_SUFFIX_TRIES   = 3;     // suffixes drawn before giving up
const HUB_RECENT_MAX     = 40;    // hub words remembered across suffixes (related suffixes — ATE / ATES — share words)
const HUB_HISTORY_MAX    = 3;     // hubs remembered PER suffix: it comes round every ~60 boards, far past HUB_RECENT_MAX
const HUB_MIN_BASE       = 10;    // exclusion is relaxed rather than leave fewer than this many words to draw from

// ─────────────────────────────────────────────────────────────────────────────
// Scoring + word base
// ─────────────────────────────────────────────────────────────────────────────

/** What a word is worth on its own: face values × length / anagram multiplier (no tile reuse). */
const soloScore = (word) =>
  [...word].reduce((sum, ch) => sum + (letterPoints[ch] || 1), 0) * wordMultiplier(word);

/** Combined score of a set of placed words — the solver's reuse + length multipliers. */
const scoreHub = (placed) =>
  scoreWordSet(buildBoardEntries(placed)).reduce((sum, s) => sum + s, 0);

/**
 * Every long word that contains `suffix` anywhere — as its ending or not — with each index it occurs at.
 * Returns [{ word, occ: [index, ...] }].
 */
export function buildSuffixBase(longCandidates, suffix) {
  const base = [];
  for (const word of longCandidates) {
    const occ = [];
    for (let i = word.indexOf(suffix); i !== -1; i = word.indexOf(suffix, i + 1)) occ.push(i);
    if (occ.length) base.push({ word, occ });
  }
  return base;
}

/**
 * Tiles two words would share if both ran through the same suffix tiles: the suffix itself plus however many
 * letters match on each side of it. a's suffix starts at index ia, b's at ib, m is the suffix length.
 */
function alignedShare(a, ia, b, ib, m) {
  let left = 0;
  while (left < ia && left < ib && a[ia - 1 - left] === b[ib - 1 - left]) left++;
  let right = 0;
  while (ia + m + right < a.length && ib + m + right < b.length && a[ia + m + right] === b[ib + m + right]) right++;
  return m + left + right;
}

// ─────────────────────────────────────────────────────────────────────────────
// Placement through the hub tiles
// ─────────────────────────────────────────────────────────────────────────────

/** First path for `letters` that starts on a neighbour of `tile`. `visited` (hub tiles + anything already laid) is respected and extended. */
function growFrom(grid, tile, letters, visited, gridRadius) {
  for (const [dq, dr] of shuffledArray(ADJ_DIRS)) {
    const path = findPath(grid, letters, tile.q + dq, tile.r + dr, 0, visited, gridRadius, OVERLAP_PATH_OPTS);
    if (path) return path;
  }
  return null;
}

/**
 * Lay `word` so its suffix (at index `occIdx`) sits exactly on `hubTiles`, growing the rest outward from the two
 * ends of the hub over free tiles or tiles that already hold the right letter. Returns the full path or null.
 */
export function anchoredPath(grid, word, occIdx, hubTiles, gridRadius) {
  const m = hubTiles.length;
  const visited = new Set(hubTiles.map((t) => t.key));
  let before = [];
  let after = [];

  if (occIdx > 0) {
    const back = growFrom(grid, hubTiles[0], [...word.slice(0, occIdx)].reverse().join(''), visited, gridRadius);
    if (!back) return null;
    before = back.reverse();
  }
  if (occIdx + m < word.length) {
    const forward = growFrom(grid, hubTiles[m - 1], word.slice(occIdx + m), visited, gridRadius);
    if (!forward) return null;
    after = forward;
  }
  return [...before, ...hubTiles, ...after];
}

// ─────────────────────────────────────────────────────────────────────────────
// Growing one hub toward a target score
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Seed a word on an empty scratch grid, then keep adding words through its suffix tiles until the hub's combined
 * score is within HUB_TOLERANCE of `target` (or the cap / no closer word is reached).
 * Returns { hub: [{ word, path, idx, gain, score }], total, hubKeys } or null if no seed could be placed.
 */
function growHub(base, suffix, target, { coords, gridRadius }) {
  const m = suffix.length;
  const grid = {};
  const hub = [];
  const used = new Set();
  const placeSeed = makeStandardPlacer(grid, shuffledArray);
  let hubTiles = null;

  // Seed: a random sample of the base, drawn by solo score
  for (let tries = 0; tries < 6 && !hubTiles; tries++) {
    const sample = shuffledArray(base).slice(0, HUB_SEED_SAMPLE);
    const { item } = pickWeighted(sample.map((cand) => ({ item: cand, w: soloScore(cand.word) })));
    const placed = placeSeed(item.word, coords, gridRadius, new Set(), Math.random);
    if (!placed) continue;

    const idx = item.occ[Math.floor(Math.random() * item.occ.length)];
    placeWordOnPath(grid, item.word, placed.path);
    hubTiles = placed.path.slice(idx, idx + m);
    hub.push({ word: item.word, path: placed.path, idx, gain: 0 });
    used.add(item.word);
  }
  if (!hubTiles) return null;

  let total = scoreHub(hub);
  hub[0].gain = total;

  const inBandLow  = target * (1 - HUB_TOLERANCE);
  const inBandHigh = target * (1 + HUB_TOLERANCE);

  while (hub.length < HUB_MAX_WORDS && total < inBandLow) {
    // Shortlist: words that would share the most tiles with the hub so far (nested relatives), plus a few wildcards
    const ranked = [];
    for (const cand of base) {
      if (used.has(cand.word)) continue;
      let share = 0;
      for (const h of hub) for (const j of cand.occ) share = Math.max(share, alignedShare(h.word, h.idx, cand.word, j, m));
      ranked.push({ cand, key: share + Math.random() * 0.9 });
    }
    ranked.sort((a, b) => b.key - a.key);
    const shortlist = [
      ...ranked.slice(0, HUB_SHORTLIST),
      ...shuffledArray(ranked.slice(HUB_SHORTLIST, 400)).slice(0, HUB_SHORTLIST_WILD),
    ];

    // Lay each through the hub tiles for real, and score it exactly (hub + word) minus the hub as it stands
    const options = [];
    for (const { cand } of shortlist) {
      let best = null;
      for (const idx of shuffledArray(cand.occ)) {
        for (let attempt = 0; attempt < 2; attempt++) {
          const path = anchoredPath(grid, cand.word, idx, hubTiles, gridRadius);
          if (!path) continue;
          const after = scoreHub([...hub, { word: cand.word, path }]);
          if (!best || after > best.after) best = { word: cand.word, path, idx, after, gain: after - total };
        }
      }
      if (best) options.push(best);
    }

    // Only words that bring the hub closer to the target than it is now
    const closer = options
      .filter((o) => o.gain > 0 && o.after < 2 * target - total)
      .sort((a, b) => Math.abs(a.after - target) - Math.abs(b.after - target));
    if (!closer.length) break;

    // Bigger steps are favoured, landing in the band is favoured, overshooting it is not; the draw is still random
    const { option } = pickWeighted(closer.map((o) => ({
      option: o,
      w: o.gain ** 2
        * (o.after >= inBandLow && o.after <= inBandHigh ? 3 : 1)
        * Math.exp(-Math.max(0, o.after - inBandHigh) / (HUB_TOLERANCE * target)),
    })));

    placeWordOnPath(grid, option.word, option.path);
    hub.push({ word: option.word, path: option.path, idx: option.idx, gain: option.gain });
    used.add(option.word);
    total = option.after;
  }

  const scores = scoreWordSet(buildBoardEntries(hub));
  hub.forEach((h, i) => { h.score = scores[i]; });
  return { hub, total, hubKeys: hubTiles.map((t) => t.key) };
}

// ─────────────────────────────────────────────────────────────────────────────
// Public entry point
// ─────────────────────────────────────────────────────────────────────────────

/** Next suffix off the rotation deck; reshuffles all of suffixList into it whenever it runs dry. */
function drawSuffix(memory, log) {
  if (!memory.suffixDeck || memory.suffixDeck.length === 0) {
    memory.suffixDeck = shuffledArray(suffixList.map((s) => s.toUpperCase()));
    log(`🔀 Suffix deck reshuffled — ${memory.suffixDeck.length} suffixes in rotation`);
  }
  return memory.suffixDeck.pop();
}

/**
 * Draw a suffix and build its hub.
 *   ctx    = { longCandidates, coords, gridRadius, log? }   (log is called with one string per diagnostic line)
 *   memory = any object that persists between boards — holds suffixDeck, recentHubWords and hubHistory (gameState in the browser)
 * Returns { suffix, target, total, ending, inside, hubKeys, words: [{ word, path, gain, score }] } or null when no
 * suffix could build a hub of at least two words (the caller then falls back to a single anchor).
 */
export function buildSuffixHub({ longCandidates, coords, gridRadius, log = () => {} }, memory) {
  const [lo, hi] = HUB_SCORE_RANGE;
  const recent = (memory.recentHubWords ??= []);

  for (let s = 0; s < HUB_SUFFIX_TRIES; s++) {
    const suffix = drawSuffix(memory, log);
    const base = buildSuffixBase(longCandidates, suffix);
    const ending = base.filter((b) => b.word.endsWith(suffix)).length;
    const inside = base.length - ending;
    log(`🎯 Bootstrap suffix: "${suffix}" — base: ${ending} ending + ${inside} inside — ${memory.suffixDeck.length} remaining in deck`);
    if (base.length < 2) continue;

    // Don't hand back words used recently (by any suffix) or by this suffix's last few hubs. A short base can't
    // spare them all, so the history is relaxed (3 hubs back, then 2, 1, 0) before the base would run too thin.
    const history = ((memory.hubHistory ??= {})[suffix] ??= []);   // word lists of this suffix's last hubs, newest first
    let pool = base;
    for (const hubsBack of [HUB_HISTORY_MAX, 2, 1, 0]) {
      const skip = new Set([...recent, ...history.slice(0, hubsBack).flat()]);
      const fresh = base.filter((b) => !skip.has(b.word));
      if (fresh.length >= HUB_MIN_BASE) { pool = fresh; break; }
    }

    const target = Math.round(lo + Math.random() * (hi - lo));
    log(`🎚️ Hub score target: ${target} (band ${lo}–${hi})`);

    let best = null;
    for (let attempt = 0; attempt < HUB_ATTEMPTS; attempt++) {
      const grown = growHub(pool, suffix, target, { coords, gridRadius });
      if (!grown || grown.hub.length < 2) continue;
      if (!best || Math.abs(grown.total - target) < Math.abs(best.total - target)) best = grown;
      if (Math.abs(best.total - target) <= HUB_TOLERANCE * target) break;
    }
    if (!best) {
      log(`⚠️ "${suffix}" could not build a hub — drawing another suffix`);
      continue;
    }

    const used = best.hub.map((h) => h.word);
    recent.push(...used);
    recent.splice(0, Math.max(0, recent.length - HUB_RECENT_MAX));
    history.unshift(used);
    history.length = Math.min(history.length, HUB_HISTORY_MAX);

    return {
      suffix, target, total: best.total, ending, inside, hubKeys: best.hubKeys,
      words: best.hub.map(({ word, path, gain, score }) => ({ word, path, gain, score })),
    };
  }
  return null;
}
