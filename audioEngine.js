// audioEngine.js — all of the game's sound (standard mode and Hexacore), played with the Web Audio API.
//
//  • Every file is fetched and decoded once, in the background, as soon as the page is idle — no tap is needed
//    and nothing waits on one. (Decoding uses an OfflineAudioContext, which autoplay rules don't restrict.)
//  • The real AudioContext is created and resumed by the first tap / click / key press anywhere on the page, and
//    again after any later interruption (iOS lock screen or phone call, a backgrounded tab), so callers never
//    have to remember to unlock it.
//  • Each sound plays  source → its own gain → master → soft limiter → speakers. The per-sound levels below keep
//    the cues at a sensible loudness against each other, and the limiter stops overlapping sounds from clipping.
//  • Each file's leading silence is skipped, so a sound starts on the action instead of 100+ ms after it.
//  • If Web Audio is unavailable or a file can't be decoded, the page's <audio id="…"> element of the same id plays instead.

// ── Sound table ─────────────────────────────────────────────────────────────────────────────────────────────
//   level   linear gain for this sound (see "Levels" below)
//   voices  how many copies may overlap before the oldest is cut (1 = a new play restarts it instead of stacking)
//   late    if the file is still loading when the sound is asked for, play it only if it arrives within this many ms
//
// Every file is named with a literal `new URL('./audio/…', import.meta.url)`: it resolves the same on plain static
// hosting (GitHub Pages, `vite dev`) and lets `vite build` see the file, hash it and rewrite the URL. (A URL built
// from a variable would silently 404 in a production build.)
const SOUNDS = {};
function addSound(id, url, { level = 1, voices = 3, late = 1500 } = {}) {
  SOUNDS[id] = { url: url.href, level, voices, late };
}

// Swipe notes: one per chain length, a rising chromatic scale (C3 → C5). Short, so a note that's late is just dropped.
[
  new URL('./audio/ascend1A.wav', import.meta.url), new URL('./audio/ascend1B.wav', import.meta.url),
  new URL('./audio/ascend1C.wav', import.meta.url), new URL('./audio/ascend1D.wav', import.meta.url),
  new URL('./audio/ascend1E.wav', import.meta.url), new URL('./audio/ascend1F.wav', import.meta.url),
  new URL('./audio/ascend1G.wav', import.meta.url), new URL('./audio/ascend1H.wav', import.meta.url),
  new URL('./audio/ascend1I.wav', import.meta.url), new URL('./audio/ascend1J.wav', import.meta.url),
  new URL('./audio/ascend1K.wav', import.meta.url), new URL('./audio/ascend1L.wav', import.meta.url),
  new URL('./audio/ascend1M.wav', import.meta.url), new URL('./audio/ascend1N.wav', import.meta.url),
  new URL('./audio/ascend1O.wav', import.meta.url), new URL('./audio/ascend1P.wav', import.meta.url),
  new URL('./audio/ascend1Q.wav', import.meta.url), new URL('./audio/ascend1R.wav', import.meta.url),
  new URL('./audio/ascend1S.wav', import.meta.url), new URL('./audio/ascend1T.wav', import.meta.url),
  new URL('./audio/ascend1U.wav', import.meta.url), new URL('./audio/ascend1V.wav', import.meta.url),
  new URL('./audio/ascend1W.wav', import.meta.url), new URL('./audio/ascend1X.wav', import.meta.url),
  new URL('./audio/ascend1Y.wav', import.meta.url),
].forEach((url, i) => addSound(`sfxSwipe${i + 1}`, url, { level: 2.7, late: 150 }));

addSound('sfxUnlock',     new URL('./audio/zapsplat_musical_piano_insides_strings_strum_002_101394.mp3', import.meta.url), { level: 0.9, voices: 2 });
addSound('sfxSuccess',    new URL('./audio/ohyeahh.mp3', import.meta.url),                                                 { level: 0.7 });
addSound('sfxAlert',      new URL('./audio/alert.mp3', import.meta.url),                                                   { level: 0.6, voices: 2 });
addSound('sfxGemCollect', new URL('./audio/zapsplat_multimedia_game_sound_collect_twinkle_sparkle_glissando_gem_stone_award_109027.mp3', import.meta.url), { level: 0.9, voices: 2 });
addSound('sfxFunk',       new URL('./audio/prettyjohn1-funk-funky-music_32sec-483398.mp3', import.meta.url),               { level: 0.4, voices: 1 });

