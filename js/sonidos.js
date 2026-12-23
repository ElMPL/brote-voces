// Sonidos propios (nada de samples ajenos): batería dibujada muestra por
// muestra e instrumentos con osciladores.

export const BATERIA = [
  ['bombo', 'Bombo'], ['caja', 'Caja'], ['palmas', 'Palmas'], ['hat', 'Hi-hat'], ['hatab', 'Hi-hat abierto'],
  ['aro', 'Aro'], ['tom', 'Tom'], ['conga', 'Conga'], ['cencerro', 'Cencerro'], ['guiro', 'Güiro'], ['shaker', 'Shaker'], ['platillo', 'Platillo'],
];
export const INSTRUMENTOS = [
  ['bajo', 'Bajo'], ['sub', 'Sub 808'], ['piano', 'Piano eléctrico'], ['organo', 'Órgano'], ['pad', 'Pad'], ['lead', 'Lead'], ['pluck', 'Pluck'],
];
export const nombreSonido = (k) => (BATERIA.find((b) => b[0] === k) || INSTRUMENTOS.find((b) => b[0] === k) || [k, k])[1];

const TAU = Math.PI * 2;
function hacer(k, sr) {
  let seed = 991;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return (seed / 2147483647) * 2 - 1; };
  const largo = { bombo: 0.45, caja: 0.28, palmas: 0.3, hat: 0.07, hatab: 0.36, aro: 0.06, tom: 0.4, conga: 0.3, cencerro: 0.35, guiro: 0.2, shaker: 0.12, platillo: 1.6 }[k];
  const n = Math.round(largo * sr), o = new Float32Array(n);
  // ruido agudo: diferencia de ruido blanco (tapa los graves)
  let r1 = 0, r2 = 0;
  const hp = () => { const w = rnd(), a = w - r1; r1 = w; const b = a - r2; r2 = a; return b * 0.4; };
  let ph = 0;
  const cuadrada = (f, t) => Math.sign(Math.sin(TAU * f * t));
  const metal = (t) => (cuadrada(2960, t) + cuadrada(4190, t) + cuadrada(5410, t) + cuadrada(6870, t)) * 0.12;
  let lp = 0;
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    let v = 0;
    switch (k) {
      case 'bombo': ph += (46 + 130 * Math.exp(-t * 38)) / sr; v = Math.sin(TAU * ph) * Math.exp(-t * 8.5) + rnd() * 0.25 * Math.exp(-t * 400); break;
      case 'caja': ph += (185 + 60 * Math.exp(-t * 60)) / sr; v = Math.sin(TAU * ph) * 0.55 * Math.exp(-t * 26) + (rnd() * 0.35 + hp() * 0.5) * Math.exp(-t * 17); break;
      case 'palmas': { let e = Math.exp(-Math.max(0, t - 0.03) * 20); if (t < 0.03) e = Math.exp(-(t % 0.01) * 260); lp += (rnd() - lp) * 0.35; v = (lp * 0.9 + hp() * 0.35) * e; break; }
      case 'hat': v = (hp() * 0.9 + metal(t)) * Math.exp(-t * 75) * 0.7; break;
      case 'hatab': v = (hp() * 0.9 + metal(t)) * Math.exp(-t * 11) * 0.6; break;
      case 'aro': v = (Math.sin(TAU * 1720 * t) * 0.7 + Math.sin(TAU * 530 * t) * 0.4) * Math.exp(-t * 95); break;
      case 'tom': ph += (110 + 60 * Math.exp(-t * 22)) / sr; v = Math.sin(TAU * ph) * Math.exp(-t * 9); break;
      case 'conga': ph += (215 + 35 * Math.exp(-t * 70)) / sr; v = Math.sin(TAU * ph) * Math.exp(-t * 15) * 0.9 + rnd() * 0.12 * Math.exp(-t * 150); break;
      case 'cencerro': v = (cuadrada(562, t) + cuadrada(845, t)) * 0.28 * (Math.exp(-t * 40) * 0.6 + Math.exp(-t * 11) * 0.5); break;
      case 'guiro': { const x = t * 95; v = hp() * 1.1 * Math.exp(-(x % 1) * 4) * Math.min(1, t * 30) * Math.exp(-Math.max(0, t - 0.13) * 40); break; }
      case 'shaker': v = hp() * Math.min(1, t * 45) * Math.exp(-Math.max(0, t - 0.025) * 38) * 0.8; break;
      case 'platillo': v = (hp() * 0.8 + metal(t) * 0.8) * Math.exp(-t * 2.8) * 0.7; break;
    }
    o[i] = v;
  }
  let m = 0;
  for (let i = 0; i < n; i++) m = Math.max(m, Math.abs(o[i]));
  const F = Math.round(sr * 0.004), nivel = { bombo: 0.85, caja: 0.6, palmas: 0.55, hat: 0.28, hatab: 0.28, aro: 0.4, tom: 0.6, conga: 0.5, cencerro: 0.3, guiro: 0.3, shaker: 0.25, platillo: 0.4 }[k];
  for (let i = 0; i < n; i++) o[i] *= (nivel / m) * Math.min(1, (n - i) / F);
  return o;
}

