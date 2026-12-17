// Brote, pixel por pixel en una grilla de 32x32 (portado de dev/brote/src/Sprite.cs).
const N = 32, CX = 16, FOOT = 30;

const COL = {
  body: 0x35b8a0, light: 0x74dec6, shade: 0x23907f, belly: 0xeaf6da,
  line: 0x12403b, leaf: 0x9ad648, leafDark: 0x5e9e2a, foot: 0xf2b84b,
  white: 0xffffff, ink: 0x14282b, blush: 0xf58fa0, heart: 0xf0506e,
  note: 0xb58cff, alert: 0xffc93c,
};

const SHAPES = {
  normal: [6, 10, 12, 14, 14, 14, 14, 14, 14, 14, 12],
  squash: [8, 12, 16, 16, 16, 16, 16, 14],
  stretch: [6, 8, 10, 12, 12, 12, 12, 12, 12, 12, 12, 10, 8],
  breath: [8, 12, 14, 14, 14, 14, 14, 14, 14, 12],
  puddle: [8, 12, 16, 18, 18, 18, 16],
};

const MAPS = {
  heart: ['.#.#.', '#####', '#####', '.###.', '..#..'],
  note: ['..##', '..#.', '..#.', '###.', '##..'],
  bigZ: ['####', '..#.', '.#..', '####'],
  smallZ: ['###', '.#.', '###'],
  bang: ['##', '##', '##', '..', '##'],
};

const EMPTY = 0;
const SET = 0x1000000; // marca de pixel ocupado (para distinguir el negro)