// Levels — measured on the decoded files (dBFS, active part of each sound), then balanced:
//   swipe notes   rms ≈ −34, peak ≈ −20   ×2.7 (+8.6 dB)  they were ~16 dB below the success voice
//   success       rms −18,   peak −1.0    ×0.7
//   alert         rms −17,   peak −2.9    ×0.6
//   unlock chime  rms −23,   peak −3.1    ×0.9
//   gem collect   rms −22,   peak −3.9    ×0.9
//   funk          rms −11 (the first 2 s, which is all Hexacore plays), peak −0.1   ×0.4 — it used to clip on top of success

// Load order: what the first seconds of play need, then the rest; Hexacore-only sounds last.
const LOAD_FIRST = ['sfxUnlock', 'sfxSuccess'];
const LOAD_ORDER = [...LOAD_FIRST, ...Object.keys(SOUNDS).filter(id => !LOAD_FIRST.includes(id))];
const LOAD_CONCURRENCY = 6;
const FETCH_TIMEOUT_MS = 20000;
const RETRY_MS         = 15000;   // a sound that failed to load is retried (in the background) no more often than this
const RESUME_GRACE_MS  = 300;     // a sound waiting on a context resume that takes longer than this is stale: dropped
const FADE_OUT_S       = 0.06;    // stopSound() fades out instead of cutting, which would click

// Skipping leading silence: first sample louder than ONSET_DB, minus a little pre-roll so the attack isn't clipped.
const ONSET_DB = -50;
const ONSET_PREROLL_S = 0.008;
const ONSET_MAX_S = 0.3;

// ── State ───────────────────────────────────────────────────────────────────────────────────────────────────
let _ctx = null;                 // the real AudioContext — created on the first gesture
let _bus = null;                 // master gain → soft limiter → speakers
let _primed = false;             // the silent unlock blip has been played
let _decoder = null;             // OfflineAudioContext used only to decode
let _preload = null;
const _buffers = new Map();      // id → decoded AudioBuffer
const _onsets  = new Map();      // id → seconds of leading silence to skip
const _loading = new Map();      // id → in-flight load
const _failed  = new Map();      // id → time of its last failed load (those play through <audio> meanwhile)
const _voices  = new Map();      // id → Set of the { src, gain } currently playing
const _fallbackEls = new Set();  // <audio> elements the fallback has started
const _warned = new Set();

const hasWindow = typeof window !== 'undefined';
const audioContextClass = () => hasWindow && (window.AudioContext || window.webkitAudioContext);
const offlineContextClass = () => hasWindow && (window.OfflineAudioContext || window.webkitOfflineAudioContext);
const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

function warnOnce(key, ...args) {
  if (_warned.has(key)) return;
  _warned.add(key);
  console.warn('[audio]', ...args);
}

// Soft limiter: transparent up to −3 dBFS, then rolls off smoothly toward 1.0. The master gain is 0.5 and this
// curve doubles its input to match, so quiet signals pass through unchanged while sums up to ±2 stay smooth.
const LIMITER_CURVE = (() => {
  const n = 4096, knee = 0.7, curve = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 2 - 1;
    const a = Math.abs(x) * 2;
    curve[i] = Math.sign(x) * (a <= knee ? a : knee + (1 - knee) * Math.tanh((a - knee) / (1 - knee)));
  }
  return curve;
})();

function getCtx() {
  if (_ctx) return _ctx;
  const AC = audioContextClass();
  if (!AC) return null;
  try { _ctx = new AC({ latencyHint: 'interactive' }); }
  catch (e) { try { _ctx = new AC(); } catch (e2) { return null; } }
  const master = _ctx.createGain();
  try {
    master.gain.value = 0.5;
    const limiter = _ctx.createWaveShaper();
    limiter.curve = LIMITER_CURVE;
    master.connect(limiter);
    limiter.connect(_ctx.destination);
  } catch (e) {                      // no WaveShaper: play unlimited rather than not at all
    try { master.disconnect(); } catch (e2) {}
    master.gain.value = 1;
    master.connect(_ctx.destination);
  }
  _bus = master;
  return _ctx;
}

/**
 * Create / resume the AudioContext. Called automatically on every tap, click and key press (below), so it's
 * rarely needed directly, but it's safe to call from any gesture handler, any number of times.
 */