const golpes = new Map();
/** Buffer del golpe (se dibuja una vez por frecuencia de muestreo). */
export function golpe(ctx, k) {
  const id = k + ctx.sampleRate;
  if (!golpes.has(id)) {
    const d = hacer(k, ctx.sampleRate);
    const b = new AudioBuffer({ length: d.length, sampleRate: ctx.sampleRate, numberOfChannels: 1 });
    b.copyToChannel(d, 0);
    golpes.set(id, b);
  }
  return golpes.get(id);
}

export const hz = (p) => 440 * 2 ** ((p - 69) / 12);

// onda, desafinación y volumen de cada oscilador; filtro; envolvente (ataque, caída, sostén, soltar)
const SINTES = {
  bajo: { o: [['sawtooth', 0, 0.5, -12], ['square', 4, 0.25, -12]], lp: [900, 2.5, 0.18], e: [0.005, 0.2, 0.6, 0.08], g: 0.5 },
  sub: { o: [['sine', 0, 1, -24]], e: [0.003, 1.2, 0.35, 0.18], g: 0.85, caida: true },
  piano: { o: [['sine', 0, 0.7, 0], ['sine', 2, 0.25, 12], ['triangle', -3, 0.25, 0]], e: [0.004, 1.1, 0.12, 0.25], g: 0.4 },
  organo: { o: [['sine', 0, 0.5, 0], ['sine', 0, 0.3, 12], ['sine', 0, 0.2, 19], ['sine', 0, 0.12, 24]], e: [0.01, 0.1, 0.9, 0.07], g: 0.35 },
  pad: { o: [['sawtooth', -9, 0.3, 0], ['sawtooth', 9, 0.3, 0], ['triangle', 0, 0.3, -12]], lp: [1300, 0.8, 0], e: [0.28, 0.4, 0.8, 0.6], g: 0.28 },
  lead: { o: [['square', 0, 0.35, 0], ['sawtooth', 7, 0.35, 0]], lp: [3200, 1.5, 0.3], e: [0.006, 0.25, 0.7, 0.1], g: 0.26 },
  pluck: { o: [['triangle', 0, 0.6, 0], ['sawtooth', 5, 0.25, 0]], lp: [2600, 2, 0.12], e: [0.002, 0.28, 0, 0.1], g: 0.45 },
};

/** Toca una nota de un instrumento. Devuelve {fin, cortar(t)}. */
export function nota(ctx, out, k, when, p, v, dur) {
  const s = SINTES[k], [a, d, sus, r] = s.e;
  const amp = ctx.createGain(), g = amp.gain;
  const top = s.g * v, fin = when + Math.max(dur, a + 0.01), cola = fin + r;
  g.setValueAtTime(0, when);
  g.linearRampToValueAtTime(top, when + a);
  g.setTargetAtTime(top * sus, when + a, d / 3);
  g.setTargetAtTime(0, fin, r / 4);
  let entra = amp;
  if (s.lp) {
    const f = ctx.createBiquadFilter();
    f.Q.value = s.lp[1];
    const base = Math.min(12000, s.lp[0] * (0.6 + v * 0.6) * 2 ** ((p - 60) / 36));
    f.frequency.setValueAtTime(base * (s.lp[2] ? 3 : 1), when);
    if (s.lp[2]) f.frequency.setTargetAtTime(base, when, s.lp[2] / 2);
    f.connect(amp);
    entra = f;
  }
  const oscs = s.o.map(([type, det, gain, oct]) => {
    const o = ctx.createOscillator(), og = ctx.createGain();
    o.type = type; o.detune.value = det; og.gain.value = gain;
    const f = hz(p + oct);
    if (s.caida) { o.frequency.setValueAtTime(f * 2.4, when); o.frequency.exponentialRampToValueAtTime(f, when + 0.045); } else o.frequency.value = f;
    o.connect(og).connect(entra);
    o.start(when); o.stop(cola);
    return o;
  });
  amp.connect(out);
  oscs[0].onended = () => amp.disconnect();
  return { fin: cola, cortar: (t) => { try { g.cancelScheduledValues(t); g.setTargetAtTime(0, t, 0.008); oscs.forEach((o) => o.stop(t + 0.05)); } catch { /* ya terminó */ } } };
}

/** Clic del metrónomo. */
export function clic(ctx, out, when, fuerte) {
  const o = ctx.createOscillator(), g = ctx.createGain();
  o.frequency.value = fuerte ? 1568 : 1046;
  g.gain.setValueAtTime(fuerte ? 0.4 : 0.22, when);
  g.gain.exponentialRampToValueAtTime(0.001, when + 0.05);
  o.connect(g).connect(out);
  o.start(when); o.stop(when + 0.06);
  o.onended = () => g.disconnect();
  return { fin: when + 0.06, cortar: () => { try { o.stop(); } catch { /* ya paró */ } } };
}