/** Dibuja la grilla de Brote para una pose. Devuelve Int32Array N*N (0 = vacío). */
export function renderBrote(p) {
  const c = new Int32Array(N * N);
  const px = (x, y, col) => { if (x >= 0 && y >= 0 && x < N && y < N) c[y * N + x] = col | SET; };
  const clear = (x, y) => { if (x >= 0 && y >= 0 && x < N && y < N) c[y * N + x] = EMPTY; };
  const box = (x, y, w, h, col) => { for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) px(x + i, y + j, col); };

  const t = p.t || 0, clock = p.clock || 0, lv = p.level || 0;
  let shape = SHAPES.normal, lift = 0, legL = 0, legR = 0, legSpread = 0;
  let armL = 0, armR = 0, shift = 0, sway = 0, feet = true;
  let eyes = p.blink ? 'closed' : 'open';
  let mouth = 0; // 0 cerrada, 1 abierta, 2 bien abierta
  let faceX = Math.round(p.lookX || 0);
  let lookX = Math.sign(Math.round(p.lookX || 0)), lookY = Math.sign(Math.round(p.lookY || 0));
  const fr = (dt, n) => Math.floor(t / dt) % n;

  switch (p.state) {
    case 'idle':
      if (fr(0.55, 2) === 1) shape = SHAPES.breath;
      sway = Math.floor(clock / 0.9) % 3 - 1;
      break;
    case 'sleep':
      shape = Math.floor(t / 1.0) % 2 === 0 ? SHAPES.puddle : SHAPES.squash;
      lift = -2; feet = false; eyes = 'closed'; lookX = lookY = 0; faceX = 0; sway = 1;
      break;
    case 'wave':
      armR = fr(0.16, 2) === 0 ? 2 : 1;
      eyes = 'happy'; mouth = 1; faceX = 0; sway = fr(0.3, 2);
      break;
    case 'dance': {
      const f = fr(0.2, 4);
      shift = f === 0 ? -2 : f === 2 ? 2 : 0;
      lift = f % 2;
      shape = f % 2 ? SHAPES.normal : SHAPES.breath;
      armL = f === 0 ? 2 : 1; armR = f === 2 ? 2 : 1;
      legL = f === 2 ? 1 : 0; legR = f === 0 ? 1 : 0;
      eyes = 'happy'; sway = -Math.sign(shift); faceX = 0;
      break;
    }
    case 'startle':
      eyes = 'wide'; armL = armR = 1;
      if (t < 0.12) { lift = 2; legL = legR = 2; shape = SHAPES.stretch; }
      break;
    case 'happy':
      eyes = 'happy'; lift = fr(0.15, 2); armL = armR = 1; faceX = 0;
      sway = fr(0.15, 3) - 1;
      break;
    case 'sing': {
      // canta: la boca y los brazos siguen al nivel de la voz
      if (lv > 0.06) mouth = lv > 0.32 ? 2 : 1;
      if (lv > 0.4) eyes = 'happy';
      if (lv > 0.2 && fr(0.25, 2)) shape = SHAPES.breath;
      armL = armR = lv > 0.5 ? 2 : lv > 0.18 ? 1 : 0;
      lift = lv > 0.55 ? 1 : 0;
      sway = Math.floor(clock / 0.5) % 3 - 1;
      faceX = 0;
      break;
    }
  }

  const bottom = FOOT - 2 - lift;
  const top = bottom - shape.length + 1;
  const cx = CX + shift;
  const wMid = shape[shape.length >> 1];

  if (feet) {
    box(CX - 5 - legSpread, FOOT - 1 - legL, 4, 2, COL.foot);
    box(CX + 1 + legSpread, FOOT - 1 - legR, 4, 2, COL.foot);
  }

  for (let j = 0; j < shape.length; j++) {
    const w = shape[j], x0 = cx - (w >> 1), y = top + j;
    for (let i = 0; i < w; i++) {
      let col = COL.body;
      if (j >= shape.length - 2 || i >= w - 2) col = COL.shade;
      if (j >= 1 && j <= 2 && i >= 1 && i <= 3) col = COL.light;
      px(x0 + i, y, col);
    }
  }
  const bellyTop = top + shape.length - 4;
  box(cx - 3, bellyTop, 6, 1, COL.belly);
  box(cx - 4, bellyTop + 1, 8, 2, COL.belly);

  const arm = (x, y, side, mode) => {
    const a = side < 0 ? x - 2 : x + 1;
    if (mode === 0) box(side < 0 ? x - 1 : x + 1, y, 1, 3, COL.shade);
    else if (mode === 1) box(a, y, 2, 2, COL.body);
    else { box(side < 0 ? x - 1 : x + 1, y - 1, 1, 2, COL.body); box(a, y - 4, 2, 3, COL.body); }
  };
  arm(cx - (wMid >> 1), top + (shape.length >> 1), -1, armL);
  arm(cx + (wMid >> 1) - 1, top + (shape.length >> 1), 1, armR);

  // la hojita de la cabeza
  const lx = cx + sway;
  px(cx - 1, top - 1, COL.leafDark);
  px(lx - 1, top - 2, COL.leafDark);
  box(lx - 4, top - 4, 3, 2, COL.leaf);
  clear(lx - 4, top - 4); px(lx - 2, top - 3, COL.leafDark);
  box(lx, top - 5, 4, 2, COL.leaf);
  clear(lx + 3, top - 5); px(lx, top - 3, COL.leafDark); px(lx + 1, top - 4, COL.leafDark);

  // cara
  const ey = top + Math.max(2, (shape.length >> 1) - 3);
  const fx = cx + faceX;
  const eye = (x, y) => {
    if (eyes === 'closed') { box(x, y + 1, 3, 1, COL.ink); return; }
    if (eyes === 'happy') { px(x, y + 1, COL.ink); px(x + 1, y, COL.ink); px(x + 2, y + 1, COL.ink); return; }
    box(x, y, 3, 3, COL.white);
    if (eyes === 'wide') { px(x + 1, y + 1, COL.ink); return; }
    const ppx = x + (lookX > 0 ? 1 : 0), ppy = y + (lookY < 0 ? 0 : 1);
    box(ppx, ppy, 2, 2, COL.ink);
    px(ppx, ppy, COL.white);
  };
  eye(fx - 5, ey); eye(fx + 2, ey);
  px(fx - 6, ey + 3, COL.blush); px(fx + 5, ey + 3, COL.blush);
  if (mouth === 2) { box(fx - 1, ey + 3, 2, 3, COL.ink); px(fx - 1, ey + 5, COL.heart); px(fx, ey + 5, COL.heart); box(fx - 2, ey + 4, 1, 1, COL.ink); box(fx + 1, ey + 4, 1, 1, COL.ink); }
  else if (mouth === 1) box(fx - 1, ey + 3, 2, 2, COL.ink);
  else box(fx - 1, ey + 3, 2, 1, COL.ink);

  // contorno
  const o = c.slice();
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    if (c[y * N + x]) continue;
    const near = (x > 0 && c[y * N + x - 1]) || (x < N - 1 && c[y * N + x + 1]) ||
      (y > 0 && c[(y - 1) * N + x]) || (y < N - 1 && c[(y + 1) * N + x]);
    if (near) o[y * N + x] = COL.line | SET;
  }
  c.set(o);

  // extras
  const stamp = (m, x, y, col) => {
    for (let j = 0; j < m.length; j++) for (let i = 0; i < m[j].length; i++) if (m[j][i] === '#') px(x + i, y + j, col);
  };
  if (p.state === 'sleep') {
    const k = (t / 2.4) % 1;
    stamp(k < 0.5 ? MAPS.smallZ : MAPS.bigZ, 22 + Math.floor(k * 5), top - 2 - Math.floor(k * 10), COL.white);
  } else if (p.state === 'happy') {
    const k = (t / 1.1) % 1, k2 = (t / 1.1 + 0.5) % 1;
    stamp(MAPS.heart, 1 + Math.trunc(Math.sin(k * 6) * 1.5), 13 - Math.floor(k * 12), COL.heart);
    stamp(MAPS.heart, 25 + Math.trunc(Math.sin(k2 * 6) * 1.5), 13 - Math.floor(k2 * 12), COL.heart);
  } else if (p.state === 'dance' || (p.state === 'sing' && lv > 0.12)) {
    const k = (t / 1.2) % 1;
    stamp(MAPS.note, Math.floor(t / 1.2) % 2 === 0 ? 2 : 26, 13 - Math.floor(k * 10), COL.note);
  } else if (p.state === 'startle') {
    stamp(MAPS.bang, 15, Math.max(0, top - 12), COL.alert);
  }
  return c;
}

