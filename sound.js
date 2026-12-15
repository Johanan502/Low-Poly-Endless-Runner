// Sound for Zongo Runner, all made in code with Web Audio (nothing to download):
// a talking-drum beat that speeds up with you, short effects, and spoken street calls.
let ctx = null, master = null, noise = null, wind = null, lastTick = -1, nextStep = 0, step = 0, bpm = 110;
let muted = localStorage.getItem('zongo-muted') === '1';
// the player's settings, each on its own: the music (the drum beat) and the sound effects (with the voices)
let musicOn = localStorage.getItem('zongo-music') !== '0', sfxOn = localStorage.getItem('zongo-sfx') !== '0';
export const soundSettings = () => ({ music: musicOn, sfx: sfxOn });
export function setMusic(on) { musicOn = on; localStorage.setItem('zongo-music', on ? '1' : '0'); }
export function setSfx(on) {
  sfxOn = on; localStorage.setItem('zongo-sfx', on ? '1' : '0');
  if (!on) { if (wind && ctx) wind.gain.setTargetAtTime(0, ctx.currentTime, 0.05); if (window.speechSynthesis) speechSynthesis.cancel(); }
}
let lastSay = 0;

// Browsers only let audio start from a click or key press: startGame calls this.
export function unlock() {
  if (!ctx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    ctx = new AC();
    master = ctx.createGain();
    master.gain.value = muted ? 0 : 0.55;
    master.connect(ctx.destination);
    noise = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
    const d = noise.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    setInterval(schedule, 25);
  }
  if (ctx.state === 'suspended') ctx.resume();
}
export const isMuted = () => muted;
export function toggleMute() {
  muted = !muted;
  localStorage.setItem('zongo-muted', muted ? '1' : '0');
  if (master) master.gain.setTargetAtTime(muted ? 0 : 0.55, ctx.currentTime, 0.02);
  if (muted && window.speechSynthesis) speechSynthesis.cancel();
  return muted;
}

// Called every frame while a run is on, with the run speed (m/s). The beat stops by itself when the
// calls stop (pause, game over, menu), and its tempo follows the speed.
export function beat(speed) {
  if (!ctx) return;
  lastTick = ctx.currentTime;
  bpm = Math.min(168, 96 + speed * 2.6);
}

// one bar is 16 sixteenths; three voices
const DRUM = { 0: [150, 95], 3: [120, 170], 6: [150, 100], 8: [140, 90], 10: [115, 165], 11: [125, 175], 14: [150, 100] };   // talking drum: pitch bends up or down
const BELL = [0, 3, 6, 8, 10, 12, 14];
const KICK = [0, 8];
function schedule() {
  if (!ctx || !musicOn || ctx.currentTime - lastTick > 0.2) { nextStep = 0; return; }
  if (nextStep < ctx.currentTime) nextStep = ctx.currentTime + 0.05;
  while (nextStep < ctx.currentTime + 0.12) {
    const t = nextStep, s = step % 16;
    if (DRUM[s]) tone(DRUM[s][0], DRUM[s][1], t, 0.16, 0.5, 'sine');
    if (BELL.includes(s)) { tone(1320, 1320, t, 0.06, 0.06, 'square'); tone(880, 880, t, 0.08, 0.05, 'triangle'); }
    if (KICK.includes(s)) tone(90, 45, t, 0.2, 0.7, 'sine');
    hiss(t, s % 2 ? 0.05 : 0.1, 0.04, 7000);              // shaker on every sixteenth, louder on the beat
    nextStep += 60 / bpm / 4;
    step++;
  }
}

