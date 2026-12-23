// Mezclador: una tira por canal (canción, cada voz, cada sonido) y el máster,
// con ecualizador, saturación, compresor, paneo, eco y reverb.
// La misma clase sirve para escuchar en vivo y para exportar.

export const FX0 = { corte: 0, graves: 0, medios: 0, agudos: 0, drive: 0, comp: 0, eco: 0, rev: 0 };
export const tiraNueva = (o = {}) => ({ vol: 1, pan: 0, mute: false, solo: false, fx: { ...FX0 }, auto: [], ...o });

export const PRESETS_FX = [
  ['Sin efectos', {}],
  ['Voz clara', { corte: 90, graves: -2, medios: 1, agudos: 3, comp: 0.4, rev: 0.12 }],
  ['Voz al frente', { corte: 110, graves: -3, medios: 3, agudos: 4, comp: 0.75, drive: 0.12, rev: 0.06 }],
  ['Coro de fondo', { corte: 180, graves: -6, medios: -2, agudos: 2, comp: 0.5, rev: 0.45 }],
  ['Catedral', { corte: 120, agudos: 1, comp: 0.3, rev: 0.9 }],
  ['Eco', { corte: 100, comp: 0.4, eco: 0.5, rev: 0.15 }],
  ['Teléfono', { corte: 500, graves: -18, medios: 8, agudos: -16, drive: 0.35, comp: 0.6 }],
  ['Rota', { corte: 80, medios: 3, drive: 0.85, comp: 0.6 }],
];

/** Sala: ruido que se apaga, un poco distinto en cada oído. */
function impulso(ctx) {
  const sr = ctx.sampleRate, n = Math.round(sr * 2.4), pre = Math.round(sr * 0.012);
  const b = ctx.createBuffer(2, n, sr);
  let seed = 1234;
  for (let c = 0; c < 2; c++) {
    const d = b.getChannelData(c);
    let lp = 0;
    for (let i = pre; i < n; i++) {
      seed = (seed * 16807) % 2147483647;
      const t = (i - pre) / sr;
      const k = 0.65 * Math.exp(-t * 1.6) + 0.12; // con el tiempo se va lo agudo
      lp += ((seed / 2147483647) * 2 - 1 - lp) * k;
      d[i] = lp * Math.exp(-t * 2.9);
    }
  }
  return b;
}

const curvas = new Map();
function curva(a) {
  const k = Math.round(a * 100);
  if (!curvas.has(k)) {
    const c = new Float32Array(2049), g = 1 + (k / 100) * 14, n = Math.tanh(g);
    for (let i = 0; i < c.length; i++) c[i] = Math.tanh(((i - 1024) / 1024) * g) / n;
    curvas.set(k, c);
  }
  return curvas.get(k);
}

