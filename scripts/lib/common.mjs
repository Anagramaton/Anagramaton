// scripts/lib/common.mjs — helpers shared by the board-generation scripts (plain Node, no DOM).

// Browser globals some imported game modules reference
globalThis.performance ??= { now: () => Date.now() };
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);

/** Parse `--key=value` / `--flag` CLI arguments into { key: 'value' } (a bare flag becomes 'true'). */
export function parseArgs(argv = process.argv.slice(2)) {
  return Object.fromEntries(
    argv
      .filter(a => a.startsWith('--'))
      .map(a => {
        const [k, v] = a.slice(2).split('=');
        return [k, v ?? 'true'];
      })
  );
}