export function unlockAudioContext() {
  const ctx = getCtx();
  if (!ctx) return Promise.resolve();
  if (!_primed) {
    // One silent sample inside the gesture: what older iOS needs before it will produce any sound
    _primed = true;
    try {
      const blip = ctx.createBufferSource();
      blip.buffer = ctx.createBuffer(1, 1, 22050);
      blip.connect(ctx.destination);
      blip.start(0);
    } catch (e) {}
  }
  if (ctx.state === 'running') return Promise.resolve();
  try { return Promise.resolve(ctx.resume()).catch(() => {}); }
  catch (e) { return Promise.resolve(); }
}

if (hasWindow) {
  // Only events the browser counts as user activation (touch: pointerup/touchend, mouse: mousedown, plus click/keydown).
  // Capture phase, so the context is already resumed by the time the page's own handlers play a sound.
  const onGesture = () => { if (!_ctx || _ctx.state !== 'running') unlockAudioContext(); };
  for (const type of ['pointerup', 'touchend', 'mousedown', 'click', 'keydown']) {
    window.addEventListener(type, onGesture, { capture: true, passive: true });
  }
  // A hidden page plays nothing; when it's back, try to resume (iOS still needs the next tap, which the above covers).
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) stopAllSounds();
    else if (_ctx && _ctx.state !== 'running') unlockAudioContext();
  });
}

// ── Loading ─────────────────────────────────────────────────────────────────────────────────────────────────
function getDecoder() {
  if (_decoder) return _decoder;
  const Offline = offlineContextClass();
  try { if (Offline) _decoder = new Offline(2, 1, 48000); } catch (e) {}
  return _decoder || _ctx;
}

// Promise form where supported, callback form for older Safari
function decode(ctx, bytes) {
  return new Promise((resolve, reject) => {
    const p = ctx.decodeAudioData(bytes, resolve, reject);
    if (p && typeof p.then === 'function') p.then(resolve, reject);
  });
}

async function fetchBytes(url) {
  const ctl = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = setTimeout(() => ctl && ctl.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, ctl ? { signal: ctl.signal } : undefined);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.arrayBuffer();
  } finally {
    clearTimeout(timer);
  }
}

// Seconds of near-silence at the start of the buffer (0 if the file doesn't start with any)
function leadingSilence(buf) {
  const threshold = Math.pow(10, ONSET_DB / 20);
  const channels = [];
  for (let c = 0; c < buf.numberOfChannels; c++) channels.push(buf.getChannelData(c));
  const limit = Math.min(buf.length, Math.floor(buf.sampleRate * ONSET_MAX_S));
  for (let i = 0; i < limit; i++) {
    for (const data of channels) {
      if (Math.abs(data[i]) > threshold) return Math.max(0, i / buf.sampleRate - ONSET_PREROLL_S);
    }
  }
  return 0;
}

function loadSound(id) {
  let job = _loading.get(id);
  if (job) return job;
  job = (async () => {
    try {
      const decoder = getDecoder();
      if (!decoder) throw new Error('Web Audio is not available');
      const buf = await decode(decoder, await fetchBytes(SOUNDS[id].url));
      _onsets.set(id, leadingSilence(buf));
      _buffers.set(id, buf);
      _failed.delete(id);
    } catch (e) {
      _failed.set(id, now());
      warnOnce('load:' + id, `could not load ${id} (${SOUNDS[id].url}) — using its <audio> element instead:`, e);
    }
  })().then(() => { if (_failed.has(id)) _loading.delete(id); });   // a failed load can be retried by a later call
  _loading.set(id, job);
  return job;
}

/**
 * Fetch + decode every sound. Starts by itself once the page is idle; calling it earlier (e.g. on the PLAY tap)
 * just returns the same job. Never rejects — a file that fails falls back to its <audio> element.
 */
export function preloadBuffers() {
  if (_preload) return _preload;
  if (!audioContextClass()) return (_preload = Promise.resolve());   // nothing to decode for: playSound uses the <audio> elements
  const queue = LOAD_ORDER.slice();
  const worker = async () => { for (let id = queue.shift(); id; id = queue.shift()) await loadSound(id); };
  _preload = Promise.all(Array.from({ length: LOAD_CONCURRENCY }, worker)).then(() => {});
  return _preload;
}

if (hasWindow) {
  const startWhenIdle = () => {
    const idle = window.requestIdleCallback || ((fn) => setTimeout(fn, 200));
    idle(() => { preloadBuffers(); }, { timeout: 1500 });
  };
  if (document.readyState === 'complete') startWhenIdle();
  else window.addEventListener('load', startWhenIdle, { once: true });
}