const off = document.createElement('canvas');
off.width = off.height = N;
const offCtx = off.getContext('2d');
const img = offCtx.createImageData(N, N);

/** Pinta a Brote en un canvas (escalado sin suavizar). */
export function drawBrote(g, pose, x = 0, y = 0, size = g.canvas.width) {
  const c = renderBrote(pose);
  const d = img.data;
  for (let i = 0; i < N * N; i++) {
    const v = c[i];
    if (!v) { d[i * 4 + 3] = 0; continue; }
    d[i * 4] = (v >> 16) & 255; d[i * 4 + 1] = (v >> 8) & 255; d[i * 4 + 2] = v & 255; d[i * 4 + 3] = 255;
  }
  offCtx.putImageData(img, 0, 0);
  g.imageSmoothingEnabled = false;
  g.drawImage(off, x, y, size, size);
}

/** Lleva el reloj, los parpadeos y el tiempo dentro de cada estado. */
export class BroteActor {
  constructor() { this.state = 'idle'; this.t = 0; this.clock = 0; this.blinkIn = 2; this.blinkT = 0; this.level = 0; }
  set(state) { if (state !== this.state) { this.state = state; this.t = 0; } }
  tick(dt, level = 0) {
    this.t += dt; this.clock += dt;
    this.level += (level - this.level) * Math.min(1, dt * 18);
    this.blinkIn -= dt;
    if (this.blinkIn <= 0) { this.blinkT = 0.13; this.blinkIn = 2 + Math.random() * 3; }
    if (this.blinkT > 0) this.blinkT -= dt;
  }
  pose() {
    return { state: this.state, t: this.t, clock: this.clock, blink: this.blinkT > 0, level: this.level, lookX: 0, lookY: 0 };
  }
  draw(g, x, y, size) {
    if (x === undefined) { g.clearRect(0, 0, g.canvas.width, g.canvas.height); drawBrote(g, this.pose()); }
    else drawBrote(g, this.pose(), x, y, size);
  }
}
