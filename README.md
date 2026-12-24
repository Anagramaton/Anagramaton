# Anagramaton

A daily word-chaining puzzle game. Build words by connecting adjacent tiles on a letter grid and rack up the highest score.

---

## How to Play

Click the **HOW TO PLAY** button on the start screen (or the 🎮 icon in the settings menu) for an in-game walkthrough. The short version:

1. **Chain tiles** — select 4 or more adjacent letter tiles to form a word.
2. **Score big** — longer words and re-used tiles earn multipliers.
3. **Submit your 10 best words** before time runs out.
4. **Compare** your score against the board's top-10 optimal words in the round-over screen.

---

## Project structure

| File / folder | What it does |
|---|---|
| `index.html` | Main page — game board, modals, settings |
| `main.js` | Entry point — wires up all UI interactions |
| `gameLogic.js` | Core word-validation and tile-chaining logic |
| `scoreLogic.js` | Scoring formula (base points + reuse + length multipliers) |
| `roundOverModal.js` | End-of-round results modal (Summary, Your 10, Board Top 10, Missed) |
| `howToModal.js` | Multi-page "How to Play" modal |
| `modalKit.js` | Shared modal behaviour (open / close / focus trap) and the How-To carousel, used by both How-To modals and the round-over modal |
| `audioEngine.js` | All sound, for the standard game and Hexacore: loads the effects in the background, unlocks itself on the first tap (and again after a phone interruption), and plays them through a level-balanced mix with a limiter. The sounds and their levels are listed at the top of the file; the `audio/` files are what it loads |
| `gridLogic.js` / `gridLogicPure.js` | Board generators — the browser's fallback generator / the Node generator behind the daily and unlimited board workflows |
| `boardGenCommon.js` | Board-generation helpers both generators share (candidate words, placement scoring, anchor paths, fill steps) |
| `suffixHub.js` | Unlimited-mode bootstrap for the browser generator: places two unrelated suffixes off the rotation deck and lays a "hub" of long words through each one's tiles (words that end in it or just contain it). One random target score is split between the two hubs, so together they land among the board's best words without either suffix dominating them |
| `utils.js` | Shared helpers: seeded RNG, string hash, `escapeHtml`, date strings, localStorage JSON |
| `scripts/` | Local dev scripts (`npm run generate`); `scripts/lib/common.mjs` holds the CLI helpers they share |


## Deploying to Vercel

The project is pre-configured for [Vercel](https://vercel.com) — just import the GitHub repository. Vercel will run `npm run build` (via `vercel.json`) and serve the bundled output from the `dist` folder.

