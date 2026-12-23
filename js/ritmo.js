// Matemática musical: ritmos de arranque, escalas, swing y detección de tempo.

const paso = (s) => [...s.replace(/\s/g, '')].map((c, i) => (c === '.' ? null : { s: i, l: 1, p: 60, v: c === 'x' ? 0.8 : c === 'X' ? 1 : 0.45 })).filter(Boolean);
export const RITMOS = [
  { n: 'Reggaetón', bpm: 94, sw: 0, r: { bombo: 'X...X...X...X...', caja: '...x..x....x..x.', hat: 'x.o.x.o.x.o.x.o.' } },
  { n: 'Cumbia', bpm: 92, sw: 0, r: { bombo: 'X.......X.......', guiro: 'X..xo..xX..xo..x', conga: '..x...xx..x...xx', cencerro: 'x...x...x...x...' } },
  { n: 'Trap', bpm: 140, sw: 0, r: { bombo: 'X.....x...X.....', palmas: '........X.......', hat: 'x.x.xxx.x.x.xoxo', hatab: '..............x.' } },
  { n: 'Boom bap', bpm: 90, sw: 0.35, r: { bombo: 'X......xX.x.....', caja: '....X.......X..o', hat: 'x.x.x.x.x.x.x.x.' } },
  { n: 'House', bpm: 124, sw: 0, r: { bombo: 'X...X...X...X...', palmas: '....X.......X...', hatab: '..x...x...x...x.', shaker: 'xoxoxoxoxoxoxoxo' } },
  { n: 'Rock', bpm: 118, sw: 0, r: { bombo: 'X.....x.X.......', caja: '....X.......X...', hat: 'x.x.x.x.x.x.x.x.' } },
  { n: 'Funk', bpm: 104, sw: 0.15, r: { bombo: 'X.x....x..x..x..', caja: '....X..o.o..X..o', hat: 'xxxxxxxxxxxxxxxx' } },
  { n: 'Balada', bpm: 76, sw: 0, r: { bombo: 'X.........x.....', aro: '....x.......x...', shaker: 'x.o.x.o.x.o.x.o.' } },
];
export const filasDeRitmo = (r) => Object.fromEntries(Object.entries(r.r).map(([k, s]) => [k, paso(s)]));

export const ESCALAS = {
  '': null, mayor: [0, 2, 4, 5, 7, 9, 11], menor: [0, 2, 3, 5, 7, 8, 10], 'pentatónica mayor': [0, 2, 4, 7, 9],
  'pentatónica menor': [0, 3, 5, 7, 10], blues: [0, 3, 5, 6, 7, 10], 'menor armónica': [0, 2, 3, 5, 7, 8, 11], dórica: [0, 2, 3, 5, 7, 9, 10],
};
export const NOTAS = ['Do', 'Do♯', 'Re', 'Re♯', 'Mi', 'Fa', 'Fa♯', 'Sol', 'Sol♯', 'La', 'La♯', 'Si'];
export const nombreNota = (p) => NOTAS[((p % 12) + 12) % 12] + (Math.floor(p / 12) - 1);
export const ACORDES = { '': [0], mayor: [0, 4, 7], menor: [0, 3, 7], 'séptima': [0, 4, 7, 10], 'mayor 7': [0, 4, 7, 11], 'menor 7': [0, 3, 7, 10], quinta: [0, 7], sus4: [0, 5, 7] };
export function enEscala(p, raiz, esc) { const e = ESCALAS[esc]; return !e || e.includes((((p - raiz) % 12) + 12) % 12); }
export function aEscala(p, raiz, esc) {
  for (let d = 0; d < 7; d++) { if (enEscala(p - d, raiz, esc)) return p - d; if (enEscala(p + d, raiz, esc)) return p + d; }
  return p;
}

/** Corre los pasos impares (semicorcheas) para dar swing. En pasos. */
export const conSwing = (s, sw) => (Math.floor(s + 1e-6) % 2 === 1 ? s + sw * 0.66 : s);

