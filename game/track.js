// track.js — Sable Ridge Circuit: a closed loop defined by control points,
// sampled into a smooth centreline. Everything lap/progress related reads
// from this one module, so the race logic never guesses where the road is.
'use strict';

/** Control points of the ridge road, in world units (world is 2000 x 1400). */
const CONTROL_POINTS = [
  [330, 320], [720, 230], [1150, 270], [1560, 230], [1800, 430],
  [1740, 800], [1850, 1090], [1490, 1260], [1090, 1170], [800, 1300],
  [450, 1210], [230, 960], [260, 600],
];

const TRACK_HALF_WIDTH = 72;
const WORLD_W = 2000;
const WORLD_H = 1400;

/** One Catmull-Rom segment point. p0..p3 are [x, y], t in [0, 1]. */
function catmullRom(p0, p1, p2, p3, t) {
  const t2 = t * t;
  const t3 = t2 * t;
  return [
    0.5 * ((2 * p1[0]) + (-p0[0] + p2[0]) * t + (2 * p0[0] - 5 * p1[0] + 4 * p2[0] - p3[0]) * t2 + (-p0[0] + 3 * p1[0] - 3 * p2[0] + p3[0]) * t3),
    0.5 * ((2 * p1[1]) + (-p0[1] + p2[1]) * t + (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * t2 + (-p0[1] + 3 * p1[1] - 3 * p2[1] + p3[1]) * t3),
  ];
}

/** Build the sampled centreline: points, per-point heading, cumulative distance. */
function buildCentreline() {
  const pts = [];
  const n = CONTROL_POINTS.length;
  const PER_SEGMENT = 48;
  for (let i = 0; i < n; i++) {
    const p0 = CONTROL_POINTS[(i - 1 + n) % n];
    const p1 = CONTROL_POINTS[i];
    const p2 = CONTROL_POINTS[(i + 1) % n];
    const p3 = CONTROL_POINTS[(i + 2) % n];
    for (let s = 0; s < PER_SEGMENT; s++) {
      pts.push(catmullRom(p0, p1, p2, p3, s / PER_SEGMENT));
    }
  }
  const dist = [0];
  for (let i = 1; i < pts.length; i++) {
    dist.push(dist[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  }
  const total = dist[dist.length - 1] + Math.hypot(pts[0][0] - pts[pts.length - 1][0], pts[0][1] - pts[pts.length - 1][1]);
  const heading = pts.map((_, i) => {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    return Math.atan2(b[1] - a[1], b[0] - a[0]);
  });
  return { points: pts, dist, total, heading, count: pts.length };
}

const CENTRELINE = buildCentreline();

/**
 * Nearest centreline sample to (x, y), searching a window around a hint index
 * so the lookup stays cheap and never jumps across the track.
 */
function nearestSample(x, y, hint) {
  const n = CENTRELINE.count;
  const WINDOW = 60;
  let best = hint;
  let bestD = Infinity;
  for (let k = -WINDOW; k <= WINDOW; k++) {
    const i = (((hint + k) % n) + n) % n;
    const p = CENTRELINE.points[i];
    const d = (p[0] - x) * (p[0] - x) + (p[1] - y) * (p[1] - y);
    if (d < bestD) { bestD = d; best = i; }
  }
  return { index: best, dist: Math.sqrt(bestD) };
}

/** Distance along the track (0..total) at a sample index. */
function distanceAt(index) { return CENTRELINE.dist[index]; }

/** Start position for a grid slot: just behind the finish line, offset across the road. */
function gridSlot(slot) {
  const idx = CENTRELINE.count - 14 - Math.floor(slot / 2) * 16;
  const p = CENTRELINE.points[(((idx % CENTRELINE.count) + CENTRELINE.count) % CENTRELINE.count)];
  const h = CENTRELINE.heading[(((idx % CENTRELINE.count) + CENTRELINE.count) % CENTRELINE.count)];
  const across = (slot % 2 === 0 ? -34 : 34);
  const nx = Math.cos(h + Math.PI / 2) * across;
  const ny = Math.sin(h + Math.PI / 2) * across;
  return { x: p[0] + nx, y: p[1] + ny, angle: h, sample: ((idx % CENTRELINE.count) + CENTRELINE.count) % CENTRELINE.count };
}

/** Curvature ahead of a sample: used by the AI to brake for corners. */
function curvatureAhead(index, look) {
  const n = CENTRELINE.count;
  const a = CENTRELINE.heading[index];
  const b = CENTRELINE.heading[(index + look) % n];
  let d = b - a;
  while (d > Math.PI) d -= 2 * Math.PI;
  while (d < -Math.PI) d += 2 * Math.PI;
  return Math.abs(d);
}