class Tira {
  constructor(m, master) {
    const ctx = (this.ctx = m.ctx);
    this.m = m;
    this.master = master;
    this.input = ctx.createGain();
    this.input.channelCount = 2; this.input.channelCountMode = 'explicit';
    this.pan = ctx.createStereoPanner();
    this.pan.channelCount = 2; this.pan.channelCountMode = 'explicit';
    this.auto = ctx.createGain();
    this.vol = ctx.createGain();
    this.pan.connect(this.auto).connect(this.vol);
    if (master) {
      this.lim = new AudioWorkletNode(ctx, 'compresor', { outputChannelCount: [2] });
      this.vol.connect(this.lim).connect(m.out);
    } else {
      this.vol.connect(m.master.input);
    }
    if (m.live) {
      this.an = ctx.createAnalyser();
      this.an.fftSize = 1024;
      (this.lim || this.vol).connect(this.an);
      this.data = new Float32Array(1024);
    }
    this.nodos = {};
    this.cadena = null;
  }
  nodo(k) {
    if (this.nodos[k]) return this.nodos[k];
    const ctx = this.ctx;
    let n;
    if (k === 'drive') n = ctx.createWaveShaper();
    else if (k === 'comp') n = new AudioWorkletNode(ctx, 'compresor', { outputChannelCount: [2] });
    else {
      n = ctx.createBiquadFilter();
      const [type, f, q] = { corte: ['highpass', 80, 0.7], graves: ['lowshelf', 220, 0], medios: ['peaking', 1400, 0.8], agudos: ['highshelf', 4500, 0] }[k];
      n.type = type; n.frequency.value = f; if (q) n.Q.value = q;
    }
    return (this.nodos[k] = n);
  }
  /** Aplica el estado. Los efectos en cero ni siquiera se conectan. */
  set(st, audible) {
    const fx = st.fx, now = this.ctx.currentTime;
    const p = (param, v) => (this.m.live ? param.setTargetAtTime(v, now, 0.012) : (param.value = v));
    const act = ['corte', 'graves', 'medios', 'agudos', 'drive', 'comp'].filter((k) => fx[k]);
    const clave = act.join();
    if (clave !== this.cadena) {
      this.input.disconnect();
      for (const k in this.nodos) this.nodos[k].disconnect();
      let a = this.input;
      for (const k of act) { const n = this.nodo(k); a.connect(n); a = n; }
      a.connect(this.pan);
      this.cadena = clave;
    }
    if (fx.corte) this.nodos.corte.frequency.value = fx.corte;
    for (const k of ['graves', 'medios', 'agudos']) if (fx[k]) this.nodos[k].gain.value = fx[k];
    if (fx.drive) this.nodos.drive.curve = curva(fx.drive);
    if (fx.comp) {
      const q = (n, v) => { this.nodos.comp.parameters.get(n).value = v; };
      q('umbral', -10 - 22 * fx.comp); q('razon', 2 + 5 * fx.comp); q('ataque', 0.004); q('suelta', 0.12); q('extra', 9 * fx.comp);
    }
    p(this.pan.pan, st.pan);
    p(this.vol.gain, audible ? st.vol : 0);
    if (!this.master) {
      for (const k of ['eco', 'rev']) {
        if (fx[k] && !this['s' + k]) { this['s' + k] = this.ctx.createGain(); this['s' + k].gain.value = 0; this.vol.connect(this['s' + k]).connect(this.m[k]); }
        if (this['s' + k]) p(this['s' + k].gain, fx[k]);
      }
    }
  }
  nivel() {
    if (!this.an) return 0;
    this.an.getFloatTimeDomainData(this.data);
    let m = 0;
    for (let i = 0; i < this.data.length; i++) { const v = Math.abs(this.data[i]); if (v > m) m = v; }
    return m;
  }
  borrar() { for (const n of [this.input, this.pan, this.auto, this.vol, this.seco, this.srev, ...Object.values(this.nodos)]) if (n) n.disconnect(); }
}

export class Mezcla {
  /** out = a dónde va el máster; live = con medidores y cambios suaves. */
  constructor(ctx, out, live) {
    this.ctx = ctx; this.out = out; this.live = live;
    this.tiras = new Map();
    this.master = new Tira(this, true);
    // envíos compartidos
    this.rev = ctx.createConvolver();
    this.rev.buffer = impulso(ctx);
    const rv = ctx.createGain(); rv.gain.value = 0.9;
    this.rev.connect(rv).connect(this.master.input);
    this.eco = ctx.createDelay(3);
    const fb = ctx.createGain(), lp = ctx.createBiquadFilter();
    fb.gain.value = 0.38; lp.frequency.value = 3200;
    this.eco.connect(lp).connect(fb).connect(this.eco);
    lp.connect(this.master.input);
  }
  tira(id) {
    if (id === 'master') return this.master;
    if (!this.tiras.has(id)) this.tiras.set(id, new Tira(this, false));
    return this.tiras.get(id);
  }
  /** estados: Map id → estado de la tira (sin el máster). */
  sync(estados, master, bpm) {
    for (const [id, t] of this.tiras) if (!estados.has(id)) { t.borrar(); this.tiras.delete(id); }
    const solo = haySolo(estados);
    for (const [id, st] of estados) this.tira(id).set(st, seOye(st, solo));
    this.master.set(master, true);
    this.eco.delayTime.value = Math.min(2.9, (60 / bpm) * 0.75);
  }
}
export const haySolo = (estados) => [...estados.values()].some((s) => s.solo);
export const seOye = (st, solo) => !st.mute && (!solo || st.solo);