/**
 * Tempo y primer golpe de una canción: se miran los ataques (subidas de energía)
 * y se busca la frecuencia que mejor los explica.
 */
export function detectarTempo(chs, sr) {
  const hop = 256, fr = sr / hop, ch = chs[0], ch2 = chs[1] || chs[0];
  const n = Math.floor(Math.min(ch.length, sr * 150) / hop);
  if (n < fr * 4) return null;
  const flujo = new Float32Array(n);
  let lp = 0, pa = 0, pb = 0;
  const k = 1 - Math.exp((-TAU2 * 160) / sr);
  for (let i = 0; i < n; i++) {
    let grave = 0, agudo = 0, ult = 0;
    for (let j = i * hop; j < (i + 1) * hop; j++) {
      const x = (ch[j] + ch2[j]) * 0.5;
      lp += (x - lp) * k;
      grave += lp * lp;
      const h = x - ult; ult = x;
      if (j > i * hop) agudo += h * h;
    }
    const a = Math.log(1e-5 + grave / hop), b = Math.log(1e-6 + agudo / hop);
    if (i) flujo[i] = Math.max(0, a - pa) + Math.max(0, b - pb);
    pa = a; pb = b;
  }
  // se resta el promedio local para que no manden las partes fuertes
  const W = Math.round(fr * 0.6);
  let suma = 0;
  const f = new Float32Array(n);
  for (let i = 0; i < n + W; i++) {
    if (i < n) suma += flujo[i];
    if (i >= 2 * W) suma -= flujo[i - 2 * W];
    const c = i - W;
    if (c >= 0 && c < n) f[c] = Math.max(0, flujo[c] - suma / Math.min(2 * W, i + 1));
  }
  let tot = 0;
  for (let i = 0; i < n; i++) tot += f[i];
  if (tot < 1) return null;
  const F = (hz) => {
    const w = (TAU2 * hz) / fr;
    let re = 0, im = 0;
    for (let i = 0; i < n; i++) if (f[i]) { re += f[i] * Math.cos(w * i); im += f[i] * Math.sin(w * i); }
    return [Math.hypot(re, im) / tot, Math.atan2(im, re)];
  };
  const pts = (bpm) => {
    const b = bpm / 60;
    const prior = Math.exp(-0.5 * (Math.log2(bpm / 112) / 0.55) ** 2);
    return (F(b)[0] + 0.6 * F(b * 2)[0] + 0.35 * F(b * 4)[0]) * prior;
  };
  let mejor = 0, bpm = 120;
  const paso1 = Math.max(0.15, (60 * fr) / n / 3);
  for (let t = 65; t <= 180; t += paso1) { const s = pts(t); if (s > mejor) { mejor = s; bpm = t; } }
  for (let d = paso1 / 2; d > 0.004; d /= 2) for (const t of [bpm - d, bpm + d]) { const s = pts(t); if (s > mejor) { mejor = s; bpm = t; } }
  const red = Math.round(bpm);
  if (Math.abs(red - bpm) < 0.25 && pts(red) > mejor * 0.97) bpm = red;
  bpm = Math.round(bpm * 100) / 100;
  // fase: dónde cae el primer golpe (el pico del flujo llega medio bloque tarde)
  const per = 60 / bpm, dientes = (fase) => {
    let s = 0;
    for (let t = fase; t < n / fr; t += per) { const i = Math.round(t * fr); s += (f[i] || 0) + 0.5 * ((f[i - 1] || 0) + (f[i + 1] || 0)); }
    return s;
  };
  let mf = 0, ms = -1;
  for (let x = 0; x < per; x += 0.004) { const s = dientes(x); if (s > ms) { ms = s; mf = x; } }
  return { bpm, off: Math.max(0, mf), conf: mejor };
}
const TAU2 = Math.PI * 2;
