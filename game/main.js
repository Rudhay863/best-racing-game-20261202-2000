// main.js — boots the game: canvas sizing, keyboard + mouse input, the
// frame loop, and the HUD (lap, position, speed, lap times, minimap).
'use strict';

const canvas = document.getElementById('game');
const ctx = canvas.getContext('2d');
const minimap = document.getElementById('minimap');
const mctx = minimap.getContext('2d');

const el = (id) => document.getElementById(id);
const hud = el('hud');
const titleEl = el('title');
const resultsEl = el('results');
const pauseEl = el('pause');
const countdownEl = el('countdown');
const toastEl = el('toast');

const keys = {};
const input = { up: false, down: false, left: false, right: false, brake: false };

function readInput() {
  input.up = !!(keys.ArrowUp || keys.KeyW);
  input.down = !!(keys.ArrowDown || keys.KeyS);
  input.left = !!(keys.ArrowLeft || keys.KeyA);
  input.right = !!(keys.ArrowRight || keys.KeyD);
  input.brake = !!keys.Space;
}

window.addEventListener('keydown', (e) => {
  if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(e.code)) e.preventDefault();
  keys[e.code] = true;
  if (e.code === 'KeyP') togglePause();
  if (e.code === 'KeyR' && Race.state !== 'title') startRace();
  if (e.code === 'Enter' && Race.state === 'title') startRace();
});
window.addEventListener('keyup', (e) => { keys[e.code] = false; });

function resize() {
  canvas.width = window.innerWidth;
  canvas.height = window.innerHeight;
}
window.addEventListener('resize', resize);
resize();

function showOnly(which) {
  titleEl.classList.toggle('hidden', which !== 'title');
  resultsEl.classList.toggle('hidden', which !== 'results');
  pauseEl.classList.toggle('hidden', which !== 'pause');
  hud.classList.toggle('hidden', which !== 'race');
}

function startRace() {
  RaceAudio.init();
  Race.startCountdown();
  showOnly('race');
  countdownEl.classList.remove('hidden');
  resultsEl.classList.add('hidden');
  pauseEl.classList.add('hidden');
}

function togglePause() {
  if (Race.state === 'racing') {
    Race.state = 'paused';
    showOnly('pause');
    RaceAudio.stopEngine();
  } else if (Race.state === 'paused') {
    Race.state = 'racing';
    showOnly('race');
  }
}

el('start-btn').addEventListener('click', startRace);
el('again-btn').addEventListener('click', startRace);

function updateHud() {
  const p = Race.player();
  el('lap').textContent = Math.min(p.lap, TOTAL_LAPS) + '/' + TOTAL_LAPS;
  el('pos').textContent = ordinal(Race.positionOf(p));
  el('time').textContent = formatTime(Race.time);
  el('speed').textContent = String(Math.round(Math.abs(p.speed) * KMH));
  el('lastlap').textContent = formatTime(p.lastLap);
  el('bestlap').textContent = formatTime(p.bestLap);
  toastEl.textContent = Race.flash;
  toastEl.classList.toggle('show', Race.flash !== '');
  if (Race.state === 'countdown') {
    const n = Math.ceil(Race.countdownT);
    countdownEl.textContent = n > 0 ? String(n) : 'GO!';
  } else {
    countdownEl.classList.add('hidden');
  }
  Race.drawMinimap(mctx);
}

function showResults() {
  const p = Race.player();
  const pos = Race.positionOf(p);
  el('result-title').textContent = 'You finished ' + ordinal(pos);
  const standings = [...Race.cars]
    .sort((a, b) => (a.finishTime || Infinity) - (b.finishTime || Infinity))
    .map((c, i) => ordinal(i + 1) + ' ' + c.spec.name + ' — ' + formatTime(c.finishTime || Race.time))
    .join('  ·  ');
  el('result-detail').textContent =
    'Best lap ' + formatTime(p.bestLap) + '  ·  Total ' + formatTime(p.finishTime) + '  ·  ' + standings;
  showOnly('results');
  RaceAudio.stopEngine();
}

let last = performance.now();
let resultsShown = false;

function frame(now) {
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;
  readInput();
  if (Race.state === 'racing' || Race.state === 'countdown') Race.step(dt, input);
  if (Race.state !== 'title') {
    Race.draw(ctx, canvas.width, canvas.height);
    updateHud();
  } else {
    // Title screen: show the circuit from above with the cars on the grid.
    if (!Race.cars.length) Race.reset();
    Race.camera.x = 1000;
    Race.camera.y = 700;
    Race.draw(ctx, canvas.width, canvas.height);
  }
  if (Race.state === 'finished' && !resultsShown) {
    resultsShown = true;
    showResults();
  }
  if (Race.state !== 'finished') resultsShown = false;
  requestAnimationFrame(frame);
}

Race.reset();
requestAnimationFrame(frame);
