import { generateSeededBoard, placedWords } from './gridLogic.js';
import { playSound } from './audioEngine.js';
import { renderGrid } from './gridRenderer.js';
import { gameState } from './gameState.js';
import { GRID_RADIUS } from './constants.js';
import { areAxialNeighbors, estDateStr, saveJSON } from './utils.js';
import { sanitizePhrase } from './seedPhrases.js';
import { isValidWord } from './gameLogic.js';
import { recomputeAllWordScores } from './scoreLogic.js';
import { buildBoardEntries, buildPool, runSolverInBackground } from './scoringAndSolver.js';

const PLAYED_BOARDS_KEY = 'anagramaton_played_unlimited';
const POOL_MAX_PLAYED   = 50;

function getPlayedBoards() {
  try {
    const raw = localStorage.getItem(PLAYED_BOARDS_KEY);
    return new Set(raw ? JSON.parse(raw) : []);
  } catch { return new Set(); }
}

function markBoardPlayed(id) {
  saveJSON(PLAYED_BOARDS_KEY, [...getPlayedBoards(), id].slice(-POOL_MAX_PLAYED));
}

async function fetchUnlimitedBoard() {
  try {
    const res = await fetch('/boards/unlimited/manifest.json', { cache: 'no-cache' });
    if (!res.ok) return null;
    const manifest = await res.json();
    const allBoards = manifest.boards ?? [];
    if (allBoards.length === 0) return null;
    const played   = getPlayedBoards();
    const unplayed = allBoards.filter(b => !played.has(b.id));
    const pool     = unplayed.length > 0 ? unplayed : allBoards;
    const entry    = pool[Math.floor(Math.random() * pool.length)];
    const boardRes = await fetch(`/boards/unlimited/${entry.file}`, { cache: 'force-cache' });
    if (!boardRes.ok) return null;
    const board = await boardRes.json();
    markBoardPlayed(entry.id);
    return board;
  } catch { return null; }
}

export const DOM = {
  svg: document.getElementById('hex-grid'),
  wordList: document.getElementById('word-list'),
};
export let tileElements = [];
export let grid;

// O(1) tile lookup map — rebuilt each time initializeGrid runs
let tileElementMap = new Map();

// swipe / drag state
let isDragging = false;
let lastHoverTile = null;

// Throttle pointermove hit-testing — only re-check when finger moves 6px+
let _lastMoveX = 0;
let _lastMoveY = 0;
const MOVE_THRESHOLD = 6;

// ============================================================================
// O(1) lookup instead of O(n) find
// ============================================================================

function getTileFromEventTarget(target) {
  if (!target) return null;
  const g = target.closest?.('.tile');
  if (!g) return null;
  return tileElementMap.get(g) || null;
}

function getTileAtPoint(x, y) {
  const el = document.elementFromPoint(x, y);
  return getTileFromEventTarget(el);
}

// ============================================================================
// UI Helpers
// ============================================================================

function updateWordPreview() {
  const selectedTiles = gameState.selectedTiles || [];
  const word = selectedTiles.map(t => t.letter).join('');
  const upper = word.toUpperCase();
  const wordPreviewElement = document.getElementById('current-word');

  if (wordPreviewElement) wordPreviewElement.textContent = upper;

  if (!word) {
    if (wordPreviewElement) wordPreviewElement.classList.remove('valid-word');
    window.dispatchEvent(new Event('selection:changed'));
    return;
  }

  const isValid = upper.length >= 4 && isValidWord(upper);
  if (wordPreviewElement) wordPreviewElement.classList.toggle('valid-word', isValid);
  window.dispatchEvent(new Event('selection:changed'));
}

// Clear word builder state
export function clearCurrentSelection() {
  const selectedTiles = gameState.selectedTiles || [];
  selectedTiles.forEach(tile => {
    if (tile?.element) tile.setSelected(false);
  });

  gameState.selectedTiles = [];
  updateWordPreview();
}

// ============================================================================
// Event Handlers
// ============================================================================

function handleSwipeTileStep(tile) {
  if (!isDragging) return;
  if (!tile || !tile.element) return;

  const selectedTiles = gameState.selectedTiles || [];
  const idx = selectedTiles.indexOf(tile);
  const isAlreadySelected = idx !== -1;

  if (isAlreadySelected) {
    for (let i = selectedTiles.length - 1; i > idx; i--) {
      const t = selectedTiles[i];
      t.setSelected(false);
      selectedTiles.pop();
    }

    const index = Math.min(selectedTiles.length, 25);
    if (index > 0) {
      playSound(`sfxSwipe${index}`);
    }

    updateWordPreview();
    return;
  }

  if (selectedTiles.length === 0 || areAxialNeighbors(selectedTiles[selectedTiles.length - 1], tile)) {
    tile.setSelected(true);
    selectedTiles.push(tile);

    const index = Math.min(selectedTiles.length, 25);
    if (index > 0) {
      playSound(`sfxSwipe${index}`);
    }

    updateWordPreview();
  }
}

function handlePointerDown(e) {
  e.preventDefault();

  const tile = getTileAtPoint(e.clientX, e.clientY);
  if (!tile) return;

  isDragging = true;
  lastHoverTile = tile;
  _lastMoveX = e.clientX;
  _lastMoveY = e.clientY;

  clearCurrentSelection();
  handleSwipeTileStep(tile);
}