function tone(f0, f1, t, dur, vol, type) {
  const o = ctx.createOscillator(), g = ctx.createGain();
  o.type = type;
  o.frequency.setValueAtTime(f0, t);
  o.frequency.exponentialRampToValueAtTime(f1, t + dur);
  g.gain.setValueAtTime(vol, t);
  g.gain.exponentialRampToValueAtTime(0.001, t + dur);
  o.connect(g).connect(master);
  o.start(t);
  o.stop(t + dur + 0.02);
}
function hiss(t, vol, dur, freq, type = 'highpass') {
  const src = ctx.createBufferSource(), f = ctx.createBiquadFilter(), g = ctx.createGain();
  src.buffer = noise;
  f.type = type; f.frequency.value = freq;
  g.gain.setValueAtTime(vol, t);
  g.gain.exponentialRampToValueAtTime(0.001, t + dur);
  src.connect(f).connect(g).connect(master);
  src.start(t, Math.random() * 0.5);
  src.stop(t + dur + 0.02);
}

// effects
const now = () => ctx.currentTime;
export const sfx = {
  coin: () => ctx && (tone(1568, 1568, now(), 0.07, 0.12, 'square'), tone(2093, 2093, now() + 0.06, 0.12, 0.1, 'square')),
  power: () => ctx && [523, 659, 784, 1047].forEach((f, i) => tone(f, f, now() + i * 0.07, 0.12, 0.12, 'triangle')),
  jump: () => ctx && tone(260, 620, now(), 0.16, 0.18, 'triangle'),
  stumble: () => ctx && (tone(140, 60, now(), 0.25, 0.6, 'sine'), hiss(now(), 0.25, 0.15, 900, 'lowpass')),
  crash: () => ctx && (tone(120, 30, now(), 0.6, 0.9, 'sawtooth'), hiss(now(), 0.5, 0.6, 1500, 'lowpass')),
  splash: () => ctx && hiss(now(), 0.45, 0.45, 1200, 'bandpass'),
  creak: () => ctx && (tone(190, 120, now(), 0.35, 0.12, 'sawtooth'), hiss(now(), 0.3, 0.06, 500, 'lowpass')),   // an old plank taking your weight
  snap: () => ctx && (tone(900, 300, now(), 0.06, 0.25, 'square'), hiss(now(), 0.2, 0.08, 3000)),
  poof: () => ctx && hiss(now(), 0.3, 0.25, 600, 'lowpass'),
  whistle: () => { if (!ctx) return; for (let i = 0; i < 2; i++) { tone(2600, 2500, now() + i * 0.28, 0.22, 0.12, 'sine'); tone(2900, 2850, now() + i * 0.28, 0.22, 0.06, 'sine'); } },
  growl: () => ctx && (tone(70, 45, now(), 1.2, 0.6, 'sawtooth'), hiss(now(), 0.3, 1.2, 400, 'lowpass')),
  honk: () => ctx && (tone(415, 415, now(), 0.35, 0.18, 'square'), tone(523, 523, now(), 0.35, 0.12, 'square'))
};
for (const k of Object.keys(sfx)) { const play = sfx[k]; sfx[k] = () => sfxOn && play(); }   // effects off: every one is silent

// paraglider wind: a soft rush whose level follows how open the wing is (0..1)
export function windLevel(k) {
  if (!ctx) return;
  if (!wind) {
    const src = ctx.createBufferSource(), f = ctx.createBiquadFilter();
    wind = ctx.createGain();
    src.buffer = noise; src.loop = true;
    f.type = 'bandpass'; f.frequency.value = 500; f.Q.value = 0.6;
    wind.gain.value = 0;
    src.connect(f).connect(wind).connect(master);
    src.start();
  }
  wind.gain.setTargetAtTime(sfxOn ? k * 0.35 : 0, ctx.currentTime, 0.1);
}

// a street call, spoken by the browser's own voice if it has one; at most one every 6 s
export function say(text) {
  if (muted || !sfxOn || !ctx || !window.speechSynthesis || performance.now() - lastSay < 6000) return;
  lastSay = performance.now();
  const u = new SpeechSynthesisUtterance(text);
  u.rate = 1.15; u.pitch = 1.1; u.volume = 0.7;
  speechSynthesis.speak(u);
}