// ── Playback ────────────────────────────────────────────────────────────────────────────────────────────────
function resolveId(id) {
  if (SOUNDS[id]) return id;
  // A chain longer than there are notes keeps the top note
  const m = /^sfxSwipe(\d+)$/.exec(id);
  return m && +m[1] > 25 ? 'sfxSwipe25' : null;
}

function startVoice(id, buf) {
  const ctx = _ctx, snd = SOUNDS[id];
  let voices = _voices.get(id);
  if (!voices) _voices.set(id, voices = new Set());
  while (voices.size >= snd.voices) stopVoice(id, voices.values().next().value);   // cut the oldest

  try {
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const gain = ctx.createGain();
    gain.gain.value = snd.level;
    src.connect(gain);
    gain.connect(_bus);
    const voice = { src, gain };
    voices.add(voice);
    src.onended = () => {
      voices.delete(voice);
      try { gain.disconnect(); } catch (e) {}
    };
    src.start(0, _onsets.get(id) || 0);
  } catch (e) {
    warnOnce('start:' + id, `could not start ${id}:`, e);
  }
}

function stopVoice(id, voice, fade = FADE_OUT_S) {
  const voices = _voices.get(id);
  if (voices) voices.delete(voice);
  const t = _ctx.currentTime;
  try {
    voice.gain.gain.cancelScheduledValues(t);
    voice.gain.gain.setValueAtTime(voice.gain.gain.value, t);
    voice.gain.gain.linearRampToValueAtTime(0, t + fade);
    voice.src.stop(t + fade + 0.01);
  } catch (e) {}
}

// requestedAt: when the sound was asked for, so a sound that had to wait can be dropped if it's gone stale
function playBuffer(id, requestedAt) {
  const ctx = _ctx, buf = _buffers.get(id);
  if (!ctx || !buf || document.hidden) return;
  if (ctx.state !== 'running') {
    // Suspended / interrupted: ask for a resume and play only if it comes back quickly. Queuing the sound on a
    // suspended context instead would make it (and any that followed) burst out whenever it finally resumed.
    unlockAudioContext().then(() => {
      if (ctx.state === 'running' && now() - requestedAt <= RESUME_GRACE_MS) startVoice(id, buf);
    });
    return;
  }
  startVoice(id, buf);
}

function fallbackPlay(id) {
  const el = document.getElementById(id);
  if (!el) return;
  try {
    el.currentTime = 0;
    el.volume = Math.min(1, SOUNDS[id].level);
    const p = el.play();
    if (p && p.catch) p.catch(() => {});
    _fallbackEls.add(el);
  } catch (e) {}
}

/** Play a sound by id (e.g. 'sfxSwipe3', 'sfxSuccess'). Fire-and-forget; never throws. */
export function playSound(id) {
  const key = resolveId(id);
  if (!key) { warnOnce('unknown:' + id, `unknown sound "${id}"`); return; }
  const requestedAt = now();

  if (!audioContextClass()) { fallbackPlay(key); return; }
  if (!_ctx) return;                // nothing has been tapped yet; the browser wouldn't let it play anyway

  if (_buffers.has(key)) { playBuffer(key, requestedAt); return; }

  if (_failed.has(key)) {
    fallbackPlay(key);
    if (now() - _failed.get(key) > RETRY_MS) loadSound(key);
    return;
  }
  // Still loading: play it the moment it lands, if that's soon enough to still make sense
  loadSound(key).then(() => {
    if (_buffers.has(key)) { if (now() - requestedAt <= SOUNDS[key].late) playBuffer(key, requestedAt); }
    else fallbackPlay(key);
  });
}

/** Stop every playing copy of a sound (a short fade, no click). */
export function stopSound(id) {
  const key = resolveId(id) || id;
  const voices = _voices.get(key);
  if (voices) for (const voice of [...voices]) stopVoice(key, voice);
  const el = typeof document !== 'undefined' && document.getElementById(key);
  if (el && _fallbackEls.has(el)) {
    try { el.pause(); el.currentTime = 0; } catch (e) {}
    _fallbackEls.delete(el);
  }
}

/** Silence everything (leaving a mode, hiding the page). */
export function stopAllSounds() {
  for (const [id, voices] of _voices) for (const voice of [...voices]) stopVoice(id, voice);
  for (const el of _fallbackEls) { try { el.pause(); el.currentTime = 0; } catch (e) {} }
  _fallbackEls.clear();
}