function handlePointerMove(e) {
  if (!isDragging) return;
  e.preventDefault();

  const dx = e.clientX - _lastMoveX;
  const dy = e.clientY - _lastMoveY;
  if (dx * dx + dy * dy < MOVE_THRESHOLD * MOVE_THRESHOLD) return;

  _lastMoveX = e.clientX;
  _lastMoveY = e.clientY;

  const tile = getTileAtPoint(e.clientX, e.clientY);
  if (!tile) return;
  if (tile === lastHoverTile) return;

  handleSwipeTileStep(tile);
  lastHoverTile = tile;
}

function handlePointerUp(e) {
  isDragging = false;
  lastHoverTile = null;
  const hasSelection = (gameState.selectedTiles || []).length > 0;

  try {
    updateWordPreview();
  } catch (err) {
    console.error('[handlePointerUp] updateWordPreview failed:', err);
  }

  // Auto-submit when drag ends, if any tiles are selected
  if (hasSelection) {
    window.dispatchEvent(new Event('word:autosubmit'));
  }
}

// ============================================================================
// Prebuilt board helpers (daily mode)
// ============================================================================

/** Fetches /prebuiltBoards.json and returns it if the date matches today (EST, UTC-5), else null. */
async function fetchTodaysPrebuiltBoard() {
  try {
    const res = await fetch('/prebuiltBoards.json');
    if (!res.ok) return null;
    const board = await res.json();
    if (board.date !== estDateStr()) return null;
    return board;
  } catch {
    return null;
  }
}

// ============================================================================
// Initialization
// ============================================================================

export async function initializeGrid() {
  gameState.totalScore = 0;
  gameState.gridReady = false;

  // Pre-set dailyId synchronously so code that runs immediately after the
  // (un-awaited) initializeGrid() call has a valid value, e.g. the
  // already-completed-today localStorage check in main.js.
  if (gameState.mode === 'daily') {
    gameState.dailyId = estDateStr().replace(/-/g, '_');
  }

  gameState.boardSolverReady = new Promise((resolve) => {
    gameState._resolveBoardSolver = resolve;
  });

  tileElements.length = 0;

  let usedPrebuilt = false;

  if (gameState.mode === 'daily') {
    const board = await fetchTodaysPrebuiltBoard();
    if (board) {
      usedPrebuilt = true;
      grid = board.grid;
      gameState.dailyId            = board.date.replace(/-/g, '_');
      gameState.seedPhrase         = board.seedPhrase;
      gameState.seedPaths          = board.seedPaths;
      gameState.seedHints          = board.seedHints;
      gameState.anagramList        = board.anagramList ?? [];
      gameState.phrasesFound       = { phrase1: false, phrase2: false };
      gameState.phraseOccupiedKeys = null;
      gameState.phraseAdjacentKeys = null;

      const parts = (board.seedPhrase || '').split('/');
      gameState.phraseCleanLetters = {
        phrase1: sanitizePhrase(parts[0]),
        phrase2: sanitizePhrase(parts[1]),
      };

      // Populate the shared placedWords array used by scoring/solver
      placedWords.length = 0;
      for (const pw of board.placedWords) {
        placedWords.push({ word: pw.word, path: pw.path });
      }

      const boardEntries = buildBoardEntries(placedWords);
      const { POOL } = buildPool(boardEntries);
      runSolverInBackground(boardEntries, POOL);
    }
  }

  if (!usedPrebuilt && gameState.mode !== 'daily') {
    const board = await fetchUnlimitedBoard();
    if (board) {
      usedPrebuilt = true;
      grid = board.grid;
      gameState.anagramList        = board.anagramList     ?? [];
      gameState.boardTop10         = board.boardTop10      ?? [];
      gameState.boardTop10Total    = board.boardTop10Total ?? 0;
      gameState.boardTop10Paths    = board.boardTop10Paths ?? [];
      placedWords.length = 0;
      for (const pw of board.placedWords) {
        placedWords.push({ word: pw.word, path: pw.path });
      }
      // Solver already done — resolve immediately
      gameState._resolveBoardSolver?.();
    }
  }

  if (!usedPrebuilt) {
    grid = generateSeededBoard(GRID_RADIUS, gameState);
  }

  gameState.grid = grid;

  renderGrid(grid, DOM.svg, tileElements, GRID_RADIUS);

  gameState.allTiles = tileElements;

  tileElementMap.clear();
  for (const tile of tileElements) {
    if (tile?.element) tileElementMap.set(tile.element, tile);
  }

  recomputeAllWordScores([]);

  if (!DOM.svg.dataset.swipeListeners) {
    DOM.svg.addEventListener('pointerdown', handlePointerDown, { passive: false });
    DOM.svg.addEventListener('pointermove', handlePointerMove, { passive: false });
    window.addEventListener('pointerup', handlePointerUp);
    DOM.svg.dataset.swipeListeners = 'true';
  }

  requestAnimationFrame(() => {
    gameState.gridReady = true;
    window.dispatchEvent(new Event('grid:ready'));
  });
}