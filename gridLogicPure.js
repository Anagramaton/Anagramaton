// gridLogicPure.js
// Pure Node.js + browser compatible board generator — NO DOM, no gameState mutations.
// Used by scripts/generateBoards.mjs to pre-generate boards offline.

import { GRID_RADIUS as DEFAULT_RADIUS } from './constants.js';
import { wordList } from './gameLogic.js';
import suffixList from './suffixList.js';
import phraseHints from './phraseHints.js';
import { hexKey, getAllCoords } from './gridCoords.js';
import { findPhrasePath, placePhrase, sanitizePhrase, phrasesSameLength } from './seedPhrases.js';
import { placeOverlappingSuffixes } from './suffixSeeder.js';
import { computeAnagrams } from './anagrams.js';
import { mkSeededRng } from './utils.js';
import {
  buildCandidates,
  createDailyRng,
  fillEmptyTiles,
  makeBoardHelpers,
  makeStandardPlacer,
  placeGeneralFill,
  placeLongWordsAnchorBiased,
  placeLongWordsViaSuffixAnchors,
  placeWordOnPath,
  placeWordTouching,
  scanBoardForExtraWords,
  seededShuffle,
  withMathRandom,
} from './boardGenCommon.js';

// ─────────────────────────────────────────────────────────────────────────────
// Daily phrase placement
// ─────────��───────────────────────────────────────────────────────────────────
function placeDailyPhrasePair(grid, gridRadius, rng, state, maxTries = 100) {
  const coords = getAllCoords(gridRadius);
  const maxTiles = coords.length;
  const pick = (n) => Math.floor(rng() * n);

  const fixedIndex = (state.phraseIndex !== null && state.phraseIndex !== undefined)
    ? state.phraseIndex
    : null;

  for (let i = 0; i < maxTries; i++) {
    const idx = fixedIndex !== null ? fixedIndex : pick(phraseHints.length);
    const selected = phraseHints[idx];
    const [rawA, rawB] = selected.phrases;
    const { hints } = selected;

    const A = sanitizePhrase(rawA);
    const B = sanitizePhrase(rawB);

    if (!phrasesSameLength(A, B)) continue;
    if (A.length > maxTiles) continue;

    const pathA = findPhrasePath(grid, A, gridRadius);
    if (!pathA) continue;
    placePhrase(grid, pathA, A);

    const pathB = findPhrasePath(grid, B, gridRadius);
    if (!pathB) {
      for (let k = 0; k < pathA.length; k++) {
        const key = pathA[k].key;
        if (grid[key] === A[k]) delete grid[key];
      }
      continue;
    }
    placePhrase(grid, pathB, B);

    state.seedPhrase = `${rawA} / ${rawB}`;
    state.seedPaths  = { phraseA: pathA, phraseB: pathB };
    state.seedHints  = hints;

    return true;
  }
  return false;
}

// ─────────────────────────────────────────────────────────────────────────���───
// PUBLIC ENTRY POINT
// ─────────────────────────────────────────────────────────────────────────────
export function generateBoardPure(gridRadius = DEFAULT_RADIUS, mode = 'unlimited', phraseIndex = null) {
  const state = {
    mode,
    phraseIndex,
    seedPhrase: null,
    seedPaths:  null,
    seedHints:  null,
    dailyId:    null,
    dailyRng:   null,
  };

  if (mode === 'daily') {
    const { dailyId, rng } = createDailyRng();
    state.dailyId = dailyId;
    state.dailyRng = rng;
    return withMathRandom(rng, () => _generateBoard(gridRadius, state));
  }

  // Unlimited
  return _generateBoard(gridRadius, state);
}

