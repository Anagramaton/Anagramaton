// scripts/generateBoards.mjs
// Run with: npm run generate
// Outputs:  prebuiltBoards.json  (a single daily board entry in the main project folder)

import { writeFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

import './lib/common.mjs'; // stubs the browser globals some imported modules reference
import { generateBoardPure } from '../gridLogicPure.js';
import { estDateStr } from '../utils.js';
import { GRID_RADIUS as DEFAULT_RADIUS } from '../constants.js';
import phraseHints from '../phraseHints.js';

// ── Eastern Standard Time date (UTC-5) ──────────────────────────────────────
// NOTE: This uses a fixed UTC-5 offset (EST). During summer, EST is UTC-4 (EDT),
// but the workflow cron is also fixed at 05:00 UTC, so both stay in sync.
const dateStr = estDateStr();

// ── Deterministic, no-repeat phrase index ───────────────────────────────────
// Epoch is 2025-01-01 midnight EST = 2025-01-01T05:00:00Z.
// We count full 24-hour periods elapsed since that UTC moment so that
// day boundaries align with midnight EST regardless of DST.
const EPOCH_UTC_MS = Date.parse('2025-01-01T05:00:00Z');
const daysSinceEpoch = Math.floor((Date.now() - EPOCH_UTC_MS) / (24 * 60 * 60 * 1000));
const phraseIndex = ((daysSinceEpoch % phraseHints.length) + phraseHints.length) % phraseHints.length;

console.log(`\n📅 Generating daily board for ${dateStr}`);
console.log(`   phraseIndex: ${phraseIndex} / ${phraseHints.length - 1}`);
console.log(`   phrase: "${phraseHints[phraseIndex].phrases[0]}" / "${phraseHints[phraseIndex].phrases[1]}"\n`);

process.stdout.write('  Generating board... ');
const startMs = Date.now();

const result = generateBoardPure(DEFAULT_RADIUS, 'daily', phraseIndex);

const ms = Date.now() - startMs;
process.stdout.write(`✓ (${result.placedWords.length} words, ${ms}ms)\n`);

const board = {
  date:        dateStr,
  phraseIndex,
  grid:        result.grid,
  placedWords: result.placedWords.map(p => ({ word: p.word, path: p.path })),
  anagramList: result.anagramList,
  seedPhrase:  result.seedPhrase,
  seedPaths:   result.seedPaths,
  seedHints:   result.seedHints,
  generatedAt: new Date().toISOString(),
};

const outPath = join(dirname(fileURLToPath(import.meta.url)), '..', 'prebuiltBoards.json');
writeFileSync(outPath, JSON.stringify(board, null, 2), 'utf8');

const fileSizeKB = Math.round(JSON.stringify(board).length / 1024);
console.log(`\n✅ Done! Written to prebuiltBoards.json`);
console.log(`   Date: ${dateStr}`);
console.log(`   File size: ~${fileSizeKB}KB`);