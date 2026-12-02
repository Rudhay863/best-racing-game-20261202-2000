// race.js — the race itself: car physics, three AI rivals, lap timing,
// the camera, and all canvas drawing. No images, no assets: the track,
// cars, grandstands and trees are drawn from code every frame.
'use strict';

const TOTAL_LAPS = 3;
const WORLD = { w: WORLD_W, h: WORLD_H };

/** Car colours: the player is ember orange; rivals are told apart by colour AND silhouette. */
const CARS = [
  { name: 'You', color: '#e8542f', accent: '#ffd9a0', isPlayer: true, skill: 1.0, body: 'formula' },
  { name: 'Mira', color: '#2f7fe8', accent: '#bcd8ff', isPlayer: false, skill: 0.97, body: 'coupe' },
  { name: 'Kess', color: '#e8c52f', accent: '#fff3b0', isPlayer: false, skill: 0.94, body: 'pickup' },
  { name: 'Vonn', color: '#7ec850', accent: '#d6f5c0', isPlayer: false, skill: 0.91, body: 'hatch' },
];

/** Boost pads on the straights: drive over one for a burst of speed. */
const BOOST_PADS = [0.16, 0.48, 0.8].map((f) => Math.floor(f * CENTRELINE.count));

const MAX_SPEED = 460; // world units per second, roughly 240 km/h on the HUD scale
const KMH = 240 / MAX_SPEED;

function makeCar(spec, slot) {
  const g = gridSlot(slot);
  return {
    spec, x: g.x, y: g.y, angle: g.angle, speed: 0,
    sample: g.sample, lap: 1, totalDist: 0, finished: false,
    finishTime: 0, lapStart: 0, lastLap: null, bestLap: null,
    sliding: false, offTrack: false, steer: 0, boostCooldown: 0, boosting: 0,
  };
}

