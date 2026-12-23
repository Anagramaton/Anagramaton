import { GRID_RADIUS as DEFAULT_RADIUS } from './constants.js';
import { wordList } from './gameLogic.js';
import suffixList from './suffixList.js';
import phraseHints from './phraseHints.js';
import { gameState } from './gameState.js';
import { ADJ_DIRS, hexKey, getAllCoords, hexDistance } from './gridCoords.js';
import { findPath } from './pathfinding.js';
import { findPhrasePath, placePhrase, sanitizePhrase, phrasesSameLength } from './seedPhrases.js';
import { placeOverlappingSuffixes } from './suffixSeeder.js';
import { computeAnagrams } from './anagrams.js';
import { buildBoardEntries, buildPool, runSolverInBackground } from './scoringAndSolver.js';
import { mkSeededRng } from './utils.js';
import {
  OVERLAP_PATH_OPTS,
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
  seededShuffle as sharedSeededShuffle,
  withMathRandom,
} from './boardGenCommon.js';


export const placedWords = [];

const MAX_ATTEMPTS = 150;

function placeDailyPhrasePair(grid, gridRadius, rng, maxTries = 100) {
  const coords   = getAllCoords(gridRadius);
  const maxTiles = coords.length;
  const pick     = (n) => Math.floor(rng() * n);

  // How many (pathA, pathB) combinations to evaluate per phrase pair candidate
  const COMBO_TRIES = 5;

  // Score a candidate (pathA, pathB) pair.
  // Higher is better. Three components:
  //   1. Shared tiles       — fewer total tiles consumed, more reuse potential
  //   2. Average centrality — keeps rim free for Steps 3-6
  //   3. Spatial spread     — paths that fan out give suffix seeds more attach points
  function scorePair(pathA, pathB) {
    const keysA = new Set(pathA.map(p => p.key));
    const shared = pathB.filter(p => keysA.has(p.key)).length;

    const allTiles      = [...pathA, ...pathB];
    const avgCentrality = allTiles.reduce(
      (sum, p) => sum + (gridRadius - hexDistance(p.q, p.r)), 0
    ) / allTiles.length;

    const allQ    = allTiles.map(p => p.q);
    const allR    = allTiles.map(p => p.r);
    const spreadQ = Math.max(...allQ) - Math.min(...allQ);
    const spreadR = Math.max(...allR) - Math.min(...allR);
    const spread  = spreadQ + spreadR;

    return shared * 10 + avgCentrality * 2 + spread * 1.5;
  }

  for (let attempt = 0; attempt < maxTries; attempt++) {
    const selected     = phraseHints[pick(phraseHints.length)];
    const [rawA, rawB] = selected.phrases;
    const { hints }    = selected;

    const A = sanitizePhrase(rawA);
    const B = sanitizePhrase(rawB);

    if (!phrasesSameLength(A, B)) continue;
    if (A.length > maxTiles)      continue;

    let bestScore = -Infinity;
    let bestPathA = null;
    let bestPathB = null;

    for (let combo = 0; combo < COMBO_TRIES; combo++) {
      // Fresh scratch for every combo — prevents ghost letters between attempts
      const scratch = {};

      const pathA = findPhrasePath(scratch, A, gridRadius);
      if (!pathA) continue;

      // Write A to scratch so B can overlap with its letters
      for (let k = 0; k < pathA.length; k++) scratch[pathA[k].key] = A[k];

      // Build preferKeys: A's tile positions + their direct neighbours
      // Steers B's DFS toward the phrase cluster without imposing fixed geometry —
      // the shuffle inside findPhrasePath still runs first so randomness is preserved
      const preferKeys = new Set();
      for (const { q, r, key } of pathA) {
        preferKeys.add(key);
        for (const [dq, dr] of ADJ_DIRS) {
          preferKeys.add(hexKey(q + dq, r + dr));
        }
      }

      const pathB = findPhrasePath(scratch, B, gridRadius, preferKeys);
      if (!pathB) continue;

      const score = scorePair(pathA, pathB);
      if (score > bestScore) {
        bestScore = score;
        bestPathA = pathA;
        bestPathB = pathB;
      }
    }

    // Accept the best pair found for this phrase entry even if overlap was low —
    // never hard-fail on overlap count alone.
    // Only skip if no valid (pathA, pathB) pair was found at all.
    if (!bestPathA || !bestPathB) continue;

    // Commit winning pair to the real grid
    placePhrase(grid, bestPathA, A);
    placePhrase(grid, bestPathB, B);

    gameState.seedPhrase         = `${rawA} / ${rawB}`;
    gameState.seedPaths          = { phraseA: bestPathA, phraseB: bestPathB };
    gameState.seedHints          = hints;
    gameState.phraseCleanLetters = { phrase1: A, phrase2: B };

    // Build phrase tile footprint for Step 2 (suffix seeder)
    const phraseOccupied = new Set([
      ...bestPathA.map(p => p.key),
      ...bestPathB.map(p => p.key),
    ]);
    const phraseAdjacent = new Set();
    for (const { q, r } of [...bestPathA, ...bestPathB]) {
      for (const [dq, dr] of ADJ_DIRS) {
        const nk = hexKey(q + dq, r + dr);
        if (!phraseOccupied.has(nk)) phraseAdjacent.add(nk);
      }
    }
    gameState.phraseOccupiedKeys = phraseOccupied;
    gameState.phraseAdjacentKeys = phraseAdjacent;

    return true;
  }

  return false;
}

