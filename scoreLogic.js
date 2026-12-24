import { isValidWord } from './gameLogic.js';
import { gameState } from './gameState.js';
import { letterPoints, reuseMultipliers, anagramMultiplier, lengthMultipliers } from './constants.js';

// Track previous reuse counts so we only touch DOM when something changed
const _prevReuseCount = new WeakMap();

// — Check for anagram —
function isAnagram(word) {
  return word.length > 1 && word === word.split('').reverse().join('');
}

// — Length + anagram multiplier for a whole word (scoring, live preview and the board generators) —
export function wordMultiplier(word) {
  let multiplier = 1;
  if (word.length >= 5) {
    multiplier *= lengthMultipliers[Math.min(word.length, 10)] || 1;
  }
  if (isAnagram(word)) {
    multiplier *= anagramMultiplier;
  }
  return multiplier;
}

// — Main scoring function —
export async function submitCurrentWord(tiles) {
  const word = tiles.map(t => t.letter).join('');

  if (word.length < 4) {
    return null;
  }

  if (!isValidWord(word)) {
    return null;
  }

  // Step 1: Base Score
  let baseScore = 0;
  for (const tile of tiles) {
    const letter = String(tile.letter || '').toUpperCase();
    const face = letterPoints[letter] || 1;
    baseScore += face;
  }

  // Step 2: Multipliers
  return baseScore * wordMultiplier(word);
}

export function recomputeAllWordScores(wordEntries) {
  // Count how many words use each physical tile (by object identity)
  const totalUseByTile = new WeakMap();
  for (const entry of wordEntries) {
    const seen = new Set();
    for (const tile of entry.tiles || []) {
      if (seen.has(tile)) continue;
      seen.add(tile);
      totalUseByTile.set(tile, (totalUseByTile.get(tile) || 0) + 1);
    }
  }

  // Only restyle tiles whose reuse count has actually changed
  if (Array.isArray(gameState.allTiles)) {
    for (const tile of gameState.allTiles) {
      const uses = totalUseByTile.get(tile) ?? 0;
      const preReuse = gameState.preReuseKeys?.has(tile.key) ? 1 : 0;
      const effective = uses + preReuse;
      if (_prevReuseCount.get(tile) !== effective) {
        styleTileByReuse(tile, effective);
        _prevReuseCount.set(tile, effective);
      }
    }
  }

  function styleTileByReuse(tile, uses) {
    if (!tile || !tile.element) return;

    const poly = tile.shape || tile.element.querySelector('polygon.hex-tile');
    if (!poly) return;

    // Reset only reuse classes — preserve phrase-text and other persistent classes
    poly.classList.remove('reuse-1', 'reuse-2', 'reuse-3');
    tile.textLetter?.classList.remove('reuse-1', 'reuse-2', 'reuse-3');
    tile.textPoint?.classList.remove('reuse-1', 'reuse-2', 'reuse-3');

    const multiplier = uses === 0 ? 1
                     : uses === 1 ? reuseMultipliers[2]
                     : reuseMultipliers[3];

    if (tile.textPoint && typeof tile.point === 'number') {
      tile.textPoint.textContent = String(tile.point * multiplier);
    }

    if (uses === 1) {
      poly.classList.add('reuse-1');
      tile.textLetter?.classList.add('reuse-1');
      tile.textPoint?.classList.add('reuse-1');
    } else if (uses === 2) {
      poly.classList.add('reuse-2');
      tile.textLetter?.classList.add('reuse-2');
      tile.textPoint?.classList.add('reuse-2');
    } else if (uses >= 3) {
      poly.classList.add('reuse-3');
      tile.textLetter?.classList.add('reuse-3');
      tile.textPoint?.classList.add('reuse-3');

      const g = tile.element;
      const parent = g?.parentNode;
      if (parent && parent.lastChild !== g) {
        parent.appendChild(g);
      }
    }
  }

  // Score each word with reuse-aware tile multipliers
  return wordEntries.map(entry => scoreEntry(entry, tile =>
    (totalUseByTile.get(tile) || 0) + (gameState.preReuseKeys?.has(tile.key) ? 1 : 0)
  ));
}

// Reuse-aware score of one word: each tile's face value × its reuse multiplier, then the word's length / anagram
// multiplier. usesOf(tile) = how many words use that tile (plus any free pre-reuse).
function scoreEntry(entry, usesOf) {
  const letters = (entry.tiles || []).map(t => String(t.letter || '').toUpperCase());
  let base = 0;

  for (const tile of entry.tiles || []) {
    const letter = String(tile.letter || '').toUpperCase();
    const face = letterPoints[letter] || 1;
    const effectiveUses = usesOf(tile);
    const tileMult = reuseMultipliers[effectiveUses] || (effectiveUses >= 3 ? reuseMultipliers[3] : 1);
    base += face * tileMult;
  }

  return base * wordMultiplier(letters.join(''));
}

/**
 * Pure twin of recomputeAllWordScores for the board generators: the same per-word formula, but tile use is counted
 * by tile.key and nothing touches the DOM, gameState or the pre-reuse tiles.
 * entries: [{ word, tiles: [{ key, letter }] }] (buildBoardEntries output). Returns one score per entry.
 */
export function scoreWordSet(entries) {
  const uses = new Map();
  for (const entry of entries) {
    for (const key of new Set((entry.tiles || []).map(t => t.key))) {
      uses.set(key, (uses.get(key) || 0) + 1);
    }
  }
  return entries.map(entry => scoreEntry(entry, tile => uses.get(tile.key) || 0));
}

export function computeBoardWordScores(wordsLike) {
  const entries = (wordsLike || []).map(w =>
    typeof w === 'string'
      ? { word: String(w).toUpperCase(), tiles: [] }
      : { word: String(w?.word || '').toUpperCase(), tiles: w?.tiles || [] }
  );

  const scores = recomputeAllWordScores(entries) || [];

  return entries
    .map((entry, i) => ({
      word: entry.word,
      score: Number(scores[i]?.score ?? scores[i] ?? 0),
    }))
    .filter(x => x.word)
    .sort((a, b) => b.score - a.score);
}

export function resetSelectionState() {
  const selectedTiles = gameState.selectedTiles || [];
  selectedTiles.forEach(tile => {
    if (tile.element) {
      const poly = tile.element.querySelector('polygon');
      if (poly) poly.classList.remove('selected');
      tile.textLetter?.classList.remove('selected');
      tile.textPoint?.classList.remove('selected');
    }
  });
  gameState.selectedTiles = [];

  const preview = document.getElementById('current-word');
}