const Race = {
  state: 'title', // title | countdown | racing | paused | finished
  cars: [],
  time: 0,
  countdownT: 0,
  countdownStep: -1,
  skidMarks: [],
  camera: { x: 0, y: 0 },
  flash: '',

  reset() {
    this.cars = CARS.map((spec, i) => makeCar(spec, i));
    this.time = 0;
    this.skidMarks = [];
    this.flash = '';
    const p = this.player();
    this.camera.x = p.x;
    this.camera.y = p.y;
  },

  player() { return this.cars[0]; },

  startCountdown() {
    this.reset();
    this.state = 'countdown';
    this.countdownT = 3.6;
    this.countdownStep = 4;
    RaceAudio.init();
  },

  /** Advance the simulation by dt seconds. */
  step(dt, input) {
    if (this.state === 'countdown') {
      this.countdownT -= dt;
      const step = Math.ceil(this.countdownT);
      if (step !== this.countdownStep) {
        this.countdownStep = step;
        if (step > 0) RaceAudio.beep(false);
        else RaceAudio.beep(true);
      }
      if (this.countdownT <= 0) {
        this.state = 'racing';
        this.time = 0;
        for (const c of this.cars) c.lapStart = 0;
      }
      return;
    }
    if (this.state !== 'racing') return;
    this.time += dt;

    for (const car of this.cars) this.stepCar(car, dt, car.spec.isPlayer ? input : this.aiInput(car, dt));

    // Car-to-car contact: soft push apart so the field stays close, not stuck.
    for (let i = 0; i < this.cars.length; i++) {
      for (let j = i + 1; j < this.cars.length; j++) {
        const a = this.cars[i];
        const b = this.cars[j];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const d = Math.hypot(dx, dy);
        if (d > 0.01 && d < 34) {
          const push = (34 - d) / 2;
          const nx = dx / d;
          const ny = dy / d;
          a.x -= nx * push; a.y -= ny * push;
          b.x += nx * push; b.y += ny * push;
          a.speed *= 0.985; b.speed *= 0.985;
        }
      }
    }

    const p = this.player();
    RaceAudio.update(Math.abs(p.speed) / MAX_SPEED, p.sliding);
    // Camera eases toward the player, looking slightly ahead of the car.
    const tx = p.x + Math.cos(p.angle) * 90;
    const ty = p.y + Math.sin(p.angle) * 90;
    this.camera.x += (tx - this.camera.x) * Math.min(1, dt * 4);
    this.camera.y += (ty - this.camera.y) * Math.min(1, dt * 4);

    if (p.finished && this.cars.every((c) => c.finished)) {
      this.state = 'finished';
      RaceAudio.stopEngine();
    }
  },

  /** AI: steer toward a point ahead on the centreline, brake for corners. */
  aiInput(car, dt) {
    const look = 26;
    const n = CENTRELINE.count;
    const targetIdx = (car.sample + look) % n;
    const tp = CENTRELINE.points[targetIdx];
    const want = Math.atan2(tp[1] - car.y, tp[0] - car.x);
    let diff = want - car.angle;
    while (diff > Math.PI) diff -= 2 * Math.PI;
    while (diff < -Math.PI) diff += 2 * Math.PI;
    const curve = curvatureAhead(car.sample, 40);
    const targetSpeed = MAX_SPEED * car.spec.skill * (curve > 0.55 ? 0.45 : curve > 0.25 ? 0.7 : 1.0);
    // Mild rubber-banding: a rival far behind the player gets a small push.
    const gap = this.player().totalDist - car.totalDist;
    const boost = gap > 500 ? 1.06 : gap < -500 ? 0.97 : 1.0;
    return {
      up: car.speed < targetSpeed * boost,
      down: car.speed > targetSpeed * boost * 1.05,
      left: diff < -0.04,
      right: diff > 0.04,
      brake: false,
    };
  },

  stepCar(car, dt, input) {
    const near = nearestSample(car.x, car.y, car.sample);
    car.sample = near.index;
    car.offTrack = near.dist > TRACK_HALF_WIDTH;
    const onRoad = !car.offTrack;

    const accel = onRoad ? 300 : 140;
    const top = (onRoad ? MAX_SPEED : MAX_SPEED * 0.45);
    if (input.up) car.speed += accel * dt;
    if (input.down) car.speed -= (car.speed > 0 ? 520 : 200) * dt;
    if (input.brake) car.speed -= 700 * dt;
    if (!input.up && !input.down) car.speed -= car.speed * 0.35 * dt; // drag
    if (car.offTrack) car.speed -= car.speed * 0.9 * dt; // grass drag
    car.speed = Math.max(-90, Math.min(top, car.speed));

    // Steering bites harder at speed, less when crawling; handbrake slides the rear.
    const steerAuthority = Math.min(1, Math.abs(car.speed) / 130) * (input.brake ? 1.7 : 1);
    const steerRate = 2.6 * steerAuthority;
    if (input.left) car.angle -= steerRate * dt * Math.sign(car.speed || 1);
    if (input.right) car.angle += steerRate * dt * Math.sign(car.speed || 1);
    car.sliding = input.brake && Math.abs(car.speed) > 120;

    const nx = car.x + Math.cos(car.angle) * car.speed * dt;
    const ny = car.y + Math.sin(car.angle) * car.speed * dt;
    car.x = nx;
    car.y = ny;

    // Boost pads: a burst of speed, then a short cooldown.
    car.boostCooldown = Math.max(0, car.boostCooldown - dt);
    car.boosting = Math.max(0, car.boosting - dt);
    if (car.boostCooldown <= 0) {
      for (const pad of BOOST_PADS) {
        const pp = CENTRELINE.points[pad];
        if (Math.hypot(car.x - pp[0], car.y - pp[1]) < 46) {
          car.speed = Math.min(car.speed + 190, MAX_SPEED * 1.3);
          car.boosting = 0.9;
          car.boostCooldown = 3;
          if (car.spec.isPlayer) {
            this.flash = 'BOOST!';
            setTimeout(() => { if (this.flash === 'BOOST!') this.flash = ''; }, 900);
          }
          break;
        }
      }
    }

    if (car.sliding && Math.random() < 0.7) {
      this.skidMarks.push({ x: car.x, y: car.y, a: car.angle, life: 1.6 });
      if (this.skidMarks.length > 220) this.skidMarks.shift();
    }
    for (const m of this.skidMarks) m.life -= dt;
    this.skidMarks = this.skidMarks.filter((m) => m.life > 0);

    // Lap progress: unwrap the sample distance so crossing the line is exact.
    const d = distanceAt(car.sample);
    const prev = car._prevDist ?? d;
    let delta = d - prev;
    if (delta > CENTRELINE.total / 2) delta -= CENTRELINE.total;
    if (delta < -CENTRELINE.total / 2) delta += CENTRELINE.total;
    car._prevDist = d;
    car.totalDist += delta;
    const lapFloat = car.totalDist / CENTRELINE.total;
    const lapNow = Math.floor(lapFloat) + 1;
    if (lapNow > car.lap && !car.finished) {
      const lapTime = this.time - car.lapStart;
      car.lastLap = lapTime;
      if (car.bestLap === null || lapTime < car.bestLap) car.bestLap = lapTime;
      car.lapStart = this.time;
      car.lap = lapNow;
      if (car.spec.isPlayer) {
        this.flash = lapNow > TOTAL_LAPS ? 'Finish!' : 'Lap ' + lapNow;
        setTimeout(() => { this.flash = ''; }, 1600);
      }
      if (lapNow > TOTAL_LAPS) {
        car.finished = true;
        car.finishTime = this.time;
      }
    }
  },

  /** 1st/2nd/3rd/4th by total distance covered. */
  positionOf(car) {
    const sorted = [...this.cars].sort((a, b) => b.totalDist - a.totalDist);
    return sorted.indexOf(car) + 1;
  },

  // ------------------------------------------------------------- drawing

  draw(ctx, viewW, viewH) {
    ctx.clearRect(0, 0, viewW, viewH);
    const camX = this.camera.x - viewW / 2;
    const camY = this.camera.y - viewH / 2;
    ctx.save();
    ctx.translate(-camX, -camY);
    this.drawGround(ctx);
    this.drawTrack(ctx);
    this.drawDecor(ctx);
    this.drawSkids(ctx);
    const drawOrder = [...this.cars].sort((a, b) => a.y - b.y);
    for (const car of drawOrder) this.drawCar(ctx, car);
    ctx.restore();
    this.drawSpeedLines(ctx, viewW, viewH);
  },

  drawGround(ctx) {
    ctx.fillStyle = '#3d6b2f';
    ctx.fillRect(this.camera.x - 900, this.camera.y - 600, 1800, 1200);
    // Mown grass stripes, alternating bands across the world.
    ctx.fillStyle = '#356128';
    for (let y = 0; y < WORLD.h; y += 120) {
      ctx.fillRect(0, y, WORLD.w, 60);
    }
    // Scattered trees outside the racing line.
    ctx.fillStyle = '#2c5222';
    for (const [tx, ty] of Race._trees) {
      ctx.beginPath();
      ctx.arc(tx, ty, 26, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#3a6b2c';
      ctx.beginPath();
      ctx.arc(tx - 6, ty - 6, 18, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#2c5222';
    }
  },

  drawTrack(ctx) {
    const pts = CENTRELINE.points;
    const n = pts.length;
    const path = () => {
      ctx.beginPath();
      ctx.moveTo(pts[0][0], pts[0][1]);
      for (let i = 1; i < n; i++) ctx.lineTo(pts[i][0], pts[i][1]);
      ctx.closePath();
    };
    // Asphalt.
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    path();
    ctx.strokeStyle = '#33363b';
    ctx.lineWidth = TRACK_HALF_WIDTH * 2;
    ctx.stroke();
    // Centre dashes.
    path();
    ctx.strokeStyle = 'rgba(244,239,230,0.5)';
    ctx.lineWidth = 4;
    ctx.setLineDash([26, 34]);
    ctx.stroke();
    ctx.setLineDash([]);
    // Red/white curbs on the outer edge, alternating segments.
    for (let i = 0; i < n; i += 8) {
      const a = pts[i];
      const b = pts[(i + 8) % n];
      const h = CENTRELINE.heading[i];
      const nx = Math.cos(h + Math.PI / 2);
      const ny = Math.sin(h + Math.PI / 2);
      const off = TRACK_HALF_WIDTH + 5;
      ctx.beginPath();
      ctx.moveTo(a[0] + nx * off, a[1] + ny * off);
      ctx.lineTo(b[0] + nx * off, b[1] + ny * off);
      ctx.strokeStyle = (Math.floor(i / 8) % 2 === 0) ? '#d8443c' : '#f4efe6';
      ctx.lineWidth = 10;
      ctx.stroke();
    }
    // Start/finish: a checkered line across the road at sample 0.
    const s0 = pts[0];
    const h0 = CENTRELINE.heading[0];
    ctx.save();
    ctx.translate(s0[0], s0[1]);
    ctx.rotate(h0);
    const cell = (TRACK_HALF_WIDTH * 2) / 8;
    for (let r = 0; r < 2; r++) {
      for (let c = 0; c < 8; c++) {
        ctx.fillStyle = (r + c) % 2 === 0 ? '#111' : '#f4efe6';
        ctx.fillRect(-TRACK_HALF_WIDTH + c * cell, -9 + r * 9, cell, 9);
      }
    }
    ctx.restore();
    // Boost pads: orange chevron strips across the road.
    for (const pad of BOOST_PADS) {
      const pp = CENTRELINE.points[pad];
      const hp = CENTRELINE.heading[pad];
      ctx.save();
      ctx.translate(pp[0], pp[1]);
      ctx.rotate(hp);
      ctx.strokeStyle = '#f2a541';
      ctx.lineWidth = 9;
      ctx.lineJoin = 'miter';
      for (let c = -1; c <= 1; c++) {
        const x0 = c * 26;
        ctx.beginPath();
        ctx.moveTo(x0 - 12, -TRACK_HALF_WIDTH + 14);
        ctx.lineTo(x0 + 12, 0);
        ctx.lineTo(x0 - 12, TRACK_HALF_WIDTH - 14);
        ctx.stroke();
      }
      ctx.restore();
    }
  },

  drawDecor(ctx) {
    // Grandstand: a long block with a roof and coloured seats, outside turn one.
    ctx.fillStyle = '#5a5148';
    ctx.fillRect(560, 120, 340, 60);
    ctx.fillStyle = '#8a2f2a';
    ctx.fillRect(560, 120, 340, 14);
    for (let i = 0; i < 16; i++) {
      ctx.fillStyle = ['#e8542f', '#f2a541', '#7ec850', '#2f7fe8'][i % 4];
      ctx.fillRect(570 + i * 20, 142, 12, 26);
    }
    // Tyre stacks marking the hairpin.
    ctx.fillStyle = '#1c1c1e';
    for (const [tx, ty] of [[1180, 420], [1210, 420], [1195, 395], [700, 1120], [730, 1120]]) {
      ctx.beginPath();
      ctx.arc(tx, ty, 12, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#555';
      ctx.lineWidth = 2;
      ctx.stroke();
    }
    // Pit building with a sign.
    ctx.fillStyle = '#6b6258';
    ctx.fillRect(980, 180, 150, 46);
    ctx.fillStyle = '#f4efe6';
    ctx.font = 'bold 20px "Trebuchet MS", sans-serif';
    ctx.fillText('PITS', 1022, 210);
  },

  drawSkids(ctx) {
    ctx.strokeStyle = 'rgba(20,20,20,0.5)';
    ctx.lineWidth = 5;
    for (const m of this.skidMarks) {
      ctx.globalAlpha = Math.min(1, m.life);
      ctx.beginPath();
      ctx.moveTo(m.x - Math.cos(m.a) * 8, m.y - Math.sin(m.a) * 8);
      ctx.lineTo(m.x + Math.cos(m.a) * 8, m.y + Math.sin(m.a) * 8);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  },

  drawCar(ctx, car) {
    ctx.save();
    ctx.translate(car.x, car.y);
    ctx.rotate(car.angle);
    // Boost glow while a pad is active.
    if (car.boosting > 0) {
      ctx.fillStyle = 'rgba(242,165,65,0.35)';
      ctx.beginPath();
      ctx.arc(-14, 0, 34, 0, Math.PI * 2);
      ctx.fill();
    }
    // Shadow.
    ctx.fillStyle = 'rgba(0,0,0,0.3)';
    ctx.fillRect(-24, -11, 50, 26);
    // Each body type has its own silhouette: open-wheel formula car, sleek
    // coupe, long pickup, short hatchback.
    const body = car.spec.body;
    ctx.fillStyle = car.spec.color;
    if (body === 'formula') {
      // Narrow nose, exposed wheels, wide rear wing.
      ctx.fillStyle = '#1c1c1e';
      for (const [wx, wy] of [[14, -13], [14, 13], [-14, -13], [-14, 13]]) {
        ctx.fillRect(wx - 4, wy - 5, 8, 10);
      }
      ctx.fillStyle = car.spec.color;
      roundRect(ctx, -20, -7, 42, 14, 6);
      ctx.fill();
      ctx.fillStyle = car.spec.accent;
      roundRect(ctx, -6, -5, 12, 10, 3);
      ctx.fill();
      ctx.fillStyle = '#20242a';
      ctx.fillRect(-24, -14, 4, 28); // rear wing
      ctx.fillRect(20, -11, 3, 22); // front wing
    } else if (body === 'pickup') {
      // Long body with an open bed at the back.
      roundRect(ctx, -26, -12, 52, 24, 6);
      ctx.fill();
      ctx.fillStyle = '#20242a';
      ctx.fillRect(-24, -10, 16, 20); // bed
      ctx.fillStyle = car.spec.accent;
      roundRect(ctx, 2, -9, 14, 18, 4);
      ctx.fill();
      ctx.fillStyle = '#20242a';
      ctx.fillRect(24, -10, 3, 20); // bumper
    } else if (body === 'hatch') {
      // Short, tall, rounded.
      roundRect(ctx, -18, -13, 36, 26, 10);
      ctx.fill();
      ctx.fillStyle = car.spec.accent;
      roundRect(ctx, -6, -10, 14, 20, 5);
      ctx.fill();
      ctx.fillStyle = '#20242a';
      ctx.fillRect(-18, -13, 4, 26);
    } else {
      // Coupe: long sleek body with a low cabin.
      roundRect(ctx, -24, -11, 48, 22, 9);
      ctx.fill();
      ctx.fillStyle = car.spec.accent;
      roundRect(ctx, -8, -8, 18, 16, 5);
      ctx.fill();
      ctx.fillStyle = '#20242a';
      ctx.fillRect(-24, -12, 4, 24); // spoiler
    }
    ctx.fillStyle = '#fff';
    ctx.font = 'bold 11px Arial, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(car.spec.isPlayer ? '1' : String(CARS.indexOf(car.spec) + 1), 0, 4);
    // Headlights.
    ctx.fillStyle = '#ffe9a8';
    const noseX = body === 'formula' ? 22 : body === 'pickup' ? 26 : body === 'hatch' ? 18 : 24;
    ctx.fillRect(noseX, -9, 3, 5);
    ctx.fillRect(noseX, 4, 3, 5);
    ctx.restore();
    // Name tag above rivals, kept off the road surface visually.
    if (!car.spec.isPlayer) {
      ctx.fillStyle = 'rgba(16,20,18,0.85)';
      ctx.font = 'bold 12px "Trebuchet MS", sans-serif';
      ctx.textAlign = 'center';
      const w = ctx.measureText(car.spec.name).width + 12;
      ctx.fillRect(car.x - w / 2, car.y - 34, w, 16);
      ctx.fillStyle = '#f4efe6';
      ctx.fillText(car.spec.name, car.x, car.y - 22);
    }
  },

  drawSpeedLines(ctx, viewW, viewH) {
    const p = this.player();
    const s = Math.abs(p.speed) / MAX_SPEED;
    if (s < 0.75 || this.state !== 'racing') return;
    ctx.strokeStyle = `rgba(244,239,230,${(s - 0.75) * 1.6})`;
    ctx.lineWidth = 2;
    for (let i = 0; i < 10; i++) {
      const edge = i % 2 === 0 ? 0 : viewW;
      const y = ((i * 97 + this.time * 400) % viewH);
      ctx.beginPath();
      ctx.moveTo(edge, y);
      ctx.lineTo(edge + (edge === 0 ? 60 : -60), y);
      ctx.stroke();
    }
  },

  drawMinimap(ctx) {
    const w = 220;
    const h = 150;
    ctx.clearRect(0, 0, w, h);
    const sx = w / WORLD.w;
    const sy = h / WORLD.h;
    ctx.strokeStyle = '#8a8f96';
    ctx.lineWidth = 5;
    ctx.lineJoin = 'round';
    ctx.beginPath();
    CENTRELINE.points.forEach((p, i) => {
      const x = p[0] * sx;
      const y = p[1] * sy;
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    });
    ctx.closePath();
    ctx.stroke();
    for (const car of this.cars) {
      ctx.fillStyle = car.spec.color;
      ctx.beginPath();
      ctx.arc(car.x * sx, car.y * sy, car.spec.isPlayer ? 5 : 4, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = 1;
      ctx.stroke();
    }
  },
};

// Tree positions, fixed so the world looks the same every run.
Race._trees = (() => {
  const spots = [];
  let seed = 42;
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  for (let i = 0; i < 90; i++) {
    const x = 60 + rnd() * (WORLD.w - 120);
    const y = 60 + rnd() * (WORLD.h - 120);
    const near = nearestSample(x, y, Math.floor(rnd() * CENTRELINE.count));
    if (near.dist > TRACK_HALF_WIDTH + 70) spots.push([x, y]);
  }
  return spots;
})();

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function formatTime(t) {
  if (t === null || t === undefined) return '--:--.-';
  const m = Math.floor(t / 60);
  const s = t - m * 60;
  return m + ':' + s.toFixed(1).padStart(4, '0');
}

function ordinal(n) {
  return n === 1 ? '1st' : n === 2 ? '2nd' : n === 3 ? '3rd' : n + 'th';
}
