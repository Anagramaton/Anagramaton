// boardGenCommon.js
// Board-generation helpers shared by gridLogic.js (browser fallback generator) and gridLogicPure.js
// (Node generator behind the daily / unlimited board workflows).
//
// DOM-free: everything mutable (grid, placedWords, shuffle) is passed in; nothing here reads or writes
// gameState. The two generators keep their own orchestration — they differ in the suffix / bootstrap /
// branching steps — so only code that was identical in both lives here. Every helper is a verbatim move
// of the code it replaced, so the order of Math.random / RNG calls (and therefore every generated board)
// is unchanged.

import { letterFrequencies, letterPoints, reuseMultipliers } from './constants.js';
import { hexKey, hexDistance } from './gridCoords.js';
import { findPath } from './pathfinding.js';
import { countOverlap } from './overlapUtils.js';
import { wordMultiplier } from './scoreLogic.js';
import { isoDateUTC, mkSeededRng, shuffledArray } from './utils.js';
import blockedWords from './blockedWords.js';

// ─────────────────────────────────────────────────────────────────────────────
// Daily seed + deterministic shuffling
// ─────────────────────────────────────────────────────────────────────────────

/** Today's board id in UTC, e.g. "2026_12_24". */
export function getDailyId() {
  return isoDateUTC().replace(/-/g, '_');
}

/** Seeded RNG for today's daily board, plus the id it was derived from. */
export function createDailyRng() {
  const dailyId = getDailyId();
  const seedNum = Array.from(dailyId)
    .reduce((h, c) => ((h * 131) ^ c.charCodeAt(0)) >>> 0, 2166136261);
  return { dailyId, rng: mkSeededRng(seedNum) };
}

/**
 * Run fn() with Math.random replaced by rng so EVERY call inside (findPath, shuffledArray, ...) is
 * deterministic. Math.random is always restored.
 */
export function withMathRandom(rng, fn) {
  const originalRandom = Math.random;
  Math.random = rng;
  try {
    return fn();
  } finally {
    Math.random = originalRandom;
  }
}