// Daily-only gameState (seed phrase, what's been found, phrase footprint) back to "nothing seeded".
function clearSeedPhraseState() {
  gameState.seedPhrase         = undefined;
  gameState.seedPaths          = undefined;
  gameState.seedHints          = undefined;
  gameState.phraseCleanLetters = { phrase1: '', phrase2: '' };
  gameState.phrasesFound       = { phrase1: false, phrase2: false };
  gameState.phraseOccupiedKeys = null;
  gameState.phraseAdjacentKeys = null;
}

// Shuffle that follows the daily RNG in daily mode (shared implementation: boardGenCommon.js)
const seededShuffle = (arr) => sharedSeededShuffle(arr, gameState);

// ======================================================================
// PUBLIC ENTRY POINT — thin wrapper that installs the seeded RNG for
// daily mode so that EVERY call inside (findPath, shuffledArray, etc.)
// is deterministic. Math.random is always restored.
// ======================================================================
export function generateSeededBoard(gridRadius = DEFAULT_RADIUS, state = gameState) {
  if (gameState.mode === 'daily') {
    const { dailyId, rng } = createDailyRng();
    gameState.dailyId = dailyId;
    gameState.dailyRng = rng;
    return withMathRandom(rng, () => _generateBoard(gridRadius, state));
  }

  // Unlimited — clear daily state and generate normally
  clearSeedPhraseState();
  gameState.dailyRng           = undefined;

  return _generateBoard(gridRadius, state);
}
// ======================================================================
// INTERNAL: all existing generation logic, unchanged
// ======================================================================
function _generateBoard(gridRadius = DEFAULT_RADIUS, state = gameState) {
  const DEBUG = true;

  const isDaily = gameState.mode === 'daily';
  let placedSuffixes = [];

  const grid = {};
  placedWords.length = 0;

  const coords = getAllCoords(gridRadius);
  const maxTiles = coords.length;
  const PATH_TRIES = Math.max(61, (typeof MAX_ATTEMPTS === 'number' ? MAX_ATTEMPTS : 61));

  // ─────────────────────────────────────────────────────────────────────────────
  // STEP 1) Seed phrase pair — DAILY ONLY
  // ─────────────────────────────────────────────────────────────────────────────
  {
    const DEBUG = true;

    if (gameState.mode === "daily") {
      // dailyId and dailyRng are already set by generateSeededBoard wrapper
      const dailyId = gameState.dailyId;
      const rng = gameState.dailyRng;

      const placed = placeDailyPhrasePair(grid, gridRadius, rng, 100);

      if (!placed) {
        clearSeedPhraseState();
        DEBUG && console.info(`🌟 Daily (${dailyId}): no seed phrase placed`);
      } else {
        DEBUG && console.info(`🌟 Daily (${dailyId}) seed phrase: ${gameState.seedPhrase}`);
        DEBUG && console.info(`✅ Loaded hints:`, gameState.seedHints);
        DEBUG && console.info(`📐 Phrase footprint: ${gameState.phraseOccupiedKeys?.size} occupied, ${gameState.phraseAdjacentKeys?.size} adjacent`);
      }
    } else {
      clearSeedPhraseState();
      DEBUG && console.info(`(Unlimited) Step 1: phrase pair seeding skipped`);
    }
  }

  // ---------------------------------------------------------------------------
  // Candidate prep
  // ---------------------------------------------------------------------------
  const { candidates, longCandidates } = buildCandidates(wordList, gridRadius, seededShuffle);
  const usedWords = new Set();

  const helpers = makeBoardHelpers(grid, placedWords);
  const { countLongPlaced, hasConflict } = helpers;

  // ---------------------------------------------------------------------------
  // STEP 2) Overlapping suffix seeds
  // ---------------------------------------------------------------------------
  placedSuffixes = [];

    if (gameState.mode === 'daily') {
    placedSuffixes = placeOverlappingSuffixes(
      grid,
      suffixList,
      gridRadius,
      gameState.phraseAdjacentKeys ?? new Set()   // steer suffix seeds toward phrase boundary
    );

    if (DEBUG) {
      console.group("🧷 Overlapping suffixes (placed)");
      for (const p of placedSuffixes) {
        const overlapCount = p.path.reduce(
          (n, step, i) => n + (grid[step.key] === p.chunk[i] ? 1 : 0),
          0
        );
        console.log({
          chunk: p.chunk,
          pathLen: p.path.length,
          overlapCount,
          pathKeys: p.path.map((s) => s.key),
        });
      }
      console.groupEnd();
    }
  }

  const postLetters = Object.keys(grid).length;
  DEBUG && console.info(`[diag] post-Step2 letters=${postLetters}, suffixesPlaced=${placedSuffixes.length}`);

  const tryStandardPlacementOrTemplate = makeStandardPlacer(grid, seededShuffle);

    // Step 2b — Bootstrap anchor (unlimited only, when grid is empty)
  if (postLetters === 0 && gameState.mode !== 'daily') {
    const rng = mkSeededRng(Date.now());
    const occupied = new Set();

    // ── Suffix rotation deck ─────────────────────────────────────────────────
    // Build the eligible suffix list (must have 2+ matching bootstrap words)
    const eligibleSuffixes = suffixList
      .map(suffix => {
        const upper = suffix.toUpperCase();
        const pool = longCandidates.filter(w => !usedWords.has(w) && w.endsWith(upper));
        return { suffix: upper, pool };
      })
      .filter(s => s.pool.length >= 3);

    // If the deck is empty or exhausted, reshuffle all eligible suffixes into it
    if (!gameState.suffixDeck || gameState.suffixDeck.length === 0) {
      gameState.suffixDeck = seededShuffle(eligibleSuffixes.map(s => s.suffix));
      DEBUG && console.info(`🔀 Suffix deck reshuffled — ${gameState.suffixDeck.length} suffixes in rotation`);
    }

    // Draw the next suffix from the top of the deck
    const selectedSuffix = gameState.suffixDeck.pop();
    const selectedEntry = eligibleSuffixes.find(s => s.suffix === selectedSuffix);
    let suffixPool = selectedEntry ? seededShuffle(selectedEntry.pool) : [];

    DEBUG && console.info(`🎯 Bootstrap suffix: "${selectedSuffix}" — pool: ${suffixPool.length} words — ${gameState.suffixDeck.length} remaining in deck`);

    // ── Fallback — no suffix with 2+ matches ────────────────────────────────
    if (!selectedSuffix || suffixPool.length < 2) {
      DEBUG && console.info(`⚠️ No suffix with 2+ matches — placing single anchor from full pool`);
      const fallbackPool = seededShuffle(longCandidates).filter(w => !usedWords.has(w));
      for (const word of fallbackPool) {
        const result = tryStandardPlacementOrTemplate(word, coords, gridRadius, occupied, rng);
        if (!result) continue;
        const { path, viaTemplate } = result;
        placeWordOnPath(grid, word, path);
        if (viaTemplate) for (const step of path) occupied.add(step.key);
        placedWords.push({ word, path, bootstrapAnchor: true, viaTemplate, mandatoryLong: true });
        usedWords.add(word);
        break;
      }
      DEBUG && console.info(`✅ Bootstrap anchors placed: ${[...placedWords.filter(p => p.bootstrapAnchor).map(p => p.word)].join(', ')}`);
      return;
    }

    // ── Place first anchor word ──────────────────────────────────────────────
    let firstPath = null;
    let firstWord = null;
    let suffixTileKeys = null;

    for (const word of suffixPool) {
      const result = tryStandardPlacementOrTemplate(word, coords, gridRadius, occupied, rng);
      if (!result) continue;

      firstWord = word;
      firstPath = result.path;

      const suffixStart = word.length - selectedSuffix.length;
      suffixTileKeys = new Set(firstPath.slice(suffixStart).map(t => t.key));

      placeWordOnPath(grid, word, firstPath);
      if (result.viaTemplate) for (const step of firstPath) occupied.add(step.key);

      placedWords.push({
        word,
        path: firstPath,
        bootstrapAnchor: true,
        viaTemplate: result.viaTemplate,
        mandatoryLong: true,
      });
      usedWords.add(word);
      DEBUG && console.info(`🔵 Bootstrap anchor 1: "${word}" — suffix "${selectedSuffix}"`);
      break;
    }

    if (!firstWord || !suffixTileKeys) {
      DEBUG && console.info(`⚠️ Could not place first bootstrap anchor`);
      return;
    }

    // ── Place second anchor word — must reuse the suffix tiles ───────────────
    const remainingPool = suffixPool.filter(w => w !== firstWord && !usedWords.has(w));
    let secondPlaced = false;

    // ATTEMPT 1 — suffix portion lands on the exact same tiles
    for (const word of remainingPool) {
      for (const { q, r } of seededShuffle(coords).slice(0, PATH_TRIES)) {
        const path = findPath(grid, word, q, r, 0, new Set(), gridRadius, OVERLAP_PATH_OPTS);
        if (!path) continue;
        if (hasConflict(path, word)) continue;

        const suffixStart = word.length - selectedSuffix.length;
        const thisSuffixKeys = new Set(path.slice(suffixStart).map(t => t.key));
        const sharedSuffixTiles = [...thisSuffixKeys].filter(k => suffixTileKeys.has(k));
        if (sharedSuffixTiles.length < selectedSuffix.length) continue;

        placeWordOnPath(grid, word, path);
        for (const step of path) occupied.add(step.key);
        placedWords.push({ word, path, bootstrapAnchor: true, viaTemplate: false, mandatoryLong: true });
        usedWords.add(word);
        secondPlaced = true;
        DEBUG && console.info(`🔵 Bootstrap anchor 2: "${word}" — shares suffix tiles with "${firstWord}"`);
        break;
      }
      if (secondPlaced) break;
    }

    // ATTEMPT 2 — fallback: any bootstrap word containing the suffix string
    // anywhere in the word, landing on the same suffix tiles
    if (!secondPlaced) {
      DEBUG && console.info(`⚠️ Attempt 1 failed — trying words containing "${selectedSuffix}" anywhere`);

      const containsPool = seededShuffle(longCandidates).filter(w =>
        !usedWords.has(w) &&
        w.includes(selectedSuffix) &&
        !suffixPool.includes(w)
      );

      for (const word of containsPool) {
        const matchPositions = [];
        let searchFrom = 0;
        while (true) {
          const pos = word.indexOf(selectedSuffix, searchFrom);
          if (pos === -1) break;
          matchPositions.push(pos);
          searchFrom = pos + 1;
        }

        let placed = false;
        for (const { q, r } of seededShuffle(coords).slice(0, PATH_TRIES)) {
          const path = findPath(grid, word, q, r, 0, new Set(), gridRadius, OVERLAP_PATH_OPTS);
          if (!path) continue;
          if (hasConflict(path, word)) continue;

          let suffixOverlapFound = false;
          for (const pos of matchPositions) {
            const thisSuffixKeys = new Set(
              path.slice(pos, pos + selectedSuffix.length).map(t => t.key)
            );
            const shared = [...thisSuffixKeys].filter(k => suffixTileKeys.has(k));
            if (shared.length === selectedSuffix.length) {
              suffixOverlapFound = true;
              break;
            }
          }
          if (!suffixOverlapFound) continue;

          placeWordOnPath(grid, word, path);
          for (const step of path) occupied.add(step.key);
          placedWords.push({ word, path, bootstrapAnchor: true, viaTemplate: false, mandatoryLong: true });
          usedWords.add(word);
          secondPlaced = true;
          DEBUG && console.info(`🔵 Bootstrap anchor 2 (fallback): "${word}" — contains "${selectedSuffix}" landing on shared tiles`);
          placed = true;
          break;
        }
        if (placed) break;
      }
    }

    if (!secondPlaced) {
      DEBUG && console.info(`⚠️ Could not place second anchor — board continues with 1 anchor`);
    }

    DEBUG && console.info(`✅ Bootstrap anchors placed: ${[...placedWords.filter(p => p.bootstrapAnchor).map(p => p.word)].join(', ')}`);
  }
  // ---------------------------------------------------------------------------
  // STEP 3) Long words via suffix anchors
  // ---------------------------------------------------------------------------
  const board = {
    grid, placedWords, usedWords, coords, gridRadius, candidates, longCandidates, placedSuffixes,
    helpers, pathTries: PATH_TRIES, shuffle: seededShuffle,
  };
  const neededLong = placeLongWordsViaSuffixAnchors(board, Math.max(0, 2 - countLongPlaced()));

  // ---------------------------------------------------------------------------
  // STEP 4) Long word pass (anchor-biased)
  // ---------------------------------------------------------------------------
  placeLongWordsAnchorBiased(board, neededLong, (word) => {
    console.log(`📏 Step 4 | placed long word "${word}" (${word.length} letters)`);
  });

  // ---------------------------------------------------------------------------
  // STEP 5) Regular suffix-centered branching
  // ---------------------------------------------------------------------------
  const BRANCHES_PER_SUFFIX = 4;
  const MIN_OVERLAP_WITH_ANCHOR = 1;
  const branchSummary = new Map();
  const bump = (suf, field) => {
    const cur = branchSummary.get(suf) || { placed: 0, failed: 0 };
    cur[field]++; branchSummary.set(suf, cur);
  };

  for (const anchor of placedSuffixes) {
    let placedCount = 0;
    const keySet = new Set(anchor.path.map((p) => p.key));

    const pool = candidates
      .filter((w) => !usedWords.has(w) && w.endsWith(anchor.chunk))
      .slice(0, 120);

    for (const word of pool.sort((a, b) => b.length - a.length)) {
      if (placedCount >= BRANCHES_PER_SUFFIX) break;
      const placed = placeWordTouching(board, word, keySet, MIN_OVERLAP_WITH_ANCHOR, seededShuffle(coords).slice(0, PATH_TRIES));
      if (!placed) continue;
      const { path, overlaps, heuristicScore } = placed;

      placedWords.push({ word, path, viaSuffix: anchor.chunk, branched: true, heuristicScore });
      usedWords.add(word);
      placedCount++;
      bump(anchor.chunk, 'placed');
      console.log(`🧷 Step 5 | suffix "${anchor.chunk}" → placed "${word}" (${word.length} letters, ${overlaps} overlaps, score ${Math.round(heuristicScore)})`);
    }

    if (placedCount === 0) bump(anchor.chunk, 'failed');
  }
console.group('📊 Step 5 — all placed words');
  console.table(
    placedWords
      .filter(p => p.branched && !p.mandatoryLong)
      .map(p => ({
        word:        p.word,
        suffix:      p.viaSuffix,
        length:      p.word.length,
        overlaps:    p.heuristicScore ? '(see score)' : '?',
        score:       Math.round(p.heuristicScore ?? 0),
      }))
  );
  console.groupEnd();

  // ---------------------------------------------------------------------------
  // STEP 6) General fill + leftover tiles
  // ---------------------------------------------------------------------------
  placeGeneralFill(board, () => seededShuffle(coords).slice(0, PATH_TRIES));
  fillEmptyTiles(grid, coords);

  // ---------------------------------------------------------------------------
  // HARD REQUIREMENT CHECK
  // ---------------------------------------------------------------------------
  const longCount = countLongPlaced();
  if (longCount < 2) {
    // (no-op currently — logged for diagnosis)
  }

  // ---------------------------------------------------------------------------
  // Scan board for any additional legal words
  // ---------------------------------------------------------------------------
  scanBoardForExtraWords({ grid, placedWords, candidates, coords, gridRadius });

  console.log('🧩 Placed words:', placedWords.map(p => p.word));

  // ---------------------------------------------------------------------------
  // Anagrams
  // ---------------------------------------------------------------------------
  state.anagramList = computeAnagrams(placedWords);
  console.log(`🔀 anagram count: ${state.anagramList.length}`, state.anagramList);

  // ---------------------------------------------------------------------------
  // Scoring & Solver
  // ---------------------------------------------------------------------------
  const boardEntries = buildBoardEntries(placedWords);
  const { POOL } = buildPool(boardEntries);

  runSolverInBackground(boardEntries, POOL, { verbose: true });

  const allCoordsForPreReuse = getAllCoords(gridRadius);
  const shuffledForPreReuse = seededShuffle(allCoordsForPreReuse);
  gameState.preReuseKeys = new Set(
    shuffledForPreReuse.slice(0, 3).map(c => hexKey(c.q, c.r))
  );
  
  return grid;
}