// ─────────────────────────────────────────────────────────────────────────────
// INTERNAL: pure board generation — no DOM, no gameState, no requestAnimationFrame
// ─────────────────────────────────────────────────────────────────────────────
function _generateBoard(gridRadius = DEFAULT_RADIUS, state) {
  const isDaily     = state.mode === 'daily';
  const placedWords = [];
  let   placedSuffixes = [];

  const grid   = {};
  const coords = getAllCoords(gridRadius);
  const maxTiles = coords.length;

  const MAX_ATTEMPTS     = 150;
  const PATH_TRIES       = Math.max(200, MAX_ATTEMPTS || 300);
  const shuffle          = (arr) => seededShuffle(arr, state);
  // Shuffled start tiles for `word`: empty tiles, or tiles that already hold its first letter
  const startTilesFor    = (word) => shuffle(
    coords.filter(({ q, r }) => {
      const key = hexKey(q, r);
      return !grid[key] || grid[key] === word[0];
    })
  );

  // ─────────────────────────────────────────────────────────────────────────
  // STEP 1 — Seed phrase pair (daily only)
  // ─────────────────────────────────────────────────────────────────────────
  if (isDaily) {
    const placed = placeDailyPhrasePair(grid, gridRadius, state.dailyRng, state, 100);
    if (!placed) {
      state.seedPhrase = null;
      state.seedPaths  = null;
      state.seedHints  = null;
    }
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Candidate prep
  // ─────────────────────────────────────────────────────────────────────────
  const { candidates, longCandidates } = buildCandidates(wordList, gridRadius, shuffle);
  const usedWords = new Set();

  const helpers = makeBoardHelpers(grid, placedWords);
  const { countLongPlaced } = helpers;

  // ─────────────────────────────────────────────────────────────────────────
  // STEP 2 — Overlapping suffix seeds (daily only)
  // ─────────────────────────────────────────────────────────────────────────
  if (isDaily) {
    placedSuffixes = placeOverlappingSuffixes(grid, suffixList, gridRadius);
  }

  const postLetters = Object.keys(grid).length;

  const tryStandardPlacementOrTemplate = makeStandardPlacer(grid, shuffle);

  // ─────────────────────────────────────────────────────────────────────────
  // Step 2b — Bootstrap anchor (unlimited only, when grid is empty)
  // ─────────────────────────────────────────────────────────────────────────
  if (postLetters === 0 && !isDaily) {
    const rng      = mkSeededRng(Date.now());
    const occupied = new Set();
    const chosen   = [];

    for (const w of longCandidates) {
      if (usedWords.has(w)) continue;
      chosen.push(w);
      if (chosen.length >= 400) break;
    }

    for (const word of chosen) {
      const result = tryStandardPlacementOrTemplate(word, coords, gridRadius, occupied, rng);
      if (!result) continue;

      const { path, viaTemplate } = result;
      placeWordOnPath(grid, word, path);
      if (viaTemplate) for (const step of path) occupied.add(step.key);

      placedWords.push({ word, path, bootstrapAnchor: true, viaTemplate, mandatoryLong: true });
      usedWords.add(word);
      break; // only 1 anchor
    }

  // ── Bootstrap log — unlimited only ──
    const bootstrapWords = placedWords
      .filter(p => p.bootstrapAnchor)
      .map(p => p.word);
    console.log('📌 BOOTSTRAP words:', bootstrapWords.length ? bootstrapWords : '(none)');
  }

  // ─────────────────────────────────────────────────────────────────────────
  // STEP 3 — Long words via suffix anchors
  // ─────────────────────────────────────────────────────────────────────────
  const step3StartCount = placedWords.length;
  const board = {
    grid, placedWords, usedWords, coords, gridRadius, candidates, longCandidates, placedSuffixes,
    helpers, pathTries: PATH_TRIES, shuffle,
  };
  const neededLong = placeLongWordsViaSuffixAnchors(board, Math.max(0, 2 - countLongPlaced()));

      if (!isDaily) {
    const step3Words = placedWords
      .slice(step3StartCount)
      .map(p => p.word);
    console.log('🔗 STEP 3 — long words via suffix anchors:', step3Words);
  }
  // ─────────────────────────────────────────────────────────────────────────
  // STEP 4 — Long word pass (anchor-biased)
  // ─────────────────────────────────────────────────────────────────────────
  placeLongWordsAnchorBiased(board, neededLong);

  // ─────────────────────────────────────────────────────────────────────────
  // STEP 5 — Regular suffix-centered branching + suffix stacking
  // ─────────────────────────────────────────────────────────────────────────
  const BRANCHES_PER_SUFFIX     = 2;
  const STACK_PER_SUFFIX        = 2;
  const MIN_OVERLAP_WITH_ANCHOR = 1;

  const step5StartCount = placedWords.length;

  for (const anchor of placedSuffixes) {
    let placedCount = 0;
    let stackCount  = 0;
    const keySet    = new Set(anchor.path.map((p) => p.key));

    // ── Suffix branch words (end with anchor.chunk) ──
    const pool = candidates
      .filter((w) => !usedWords.has(w) && w.endsWith(anchor.chunk))
      .slice(0, 120);

    for (const word of pool.sort((a, b) => b.length - a.length)) {
      if (placedCount >= BRANCHES_PER_SUFFIX) break;

      const placed = placeWordTouching(board, word, keySet, MIN_OVERLAP_WITH_ANCHOR, startTilesFor(word));
      if (!placed) continue;

      placedWords.push({ word, path: placed.path, viaSuffix: anchor.chunk, branched: true, heuristicScore: placed.heuristicScore });
      usedWords.add(word);
      placedCount++;
    }

    // ── Suffix stack words ──
    const stackZoneKeys = new Set([...keySet]);
    for (const pw of placedWords) {
      if (pw.viaSuffix === anchor.chunk) {
        for (const step of pw.path) stackZoneKeys.add(step.key);
      }
    }

    const stackPool = candidates
      .filter((w) => !usedWords.has(w) && !w.endsWith(anchor.chunk))
      .slice(0, 120);

    for (const word of stackPool.sort((a, b) => b.length - a.length)) {
      if (stackCount >= STACK_PER_SUFFIX) break;

      const placed = placeWordTouching(board, word, stackZoneKeys, 1, startTilesFor(word));
      if (!placed) continue;

      placedWords.push({ word, path: placed.path, viaStack: anchor.chunk, stacked: true, heuristicScore: placed.heuristicScore });
      usedWords.add(word);
      stackCount++;

      for (const step of placed.path) stackZoneKeys.add(step.key);
    }
  }

    // ── Step 5 log — unlimited only ──
  if (!isDaily) {
    const step5Placed      = placedWords.slice(step5StartCount);
    const step5BranchWords = step5Placed.filter(p => p.branched).map(p => p.word);
    const step5StackWords  = step5Placed.filter(p => p.stacked).map(p => p.word);
    console.log('🌿 STEP 5 — suffix branch words:', step5BranchWords.length ? step5BranchWords : '(none)');
    console.log('🪵 STEP 5 — suffix stack words: ', step5StackWords.length  ? step5StackWords  : '(none)');
  }

  // ─────────────────────────────────────────────────────────────────────────
  // STEP 6 — General fill + leftover tiles
  // ─────────────────────────────────────────────────────────────────────────
  const step6StartCount = placedWords.length;

  placeGeneralFill(board, startTilesFor);
  fillEmptyTiles(grid, coords);

    // ── Step 6 log — unlimited only ──
  if (!isDaily) {
    const step6Words = placedWords
      .slice(step6StartCount)
      .map(p => p.word);
    console.log('🔵 STEP 6 — general fill words:', step6Words.length ? step6Words : '(none)');
  }
  // ─────────────────────────────────────────────────────────────────────────
  // Board scan — find any additional valid words already on the grid
  // ─────────────────────────────────────────────────────────────────────────
  scanBoardForExtraWords({ grid, placedWords, candidates, coords, gridRadius });

  // ─────────────────────────────────────────────────────────────────────────
  // Anagrams
  // ─────────────────────────────────────────────────────────────────────────
  const anagramList = computeAnagrams(placedWords);

  // ─────────────────────────────────────────────────────────────────────────
  // Return everything
  // ─────────────────────────────────────────────────────────────────────────
  return {
    grid,
    placedWords,
    anagramList,
    seedPhrase: state.seedPhrase,
    seedPaths:  state.seedPaths,
    seedHints:  state.seedHints,
    dailyId:    state.dailyId,
  };
}