/** Fisher–Yates shuffle that uses state.dailyRng in daily mode and Math.random otherwise. */
export function seededShuffle(arr, state) {
  if (state.mode !== 'daily' || !state.dailyRng) {
    return shuffledArray(arr);
  }
  const copy = Array.isArray(arr) ? arr.slice() : Array.from(arr);
  const r = state.dailyRng;
  for (let i = copy.length - 1; i > 0; i--) {
    const j = (r() * (i + 1)) | 0;
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

// ─────────────────────────────────────────────────────────────────────────────
// Candidate words
// ─────────────────────────────────────────────────────────────────────────────

export const TECHY_RE = new RegExp(
  '(ENCEPHAL|NEURO|EAE|DAE|SULF|PHEN|CHEM|BLASTU|PHYL|CYTE|PHAGE|INASE|AMIDE|IMIDE|' +
  // Biology / medicine
  'ADENYL|ADREN|AMIN(?:O|E)|ANGIO|ANTIB|BACILL|BACTER|BENZEN|BENZ(?:OA|OY)|BIOPS|' +
  'CARBOX|CARCI|CATALY|CELLUL|CHOLIN|CHROM(?:AT|OS)|COENZ|CORTIS|CYTOS|DEOXYRIB|' +
  'DIPLOC|DIPHTHERI|DISACCH|DIURET|EMBRYO|ENDOCR|ENZYM|EPIGLOTT|EPITHE|ERYTHR|' +
  'ESTROG|FERMENT|FIBRIN|FILAMENT|FLAGELL|GAMET|GASTRO|GLOBIN|GLUCOS|GLYCO|' +
  'GONAD|HAEMAT|HAEMO|HEMAT|HEMO|HEPAT|HISTOL|HORMON|HYDR(?:OX|OG)|HYPOTH|' +
  'IMMUN|INSULIN|INTESTI|ISOMER|KERAT|KINASE|LACTOS|LEUKOCYT|LIGAMENT|LIPASE|' +
  'LYMPHOC|LYSOSOM|MACROPHAG|MALIGN|MEMBRAN|METABOL|METASTA|MICROB|MITOCH|MOLEC|' +
  'MONOCYT|MUCOS|MYELIN|MYOSIN|NEPHRO|NUCLE(?:IC|OT|US)|ONCOL|ORGANELL|OSMOS|' +
  'OSTEOB|PANCREA|PARAMET|PATHOG|PEPTID|PERITON|PHAGOC|PHOSPH|PHOTOSYN|PITUITAR|' +
  'PLASM(?:ID|A)|PLATELET|POLYMER|POLYPEPT|PROKAR|PROTE(?:IN|AS)|PROT(?:OZ|ON)|' +
  'PULMON|RECEPTOR|RIBOSOM|SEROTON|SERUM|SIGNALING|STEROID|SYMBIOSI|SYNAPS|' +
  'TELOMER|THROMBOC|THYROID|TOXICOL|TRANSCRI|TRANSLAT|TRYPSIN|TUBULIN|VACUOL|' +
  'VALENC|VASODIL|VASOCONSTRI|VENTRICL|VESICL|VIRAL|VIROL|ZYMO|' +
  // Chemistry / physics
  'ACETYL|ALDEHYD|ALKALOID|ALKYLT|ALLOTROP|ANION|ANTIMAT|AROMAT|ATOM(?:IC)|' +
  'BIOLUM|CALORI|CARBIN|CARBONATE|CATALYS|CATHOD|CATION|CHROMAT|COAGUL|COHES|' +
  'COLLOID|COMBUS|COMPOUND|CONDENS|COVALENT|CRYSTAL|DECOMPOS|DIFFRACT|DILUT|' +
  'DISTILL|ELECTRO|EMULSIF|ENDOTHERM|EQUIMOL|EXOTHERM|FLOCCUL|FLUORESC|FRACT|' +
  'FULVAT|GALVAN|HALOGEN|HYDROLYSI|HYGROSCOP|INORGANIC|ION(?:IC)|ISOBAR|ISOTOP|' +
  'KINETIC|LATENT|LITMUS|MAGNETI|MOLAL|MOLAR|MOLECULE|NEUTRON|NITRAT|NITRIF|' +
  'NUCLEOPHIL|ORBITAL|OXIDAT|OXIDIZ|OZONOL|PEPTIDYL|PERIODI|PHOSPHOR|PHOTOLYS|' +
  'PHOTON|PRECIPIT|PROTON|QUANT(?:UM|IZ)|RADIOACT|REACT(?:ANT|ION)|REDOX|' +
  'REFRACT|RENORMALI|RESONANC|SALINITY|SATURATE|SOLUBIL|SOLVENT|SPECTRO|STOICHI|' +
  'SUBLIM|SUPERCOND|SURFACT|THERMO|TITRAT|VALENCE|VISCOSIT|VOLATIL|WAVEFORM)',
  'i'
);

const MIN_FRIENDLY_LEN = 4;
const LONG_MIN = 9;
const LONG_MAX = 14;

/** Obscure words (blockedWords.js): they stay in the dictionary, so players can still type them, but are never placed on a board. */
const BLOCKED_WORDS = new Set(blockedWords.map((w) => w.toUpperCase()));

export const isLong = (w) => w.length >= LONG_MIN && w.length <= LONG_MAX;

/**
 * Words a generator may place: letters only, 4..max length, no lab-coat vocabulary (TECHY_RE) and nothing on the
 * blockedWords.js list — shuffled, then sorted longest-first. longCandidates is the 9–14 letter subset.
 */
export function buildCandidates(wordList, gridRadius, shuffle) {
  const maxFriendlyLen = Math.min(14, Math.floor(3.5 * gridRadius + 1));

  function isFriendlyWord(w) {
    if (w.length < MIN_FRIENDLY_LEN || w.length > maxFriendlyLen) return false;
    if (!/^[A-Za-z]+$/.test(w)) return false;
    if (TECHY_RE.test(w)) return false;
    if (BLOCKED_WORDS.has(w)) return false;
    return true;
  }

  const candidates = shuffle(
    wordList.map((w) => w.toUpperCase()).filter(isFriendlyWord)
  ).sort((a, b) => b.length - a.length);

  return { candidates, longCandidates: candidates.filter(isLong) };
}

// ─────────────────────────────────────────────────────────────────────────────
// Placement helpers bound to a board
// ─────────────────────────────────────────────────────────────────────────────

/** Minimum letters a general-fill word must share with the board. */
export const MIN_WORD_OVERLAP = 2;

/** findPath options for growing words through letters that are already on the board. */
export const STANDARD_PATH_OPTS = Object.freeze({
  allowZigZag:   true,
  preferOverlap: false,
  wallBuffer:    0,
  maxEdgeRun:    999,
  maxStraight:   5,
});
export const OVERLAP_PATH_OPTS = Object.freeze({
  allowZigZag:   true,
  preferOverlap: true,
  wallBuffer:    0,
  maxEdgeRun:    999,
  maxStraight:   5,
});

/** Helpers that read the live grid / placedWords of one board. */
export function makeBoardHelpers(grid, placedWords) {
  const countLongPlaced = () =>
    placedWords.reduce((n, p) => n + (p.word && isLong(p.word) ? 1 : 0), 0);

  const hasConflict = (path, word) => {
    for (let i = 0; i < path.length; i++) {
      const { key } = path[i];
      const ch = word[i];
      const existing = grid[key];
      if (existing && existing !== ch) return true;
    }
    return false;
  };

  const countOverlapLocal = (path, word) => countOverlap(grid, path, word);

  function estimatePlacementScore(word, path) {
    let baseFaceSum = 0;
    let overlapBoost = 0;

    for (let i = 0; i < path.length; i++) {
      const { key } = path[i];
      const letter = word[i];
      const face = letterPoints[letter] || 1;
      const existing = grid[key];

      if (existing === letter) {
        let uses = 0;
        for (const pw of placedWords) {
          if (!pw.path) continue;
          for (const step of pw.path) {
            if (step.key === key) { uses++; break; }
          }
        }
        const nextUses = uses + 1;
        const nextMult = nextUses >= 3 ? reuseMultipliers[3] : (reuseMultipliers[nextUses] || 1);
        const priorMult = uses >= 3 ? reuseMultipliers[3] : (reuseMultipliers[uses] || 1);
        overlapBoost += face * (nextMult - priorMult);
      } else {
        baseFaceSum += face;
      }
    }

    return (baseFaceSum + overlapBoost) * wordMultiplier(word);
  }

  const placementScore = (word, overlaps, pathLen, path) => {
    const estimated = estimatePlacementScore(word, path);
    const newLetters = pathLen - overlaps;
    const W_OVERLAP = 2.0;
    const W_NEW_PEN = 0.4;
    return estimated + W_OVERLAP * overlaps - W_NEW_PEN * newLetters;
  };

  const placementScore2 = (word, overlaps, anchorTouches, pathLen, path) => {
    const estimated = estimatePlacementScore(word, path);
    const newLetters = pathLen - overlaps;
    const W_ANCHOR = 30;
    const W_OVERLAP = 3;
    const W_NEW_PEN = 1.4;
    return (
      estimated +
      W_ANCHOR * anchorTouches +
      W_OVERLAP * overlaps -
      W_NEW_PEN * newLetters
    );
  };

  return { countLongPlaced, hasConflict, countOverlapLocal, placementScore, placementScore2 };
}

/** Number of path tiles that sit in keySet and already hold the word's letter there. */
export function countKeySetHits(grid, path, word, keySet) {
  let hits = 0;
  for (let i = 0; i < path.length; i++) {
    const key = path[i].key;
    if (keySet.has(key) && grid[key] === word[i]) hits++;
  }
  return hits;
}

/** (path, word) => how many of the word's tiles land on a letter belonging to one of the suffix anchors. */
export function makeAnchorToucher(grid, placedSuffixes) {
  const anchorKeySets = (placedSuffixes || []).map((s) =>
    new Set((s.path || []).map((p) => p.key))
  );

  return (path, word) => {
    if (!anchorKeySets.length) return 0;
    let touchCount = 0;
    for (let i = 0; i < path.length; i++) {
      const k = path[i].key;
      if (grid[k] === word[i]) {
        for (const ks of anchorKeySets) {
          if (ks.has(k)) {
            touchCount++;
            break;
          }
        }
      }
    }
    return touchCount;
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Anchor-path templates (used to bootstrap an empty unlimited board)
// ─────────────────────────────────────────────────────────────────────────────

export function pickWeighted(list, rng = Math.random) {
  const sum = list.reduce((s, x) => s + x.w, 0);
  if (sum <= 0) return list[0];
  let t = rng() * sum;
  for (const item of list) {
    t -= item.w;
    if (t <= 0) return item;
  }
  return list[list.length - 1];
}

function getRandomCenterishStart(coords, rng, k = 5) {
  const sorted = [...coords].sort(
    (a, b) => hexDistance(a.q, a.r) - hexDistance(b.q, b.r)
  );
  const top = sorted.slice(0, Math.min(k, sorted.length));
  return top[Math.floor(rng() * top.length)];
}

export function buildVariedAnchorPath(coords, gridRadius, targetLen, avoidKeys = new Set(), rng = Math.random) {
  const coordMap = new Map(coords.map(c => [hexKey(c.q, c.r), c]));
  const visited = new Set([...avoidKeys]);
  const path = [];

  let cur = getRandomCenterishStart(coords, rng);
  if (!cur) return null;

  const DIRS = [
    { dq: +1, dr:  0 }, { dq: +1, dr: -1 }, { dq:  0, dr: -1 },
    { dq: -1, dr:  0 }, { dq: -1, dr: +1 }, { dq:  0, dr: +1 },
  ];
  let prevDir = null;

  for (let i = 0; i < targetLen; i++) {
    const key = hexKey(cur.q, cur.r);
    if (visited.has(key)) return null;
    visited.add(key);
    path.push({ q: cur.q, r: cur.r, key });

    if (path.length === targetLen) break;

    for (let j = DIRS.length - 1; j > 0; j--) {
      const k = Math.floor(rng() * (j + 1));
      [DIRS[j], DIRS[k]] = [DIRS[k], DIRS[j]];
    }

    const hereCenter = hexDistance(cur.q, cur.r);
    const neighbours = [];
    for (const d of DIRS) {
      const nq = cur.q + d.dq, nr = cur.r + d.dr;
      const nKey = hexKey(nq, nr);
      if (!coordMap.has(nKey)) continue;
      if (visited.has(nKey)) continue;

      const centerDist = hexDistance(nq, nr);
      const outward = centerDist > hereCenter;

      const centerBias = (gridRadius - centerDist);
      const sameDir = prevDir && prevDir.dq === d.dq && prevDir.dr === d.dr;
      const straightPenalty = sameDir ? -0.5 : 0.35;
      const outwardPenalty = outward ? -0.7 : 0;
      const jitter = (rng() - 0.5) * 0.8;

      const score = 1.2 * centerBias + straightPenalty + outwardPenalty + jitter;
      neighbours.push({ nq, nr, key: nKey, dir: d, score });
    }

    if (!neighbours.length) return null;

    const minScore = neighbours.reduce((m, c) => Math.min(m, c.score), Infinity);
    const shift = minScore < 0 ? -minScore + 0.0001 : 0.0001;
    for (const c of neighbours) c.w = c.score + shift;

    const chosen = pickWeighted(neighbours, rng);
    cur = { q: chosen.nq, r: chosen.nr };
    prevDir = chosen.dir;
  }

  return path.length === targetLen ? path : null;
}

export function placeWordOnPath(grid, word, path) {
  for (let i = 0; i < path.length; i++) grid[path[i].key] = word[i];
}

/** Returns tryStandardPlacementOrTemplate(word, coords, gridRadius, occupiedKeys, rng) bound to a grid + shuffle. */
export function makeStandardPlacer(grid, shuffle) {
  return function tryStandardPlacementOrTemplate(word, coords, gridRadius, occupiedKeys = new Set(), rng = Math.random) {
    const starts = shuffle(coords).slice(0, Math.min(coords.length, 40));
    for (const { q, r } of starts) {
      const path = findPath(grid, word, q, r, 0, new Set(), gridRadius, STANDARD_PATH_OPTS);
      if (path) return { path, viaTemplate: false };
    }

    const template =
      buildVariedAnchorPath(coords, gridRadius, word.length, occupiedKeys, rng) ||
      buildVariedAnchorPath(coords, gridRadius, word.length, occupiedKeys, rng);

    if (template) return { path: template, viaTemplate: true };
    return null;
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Generation steps identical in both generators
//
// ctx = { grid, placedWords, usedWords, coords, gridRadius, pathTries, shuffle, helpers,
//         candidates, longCandidates, placedSuffixes }   (helpers = makeBoardHelpers(grid, placedWords))
// ─────────────────────────────────────────────────────────────────────────────

/** STEP 3 — long words that end with a seeded suffix and reuse its tiles. Returns the long words still needed. */
export function placeLongWordsViaSuffixAnchors(ctx, neededLong) {
  const { grid, placedWords, usedWords, coords, gridRadius, pathTries, shuffle, placedSuffixes, longCandidates } = ctx;
  const { hasConflict } = ctx.helpers;

  if (neededLong > 0 && placedSuffixes.length > 0) {
    const MIN_OVERLAP_WITH_ANCHOR = 1;
    for (const anchor of placedSuffixes) {
      if (neededLong <= 0) break;
      const keySet = new Set(anchor.path.map((p) => p.key));
      const pool = longCandidates.filter((w) => !usedWords.has(w) && w.endsWith(anchor.chunk));

      for (const word of shuffle(pool)) {
        for (const { q, r } of shuffle(coords).slice(0, pathTries)) {
          const path = findPath(grid, word, q, r, 0, new Set(), gridRadius);
          if (!path) continue;

          if (countKeySetHits(grid, path, word, keySet) < MIN_OVERLAP_WITH_ANCHOR) continue;
          if (hasConflict(path, word)) continue;

          path.forEach(({ key }, i) => (grid[key] = word[i]));
          placedWords.push({ word, path, viaSuffix: anchor.chunk, branched: true, mandatoryLong: true });
          usedWords.add(word);
          neededLong--;
          break;
        }
        if (neededLong <= 0) break;
      }
    }
  }
  return neededLong;
}

/** STEP 4 — long-word pass biased toward the suffix anchors. onPlaced(word) is an optional logging hook. */
export function placeLongWordsAnchorBiased(ctx, neededLong, onPlaced) {
  const { grid, placedWords, usedWords, coords, gridRadius, pathTries, shuffle, placedSuffixes, longCandidates } = ctx;
  const { hasConflict, countOverlapLocal, placementScore } = ctx.helpers;

  if (neededLong > 0) {
    const touchesAnyAnchor = makeAnchorToucher(grid, placedSuffixes);

    for (const word of longCandidates) {
      if (neededLong <= 0) break;
      if (usedWords.has(word)) continue;

      let best = null;
      for (const { q, r } of shuffle(coords).slice(0, pathTries)) {
        const path = findPath(grid, word, q, r, 0, new Set(), gridRadius);
        if (!path) continue;
        const overlaps = countOverlapLocal(path, word);
        const anchorTouches = touchesAnyAnchor(path, word);
        if (overlaps < 1 && anchorTouches === 0) continue;
        if (hasConflict(path, word)) continue;
        const score = placementScore(word, overlaps, path.length, path) + 40 * anchorTouches;
        if (!best || score > best.score) best = { score, path };
      }

      if (best) {
        best.path.forEach(({ key }, i) => (grid[key] = word[i]));
        placedWords.push({ word, path: best.path, mandatoryLong: true });
        usedWords.add(word);
        neededLong--;
        onPlaced?.(word);
      }
    }
  }
  return neededLong;
}

/**
 * Place `word` on the first start tile of `attempts` where it fits: it must sit on hitKeys (tiles that already hold
 * the word's own letters) at least minHits times, share 2+ letters with the board and not conflict. On success the word
 * is written to the grid and { path, overlaps, heuristicScore } is returned for the caller to record; otherwise null.
 * Used for the suffix branch words (both generators) and the suffix stack words (gridLogicPure.js).
 */
export function placeWordTouching(ctx, word, hitKeys, minHits, attempts) {
  const { grid, gridRadius } = ctx;
  const { hasConflict, countOverlapLocal, placementScore } = ctx.helpers;

  for (const { q, r } of attempts) {
    const path = findPath(grid, word, q, r, 0, new Set(), gridRadius);
    if (!path) continue;

    if (countKeySetHits(grid, path, word, hitKeys) < minHits) continue;

    if (countOverlapLocal(path, word) < 2) continue;
    if (hasConflict(path, word)) continue;

    placeWordOnPath(grid, word, path);

    const overlaps = countOverlapLocal(path, word);
    const heuristicScore = placementScore(word, overlaps, path.length, path);
    return { path, overlaps, heuristicScore };
  }
  return null;
}

/**
 * STEP 6 — general fill: place every remaining candidate that overlaps the board enough.
 * getAttempts(word) supplies the start tiles to try (this is where the generators differ).
 */
export function placeGeneralFill(ctx, getAttempts) {
  const { grid, placedWords, usedWords, gridRadius, candidates, placedSuffixes } = ctx;
  const { hasConflict, countOverlapLocal, placementScore2 } = ctx.helpers;
  const touchesAnyAnchor = makeAnchorToucher(grid, placedSuffixes);

  for (const word of candidates) {
    if (usedWords.has(word)) continue;

    const attempts = getAttempts(word);
    let best = null;

    for (const { q, r } of attempts) {
      const path = findPath(grid, word, q, r, 0, new Set(), gridRadius);
      if (!path) continue;

      const overlaps = countOverlapLocal(path, word);
      if (overlaps < MIN_WORD_OVERLAP) continue;
      if (hasConflict(path, word)) continue;

      const anchorTouches = touchesAnyAnchor(path, word);

      if (anchorTouches === 0 && overlaps < (word.length >= 12 ? 1 : MIN_WORD_OVERLAP + 1)) {
        continue;
      }

      const score = placementScore2(word, overlaps, anchorTouches, path.length, path);
      if (!best || score > best.score) best = { score, path };
    }

    if (best) {
      best.path.forEach(({ key }, i) => { grid[key] = word[i]; });
      placedWords.push({ word, path: best.path });
      usedWords.add(word);
    }
  }
}

/** Fill every empty tile with a random letter. */
export function fillEmptyTiles(grid, coords) {
  for (const { q, r } of coords) {
    const key = hexKey(q, r);
    if (!grid[key]) {
      grid[key] = letterFrequencies[Math.floor(Math.random() * letterFrequencies.length)];
    }
  }
}

/** Board scan — append any further dictionary words that already read along the finished grid. */
export function scanBoardForExtraWords({ grid, placedWords, candidates, coords, gridRadius }) {
  const existing = new Set(placedWords.map(p => p.word));
  for (const word of candidates) {
    if (existing.has(word)) continue;
    if (word.length < 4) continue;

    for (const { q, r } of coords) {
      const startKey = hexKey(q, r);
      if (grid[startKey] !== word[0]) continue;
      const path = findPath(grid, word, q, r, 0, new Set(), gridRadius, OVERLAP_PATH_OPTS);
      if (path) {
        placedWords.push({ word, path, autoFound: true });
        existing.add(word);
        break;
      }
    }
  }
}
