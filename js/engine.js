// Motor de audio: pista, voces, reproducción sincronizada y grabación con
// compensación de desfase.
//
// Cómo se evita el desfase:
//  1. El micrófono se captura con un AudioWorklet que sabe el número de cuadro
//     exacto del reloj de audio: la voz empieza justo en el cuadro en que arrancó
//     la pista (precisión de una muestra, sin la "lotería" del MediaRecorder).
//  2. Se descuenta la latencia de ida y vuelta (salida + entrada), medida con la
//     calibración o estimada con lo que informa el navegador.
//  3. El video se alinea al audio comparando el sonido que graba la cámara con
//     el del worklet, así la imagen también cae justo.

import { Mezcla, tiraNueva, haySolo, seOye } from './fx.js';
import { golpe, nota, clic, nombreSonido } from './sonidos.js';
import { conSwing } from './ritmo.js';

export const COLORES = ['#f58fa0', '#f2b84b', '#9ad648', '#b58cff', '#7fd0ff', '#ff9f6b', '#74dec6', '#ffd84d', '#e58cff'];

const TAKE_MIMES = ['video/webm;codecs=vp8,opus', 'video/webm;codecs=vp9,opus', 'video/webm', 'video/mp4'];
export function pickMime(list) {
  if (typeof MediaRecorder === 'undefined') return '';
  const v = document.createElement('video');
  // que el navegador pueda grabarlo *y* reproducirlo (Safari graba mp4, Chrome webm)
  return list.find((m) => MediaRecorder.isTypeSupported(m) && v.canPlayType(m.split(';')[0]) !== '')
    || list.find((m) => MediaRecorder.isTypeSupported(m)) || '';
}

/** iPhone/iPad: que el modo silencio no apague la app y que el mic conviva con la música. */
export function setAudioSession(type) {
  try { if (navigator.audioSession) navigator.audioSession.type = type; } catch { /* no disponible */ }
}

export class Engine {
  constructor() {
    this.ctx = null;
    this.data = new Map();  // grabaciones: dataId → { pcm, sr, videoBlob, tonos }
    this.cacheClips = new Map();
    this.vaciar();
    this.playing = false;
    this.patMode = false;   // true = suena solo el patrón elegido
    this.metro = false;
    this.pos = 0;
    this.segs = [];
    this.golpes = new Map(); // últimos golpes de cada canal (para la imagen)
    this.stream = null; this.streamKey = '';
    this.capChunks = null; this.capLast = 0;
    this.rec = null;
    this.recording = false;
    this.worker = null; this.pitchJob = null;
    const l = parseFloat(localStorage.getItem('latencia'));
    this.latency = Number.isFinite(l) ? l : null;
    this.latencySource = localStorage.getItem('latenciaFuente') || '';
  }

  /** Proyecto en blanco. */
  vaciar() {
    this.track = null;      // { name, blob, raw, edit, buffer, cache, peaks }
    this.current = null;    // la canción con el tono elegido
    this.semis = 0;
    this.stSong = tiraNueva();
    this.stMaster = tiraNueva();
    this.voces = [];        // pistas: { id, name, color, st }
    this.takes = [];        // clips: pedazos de grabación sobre una pista
    this.canales = [];      // sonidos del ritmo: { id, name, color, src, st }
    this.patrones = [];     // { id, name, color, pasos, sw, f: { canal: [notas] } }
    this.pclips = [];       // patrones puestos en la canción: { id, p, b, l, d, mute }, en tiempos (d = desde dónde arranca el patrón)
    this.patSel = null;
    this.bpm = 120;
    this.off = 0;           // segundo donde cae el primer tiempo del compás 1
    this.loop = { on: false, a: 0, b: 0 };
    this.principal = null;  // id de la celda del centro
    this.nextId = 1;
    const p = this.nuevoPatron();
    for (const k of ['bombo', 'palmas', 'hat', 'caja']) this.nuevoCanal({ t: 'bat', k });
    this.patSel = p.id;
  }

  async init() {
    setAudioSession('playback');
    const ctx = (this.ctx = new AudioContext({ latencyHint: 'interactive' }));
    await Promise.all(['js/capture-worklet.js', 'js/fx-worklet.js'].map((m) => ctx.audioWorklet.addModule(m)));
    this.salida = ctx.createGain();
    this.salida.connect(ctx.destination);
    this.mz = new Mezcla(ctx, this.salida, true);
    this.syncMezcla();

    this.capNode = new AudioWorkletNode(ctx, 'captura', {
      numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1],
      channelCount: 1, channelCountMode: 'explicit', channelInterpretation: 'speakers',
    });
    const mute = ctx.createGain();
    mute.gain.value = 0;
    this.capNode.connect(mute).connect(ctx.destination);
    this.capNode.port.onmessage = (e) => {
      const { frame, data } = e.data;
      this.capLast = frame + data.length;
      if (this.capChunks) this.capChunks.push({ frame, data });
    };

    this.micAnalyser = ctx.createAnalyser();
    this.micAnalyser.fftSize = 1024;
    this.micData = new Float32Array(this.micAnalyser.fftSize);
    this.monitor = ctx.createGain();
    this.monitor.gain.value = 0;
    this.monitor.connect(ctx.destination);
    setInterval(() => this._bombear(), 25);
  }

  async resume() { if (this.ctx.state !== 'running') await this.ctx.resume(); }

  // ---------- latencia ----------
  estimateLatency() {
    const ctx = this.ctx;
    const out = (ctx.outputLatency || 0) + (ctx.baseLatency || 0);
    const at = this.stream && this.stream.getAudioTracks()[0];
    const s = at && at.getSettings ? at.getSettings() : {};
    const inp = typeof s.latency === 'number' && s.latency > 0 ? s.latency : 0.012;
    return out + inp + 128 / ctx.sampleRate;
  }
  get L() { return this.latency ?? this.estimateLatency(); }
  setLatency(v, source) {
    this.latency = v;
    this.latencySource = v == null ? '' : source;
    if (v == null) { localStorage.removeItem('latencia'); localStorage.removeItem('latenciaFuente'); }
    else { localStorage.setItem('latencia', String(v)); localStorage.setItem('latenciaFuente', source); }
  }
  outLatency() { return (this.ctx.outputLatency || 0) + (this.ctx.baseLatency || 0); }

  // ---------- entrada (micrófono / cámara) ----------
  async openInput({ video, micId, camId }) {
    const key = `${video ? 1 : 0}|${micId || ''}|${camId || ''}`;
    const alive = this.stream && this.stream.getTracks().every((t) => t.readyState === 'live');
    if (alive && key === this.streamKey) return this.stream;
    const audio = {
      echoCancellation: false, noiseSuppression: false, autoGainControl: false,
      channelCount: 1, latency: 0,
    };
    if (micId) audio.deviceId = { exact: micId };
    const vid = video ? { width: { ideal: 720 }, height: { ideal: 720 }, frameRate: { ideal: 30 }, facingMode: 'user' } : false;
    if (vid && camId) vid.deviceId = { exact: camId };
    if (this.stream) this.stream.getTracks().forEach((t) => t.stop());
    this.stream = null;
    setAudioSession('play-and-record');
    const stream = await navigator.mediaDevices.getUserMedia({ audio, video: vid });
    this.stream = stream;
    this.streamKey = key;
    if (this.micSrc) this.micSrc.disconnect();
    this.micSrc = this.ctx.createMediaStreamSource(new MediaStream(stream.getAudioTracks()));
    this.micSrc.connect(this.capNode);
    this.micSrc.connect(this.micAnalyser);
    this.micSrc.connect(this.monitor);
    return stream;
  }
  hasVideo() { return !!(this.stream && this.stream.getVideoTracks().length); }
  setMonitor(on) { this.monitor.gain.value = on ? 1 : 0; }
  micLevel() {
    if (!this.micSrc) return 0;
    this.micAnalyser.getFloatTimeDomainData(this.micData);
    let s = 0;
    for (let i = 0; i < this.micData.length; i++) s += this.micData[i] * this.micData[i];
    return Math.min(1, Math.sqrt(s / this.micData.length) * 5);
  }

  // ---------- captura exacta ----------
  beginCapture() { this.capChunks = []; }
  async endCapture(f0, f1) {
    const t = performance.now();
    while (this.capLast < f1 && performance.now() - t < 1500) await new Promise((r) => setTimeout(r, 20));
    const chunks = this.capChunks || [];
    this.capChunks = null;
    const out = new Float32Array(Math.max(0, f1 - f0));
    for (const { frame, data } of chunks) {
      const a = Math.max(frame, f0), b = Math.min(frame + data.length, f1);
      if (b > a) out.set(data.subarray(a - frame, b - frame), a - f0);
    }
    return out;
  }
  frameAt(t) { return Math.round(t * this.ctx.sampleRate); }

  // ---------- canción ----------
  // La canción original (raw) nunca se toca: los cortes son una "edición"
  // ({in, out, sil}) que se aplica encima y se puede deshacer.
  async loadTrack(blob, name, edit) {
    const ab = await blob.arrayBuffer();
    const raw = await this.ctx.decodeAudioData(ab);
    this.track = { name, blob, raw, edit: cleanEdit(edit) };
    this.rebuildTrack();
  }
  /** Vuelve a armar la canción editada (el cambio de tono se rehace aparte). */
  rebuildTrack() {
    const tr = this.track, raw = tr.raw;
    const chs = [];
    for (let c = 0; c < raw.numberOfChannels; c++) chs.push(raw.getChannelData(c));
    const out = renderEdit(chs, raw.sampleRate, tr.edit);
    const buffer = this.ctx.createBuffer(out.length, Math.max(1, out[0].length), raw.sampleRate);
    out.forEach((ch, c) => buffer.copyToChannel(ch, c));
    tr.buffer = buffer;
    tr.cache = new Map([[0, buffer]]);
    tr.peaks = peaks(buffer, 6000);
    this.current = this.semis === 0 ? buffer : null;
  }

  /** Cambia el tono de la canción. Rechaza con 'cancelado' si llega otro pedido. */
  async setSemitones(s, onProgress) {
    this.semis = s;
    if (!this.track) return;
    const track = this.track, src = track.buffer;
    const cached = track.cache.get(s);
    if (cached) { this.current = cached; return; }
    const channels = [];
    for (let c = 0; c < src.numberOfChannels; c++) channels.push(src.getChannelData(c).slice());
    const out = await this._tono(channels, s, onProgress);
    const buf = this.ctx.createBuffer(src.numberOfChannels, src.length, src.sampleRate);
    out.forEach((ch, c) => buf.copyToChannel(ch, c));
    track.cache.set(s, buf);
    if (this.semis === s) this.current = buf;
  }
  /** Sube o baja el tono sin cambiar la duración (en el worker; un pedido nuevo cancela al anterior). */
  _tono(channels, s, onProgress) {
    if (this.pitchJob) { this.worker.terminate(); this.worker = null; this.pitchJob.reject(new Error('cancelado')); }
    if (!this.worker) this.worker = new Worker('js/pitch-worker.js');
    const id = Math.random(), job = {};
    const p = new Promise((resolve, reject) => {
      job.reject = reject;
      this.worker.onmessage = (e) => {
        if (e.data.id !== id) return;
        if (e.data.done) resolve(e.data.channels);
        else if (onProgress) onProgress(e.data.progress);
      };
      this.worker.onerror = (e) => reject(new Error(e.message || 'falló el cambio de tono'));
      this.worker.postMessage({ id, ratio: 2 ** (s / 12), channels }, channels.map((c) => c.buffer));
    });
    this.pitchJob = job;
    return p.finally(() => { if (this.pitchJob === job) this.pitchJob = null; });
  }

  // ---------- pistas y clips ----------
  voz(id) { return this.voces.find((v) => v.id === id); }
  clip(id) { return this.takes.find((t) => t.id === id); }
  nuevaVoz(o = {}) {
    const n = this.voces.length;
    const v = { id: this.nextId++, name: `Voz ${n + 1}`, color: COLORES[n % COLORES.length], st: tiraNueva(), ...o };
    this.voces.push(v);
    return v;
  }
  /** Agrega un clip a una pista. La grabación (dataId) tiene que estar en this.data. */
  nuevoClip(o) {
    const t = {
      id: o.id ?? this.nextId++, voz: o.voz, dataId: o.dataId, edit: cleanEdit(o.edit),
      trackStart: o.trackStart, nudge: o.nudge || 0, latUsed: o.latUsed ?? null,
      videoOffset: o.videoOffset || 0, videoDuration: o.videoDuration || 0,
      gan: o.gan ?? 1, mute: !!o.mute, fi: o.fi || 0, fo: o.fo || 0, tono: o.tono || 0, semis: o.semis || 0,
    };
    this.nextId = Math.max(this.nextId, t.id + 1);
    this.rebuildTake(t);
    this.takes.push(t);
    return t;
  }
  borrarClip(id) { this.takes = this.takes.filter((t) => t.id !== id); }
  borrarVoz(id) {
    this.voces = this.voces.filter((v) => v.id !== id);
    this.takes = this.takes.filter((t) => t.voz !== id);
    if (this.principal === 'v' + id) this.principal = null;
  }
  /** Arma el audio del clip con sus cortes y su tono (los clips iguales lo comparten). */
  rebuildTake(t) {
    const d = this.data.get(t.dataId);
    t.raw = d.pcm; t.sampleRate = d.sr; t.videoBlob = d.videoBlob;
    const key = t.dataId + '|' + t.tono + '|' + JSON.stringify(t.edit);
    let c = this.cacheClips.get(key);
    if (!c) {
      const [pcm] = renderEdit([(t.tono && d.tonos.get(t.tono)) || d.pcm], d.sr, t.edit);
      const buffer = this.ctx.createBuffer(1, Math.max(1, pcm.length), d.sr);
      buffer.copyToChannel(pcm, 0);
      const env = envelope(pcm, d.sr);
      c = { buffer, env, luz: tramosConSonido(env) };
      if (this.cacheClips.size > 60) this.cacheClips.clear();
      this.cacheClips.set(key, c);
    }
    t.buffer = c.buffer; t.env = c.env; t.luz = c.luz;
    t.duration = t.buffer.duration;
  }
  /** Deja calculada una grabación en otro tono (para armonías). */
  async prepararTono(dataId, s, onProgress) {
    const d = this.data.get(dataId);
    if (!s || d.tonos.has(s)) return;
    const [out] = await this._tono([d.pcm.slice()], s, onProgress);
    d.tonos.set(s, out);
  }
  /** Dónde cae en la canción la muestra 0 de la grabación original. */
  origin(t) { return t.trackStart + t.nudge; }
  rawDuration(t) { return t.raw.length / t.sampleRate; }
  start(t) { return this.origin(t) + t.edit.in; }
  end(t) { return this.start(t) + t.duration; }
  videoStart(t) { return this.origin(t) + t.videoOffset; }
  /** Nivel (0..1) de un clip en un momento de la canción. */
  levelAt(t, time) {
    const i = Math.floor((time - this.start(t)) * 50);
    return i >= 0 && i < t.env.length ? t.env[i] : 0;
  }
  /** ¿Se escucha algo en ese momento? (para prender su celda) */
  suena(t, time) {
    const r = time - this.start(t);
    return r >= 0 && r <= t.duration && t.luz.some(([a, b]) => r >= a && r <= b);
  }

  duration() {
    let d = this.track ? this.track.buffer.duration : 0;
    for (const t of this.takes) d = Math.max(d, this.end(t));
    for (const c of this.pclips) d = Math.max(d, this.tOf(c.b + c.l));
    return d;
  }

  // ---------- tempo, patrones y canales ----------
  tOf(b) { return this.off + (b * 60) / this.bpm; }
  bOf(t) { return ((t - this.off) * this.bpm) / 60; }
  patron(id = this.patSel) { return this.patrones.find((p) => p.id === id); }
  canal(id) { return this.canales.find((c) => c.id === id); }
  patDur(p = this.patron()) { return p ? ((p.pasos / 4) * 60) / this.bpm : 0; }
  nuevoPatron(o = {}) {
    const n = this.patrones.length;
    const p = { id: this.nextId++, name: `Patrón ${n + 1}`, color: COLORES[(n + 4) % COLORES.length], pasos: 16, sw: 0, f: {}, ...o };
    this.patrones.push(p);
    return p;
  }
  nuevoCanal(src, o = {}) {
    const c = { id: this.nextId++, name: src.k ? nombreSonido(src.k) : 'Mi voz', color: COLORES[this.canales.length % COLORES.length], src, st: tiraNueva({ vol: 0.8 }), ...o };
    this.canales.push(c);
    return c;
  }
  borrarCanal(id) {
    this.canales = this.canales.filter((c) => c.id !== id);
    for (const p of this.patrones) delete p.f[id];
    if (this.principal === 'c' + id) this.principal = null;
  }
  borrarPatron(id) {
    this.patrones = this.patrones.filter((p) => p.id !== id);
    this.pclips = this.pclips.filter((c) => c.p !== id);
    if (!this.patrones.length) this.nuevoPatron();
    if (this.patSel === id) this.patSel = this.patrones[0].id;
  }
  /** El pedacito de grabación que dispara un canal hecho con tu voz. */
  bufferCanal(ch) {
    const d = this.data.get(ch.src.dataId);
    if (!d) return null;
    const key = 'c' + ch.src.dataId + '|' + ch.src.in + '|' + ch.src.out;
    let c = this.cacheClips.get(key);
    if (!c) {
      const [pcm] = renderEdit([d.pcm], d.sr, { in: ch.src.in, out: ch.src.out, sil: [] });
      const buffer = this.ctx.createBuffer(1, Math.max(1, pcm.length), d.sr);
      buffer.copyToChannel(pcm, 0);
      c = { buffer };
      this.cacheClips.set(key, c);
    }
    return c.buffer;
  }

  // ---------- mezcla ----------
  estados() {
    const m = new Map([['song', this.stSong]]);
    for (const v of this.voces) m.set('v' + v.id, v.st);
    for (const c of this.canales) m.set('c' + c.id, c.st);
    return m;
  }
  syncMezcla() { if (this.mz) this.mz.sync(this.estados(), this.stMaster, this.bpm); }
  /** Quiénes tienen celda en la pantalla; el primero es el principal. */
  unidades() {
    const us = [];
    for (const v of this.voces) {
      const clips = this.takes.filter((t) => t.voz === v.id && !t.mute);
      if (clips.length && !v.st.mute) us.push({ id: 'v' + v.id, voz: v, clips, name: v.name, color: v.color, st: v.st });
    }
    // los golpes con tu voz tienen celda si su patrón está puesto (o si es el que suena en PAT)
    const puesto = (p) => (this.patMode ? p.id === this.patSel : this.pclips.some((c) => c.p === p.id && !c.mute));
    for (const c of this.canales) {
      if (c.src.t === 'voz' && !c.st.mute && this.patrones.some((p) => p.f[c.id]?.length && puesto(p))) us.push({ id: 'c' + c.id, canal: c, name: c.name, color: c.color, st: c.st });
    }
    const i = us.findIndex((u) => u.id === this.principal);
    if (i > 0) us.unshift(us.splice(i, 1)[0]);
    return us;
  }
  oyentes() { const e = this.estados(), solo = haySolo(e); return (st) => seOye(st, solo); }

  // ---------- reproducción ----------
  // Un "segmento" une el reloj de audio con el tiempo de la canción. Cada vuelta
  // del bucle es un segmento nuevo, programado antes de que termine el anterior.
  _seg(wall) {
    for (let i = this.segs.length - 1; i >= 0; i--) if (wall >= this.segs[i].t0) return this.segs[i];
    return this.segs[0];
  }
  _en(wall) { const s = this._seg(wall); return s ? Math.max(s.p0, s.p0 + wall - s.t0) : this.pos; }
  time() { return this.playing ? this._en(this.ctx.currentTime) : this.pos; }
  /** Lo que se está escuchando ahora mismo (descuenta la latencia de salida). */
  heardTime() { return this.playing ? this._en(this.ctx.currentTime - this.outLatency()) : this.pos; }

  /** Programa la canción, los clips y la automatización entre `from` y `end`. */
  ponerClips(mz, from, when, end) {
    const ctx = mz.ctx, srcs = [];
    const poner = (buffer, dest, st, dur, forma) => {
      if (st + dur <= from || st >= end) return;
      const s = ctx.createBufferSource(), off = Math.max(0, from - st), t = when + Math.max(0, st - from);
      s.buffer = buffer;
      let g = null;
      if (forma) { g = ctx.createGain(); s.connect(g).connect(dest); rampas(g.gain, forma.pts, forma.val, Math.max(from, st), t, end); } else s.connect(dest);
      if (end < st + dur) s.start(t, off, Math.max(0, end - Math.max(from, st))); else s.start(t, off);
      srcs.push({ fin: t + dur - off, cortar: () => { try { s.stop(); } catch { /* ya paró */ } s.disconnect(); if (g) g.disconnect(); } });
    };
    if (this.track) { const b = this.current || this.track.buffer; poner(b, mz.tira('song').input, 0, b.duration); }
    for (const t of this.takes) {
      if (t.mute) continue;
      const st = this.start(t), en = this.end(t);
      const val = (x) => t.gan * Math.max(0, Math.min(1, t.fi ? (x - st) / t.fi : 1, t.fo ? (en - x) / t.fo : 1));
      const forma = t.fi || t.fo || t.gan !== 1 ? { val, pts: [st + t.fi, en - t.fo, en] } : null;
      poner(t.buffer, mz.tira('v' + t.voz).input, st, t.duration, forma);
    }
    for (const [id, st] of [...this.estados(), ['master', this.stMaster]]) {
      const p = mz.tira(id).auto.gain;
      p.cancelScheduledValues(when);
      if (!st.auto.length || this.patMode) { p.setValueAtTime(1, when); continue; }
      rampas(p, st.auto.map((a) => a.t), (x) => valorAuto(st.auto, x), from, when, end);
    }
    return srcs;
  }

  /** Notas de los patrones que caen en [a, b) segundos. */
  notasEntre(a, b) {
    const out = [], spb = 60 / this.bpm;
    const clips = this.patMode ? [{ p: this.patSel, b: 0, l: 1e9, d: 0 }] : this.pclips;
    const off = this.patMode ? 0 : this.off;
    for (const c of clips) {
      if (c.mute) continue;
      const p = this.patron(c.p);
      if (!p) continue;
      const largo = p.pasos / 4, d = c.d || 0, t0 = off + (c.b - d) * spb;
      const k0 = Math.max(0, Math.floor((a - t0) / spb / largo) - 1);
      for (let k = k0; k * largo < d + c.l && t0 + k * largo * spb < b; k++) {
        for (const id in p.f) {
          for (const n of p.f[id]) {
            const s = conSwing(n.s, p.sw);
            const pos = k * largo + s / 4;
            if (n.s >= p.pasos || pos < d - 1e-6 || pos >= d + c.l - 1e-6) continue;
            const t = t0 + pos * spb;
            if (t >= a - 1e-6 && t < b - 1e-6) out.push({ t, ch: Number(id), n, dur: (n.l / 4) * spb });
          }
        }
      }
    }
    return out.sort((x, y) => x.t - y.t);
  }
  /** Dispara una nota de un canal en el instante `when` del reloj de audio. */
  disparar(mz, id, when, n, dur) {
    const ch = this.canal(id);
    if (!ch) return null;
    const ctx = mz.ctx, dest = mz.tira('c' + id).input;
    let r, info = null;
    if (ch.src.t === 'syn') r = nota(ctx, dest, ch.src.k, when, n.p, n.v, dur);
    else {
      const buffer = ch.src.t === 'bat' ? golpe(ctx, ch.src.k) : this.bufferCanal(ch);
      if (!buffer) return null;
      const s = ctx.createBufferSource(), g = ctx.createGain();
      const rate = 2 ** ((n.p - 60) / 12);
      s.buffer = buffer; s.playbackRate.value = rate; g.gain.value = n.v;
      s.connect(g).connect(dest);
      s.start(when);
      s.onended = () => g.disconnect();
      r = { fin: when + buffer.duration / rate, cortar: (t) => { try { g.gain.setValueAtTime(n.v, t); g.gain.linearRampToValueAtTime(0, t + 0.006); s.stop(t + 0.008); } catch { /* ya paró */ } } };
      info = { w: when, dur: buffer.duration / rate, rate, v: n.v };
      if (ch.src.t === 'voz') { // cada golpe corta al anterior, como un sampler
        mz.ult = mz.ult || new Map();
        const u = mz.ult.get(id);
        if (u && when > u.when + 0.001 && u.r.fin > when) u.r.cortar(when);
        mz.ult.set(id, { when, r });
      }
    }
    if (info && mz.live) {
      if (!this.golpes.has(id)) this.golpes.set(id, []);
      const l = this.golpes.get(id);
      l.push(info);
      if (l.length > 64) l.splice(0, 32);
    }
    return r;
  }
  /** Último golpe de un canal que ya se escuchó: { hace, dur, rate, v }. */
  golpeEn(id, wall) {
    const l = this.golpes.get(id);
    if (!l) return null;
    for (let i = l.length - 1; i >= 0; i--) if (l[i].w <= wall) return { ...l[i], hace: wall - l[i].w };
    return null;
  }
  async probar(id, n = { p: 60, v: 0.8 }, dur = 0.35) {
    await this.resume();
    this.disparar(this.mz, id, this.ctx.currentTime + 0.005, n, dur);
  }

  _nuevoSeg(from, when) {
    const reg = this.region;
    const end = reg && from < reg.b - 0.01 ? reg.b : Infinity;
    const srcs = this.patMode ? [] : this.ponerClips(this.mz, from, when, end);
    if (this.patMode) this.ponerNeutro(when);
    this.segs.push({ t0: when, p0: from, end, hasta: from, srcs });
    if (this.segs.length > 4) this.segs.shift();
  }
  ponerNeutro(when) { for (const id of [...this.estados().keys(), 'master']) { const p = this.mz.tira(id).auto.gain; p.cancelScheduledValues(when); p.setValueAtTime(1, when); } }
  _start(from, when, conBucle) {
    this._stopSources();
    this.region = null;
    if (this.patMode) this.region = { a: 0, b: this.patDur() };
    else if (conBucle && this.loop.on && this.loop.b > this.loop.a + 0.1) this.region = { ...this.loop };
    if (this.patMode) from %= this.region.b;
    this.syncMezcla();
    this._nuevoSeg(from, when);
    this.playing = true;
    this._bombear();
  }
  /** Va programando las notas un poquito antes de que suenen, y las vueltas del bucle. */
  _bombear() {
    if (!this.playing) return;
    const now = this.ctx.currentTime, lim = now + (document.hidden ? 1.6 : 0.22);
    for (let g = 0; g < 200; g++) {
      const s = this.segs[this.segs.length - 1];
      if (s.end < Infinity && s.t0 + s.end - s.p0 < lim) {
        this._notas(s, s.end);
        if (this.patMode) this.region = { a: 0, b: this.patDur() };
        this._nuevoSeg(this.region.a, s.t0 + s.end - s.p0);
      } else { this._notas(s, Math.min(s.end, s.p0 + lim - s.t0)); break; }
    }
    for (const s of this.segs) s.srcs = s.srcs.filter((x) => x.fin > now);
  }
  _notas(s, hasta) {
    if (hasta <= s.hasta) return;
    for (const h of this.notasEntre(s.hasta, hasta)) {
      const r = this.disparar(this.mz, h.ch, s.t0 + h.t - s.p0, h.n, h.dur);
      if (r) s.srcs.push(r);
    }
    if (this.metro && !this.sinMetro) {
      const off = this.patMode ? 0 : this.off, spb = 60 / this.bpm;
      for (let b = Math.ceil((s.hasta - off) / spb - 1e-6); off + b * spb < hasta; b++) {
        const t = off + b * spb;
        if (t >= s.hasta - 1e-6) s.srcs.push(clic(this.ctx, this.ctx.destination, s.t0 + t - s.p0, ((b % 4) + 4) % 4 === 0));
      }
    }
    s.hasta = hasta;
  }
  _stopSources() {
    const now = this.ctx ? this.ctx.currentTime : 0;
    for (const s of this.segs) for (const x of s.srcs) x.cortar(now);
    this.segs = [];
    this.golpes.clear();
    if (this.mz) this.mz.ult = null;
  }
  play(from = this.pos) { this._start(from, this.ctx.currentTime + 0.05, true); }
  stop() {
    if (this.playing) this.pos = this.time();
    this._stopSources();
    this.playing = false;
  }
  restart() { if (this.playing && !this.recording) { const t = this.time(); this.stop(); this.play(t); } }

  /** Mezcla todo de una vez, sin tiempo real (para el WAV). */
  async mezclar() {
    const sr = this.ctx.sampleRate;
    const cola = [...this.estados().values()].some((s) => s.fx.rev || s.fx.eco) ? 2 : 0.25;
    const oc = new OfflineAudioContext(2, Math.ceil(Math.max(0.5, this.duration() + cola) * sr), sr);
    await oc.audioWorklet.addModule('js/fx-worklet.js');
    const mz = new Mezcla(oc, oc.destination, false), pm = this.patMode;
    this.patMode = false;
    try {
      mz.sync(this.estados(), this.stMaster, this.bpm);
      this.ponerClips(mz, 0, 0, Infinity);
      for (const h of this.notasEntre(0, this.duration())) this.disparar(mz, h.ch, Math.max(0, h.t), h.n, h.dur);
    } finally { this.patMode = pm; }
    return oc.startRendering();
  }

  // ---------- grabación ----------
  /** Prepara la grabación (arranca la cámara antes, para que esté caliente). */
  armRecording({ video }) {
    const rec = (this.rec = { recPos: this.pos, mr: null, chunks: [], vStartEst: null, T0: 0 });
    this.beginCapture();
    if (video && this.hasVideo() && typeof MediaRecorder !== 'undefined') {
      const mime = pickMime(TAKE_MIMES);
      const mr = new MediaRecorder(this.stream, mime ? { mimeType: mime, videoBitsPerSecond: 2_500_000 } : {});
      mr.ondataavailable = (e) => { if (e.data && e.data.size) rec.chunks.push(e.data); };
      mr.onstart = () => { rec.vStartEst = this.ctx.currentTime; };
      mr.start(1000);
      rec.mr = mr;
    }
  }
  startRecording() {
    const rec = this.rec;
    rec.T0 = this.ctx.currentTime + 0.12;
    this.patMode = false;
    this._start(rec.recPos, rec.T0, false);
    this.recording = true;
  }
  cancelRecording() {
    const rec = this.rec;
    if (!rec) return;
    if (rec.mr && rec.mr.state !== 'inactive') rec.mr.stop();
    this.capChunks = null;
    this.rec = null;
    this.recording = false;
    if (this.playing) { this._stopSources(); this.playing = false; }
    this.pos = rec.recPos;
  }

  /** Corta la grabación y devuelve los datos de la voz nueva (sin agregarla). */
  async stopRecording() {
    const rec = this.rec;
    const T1 = this.ctx.currentTime;
    this._stopSources();
    this.playing = false;
    this.recording = false;
    const sr = this.ctx.sampleRate;
    const pcm = await this.endCapture(this.frameAt(rec.T0), this.frameAt(T1));
    const L = this.L;
    const d = {
      id: this.nextId++,
      sampleRate: sr, pcm,
      trackStart: rec.recPos - L, latUsed: L, nudge: 0,
      semis: this.semis, volume: 1, muted: false,
    };
    if (rec.mr) {
      await new Promise((res) => { rec.mr.onstop = res; if (rec.mr.state !== 'inactive') rec.mr.stop(); else res(); });
      const blob = new Blob(rec.chunks, { type: rec.mr.mimeType || 'video/webm' });
      const est = (rec.vStartEst ?? rec.T0 - 0.2) - rec.T0;
      const D = await this.alignVideo(blob, pcm, est);
      d.videoBlob = blob;
      d.videoOffset = D;
      d.videoDuration = T1 - rec.T0 - D;
    }
    this.rec = null;
    this.pos = rec.recPos;
    return d;
  }

  /**
   * Encuentra en qué momento (relativo al inicio de la voz) empieza el video,
   * comparando la envolvente del audio de la cámara con la del worklet.
   */
  async alignVideo(blob, pcm, est) {
    try {
      const dec = await this.ctx.decodeAudioData(await blob.arrayBuffer());
      const sr = this.ctx.sampleRate;
      const ep = env1k(pcm, sr), ev = env1k(dec.getChannelData(0), dec.sampleRate);
      const a = 300, b = Math.min(ep.length, a + 12000);
      if (b - a < 800) return est;
      const center = Math.round(est * 1000);
      let best = center, bestR = -1;
      for (let lag = center - 600; lag <= center + 600; lag++) {
        // tiempo de video = tiempo de la voz - D  →  índice ev = i - lag
        let n = 0, sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0;
        for (let i = a; i < b; i += 2) {
          const j = i - lag;
          if (j < 0 || j >= ev.length) continue;
          const x = ep[i], y = ev[j];
          n++; sx += x; sy += y; sxx += x * x; syy += y * y; sxy += x * y;
        }
        if (n < 300) continue;
        const cov = sxy - (sx * sy) / n;
        const den = Math.sqrt((sxx - (sx * sx) / n) * (syy - (sy * sy) / n));
        const r = den > 0 ? cov / den : 0;
        if (r > bestR) { bestR = r; best = lag; }
      }
      return bestR > 0.3 ? best / 1000 : est;
    } catch {
      return est;
    }
  }

  // ---------- foto del proyecto (guardar y deshacer) ----------
  estado() {
    return JSON.parse(JSON.stringify({
      v: 2, nextId: this.nextId, semis: this.semis, bpm: this.bpm, off: this.off, loop: this.loop, principal: this.principal,
      track: this.track ? { name: this.track.name, edit: this.track.edit } : null,
      stSong: this.stSong, stMaster: this.stMaster,
      voces: this.voces, canales: this.canales, patrones: this.patrones.map((p) => ({ ...p, f: Object.fromEntries(Object.entries(p.f).filter(([, n]) => n.length)) })), pclips: this.pclips, patSel: this.patSel,
      takes: this.takes.map(({ raw, sampleRate, videoBlob, buffer, env, luz, duration, ...m }) => m),
    }));
  }
  /** Vuelve a un estado guardado. Las grabaciones ya tienen que estar en this.data. */
  async aplicar(s, onProgress) {
    s = JSON.parse(JSON.stringify(s));
    const cambioPista = this.track && s.track && JSON.stringify(this.track.edit) !== JSON.stringify(s.track.edit);
    for (const k of ['bpm', 'off', 'loop', 'principal', 'stSong', 'stMaster', 'voces', 'canales', 'patrones', 'pclips', 'patSel']) this[k] = s[k];
    this.nextId = Math.max(this.nextId, s.nextId);
    if (cambioPista) { this.track.edit = cleanEdit(s.track.edit); this.rebuildTrack(); }
    this.takes = [];
    for (const m of s.takes) {
      if (!this.data.has(m.dataId)) continue;
      if (m.tono) await this.prepararTono(m.dataId, m.tono, onProgress);
      this.nuevoClip(m);
    }
    if (s.semis !== this.semis || (this.track && !this.current)) await this.setSemitones(s.semis, onProgress);
    this.syncMezcla();
  }
  /** Guarda en memoria una grabación para que la usen los clips. */
  guardarData(dataId, pcm, sr, videoBlob) { this.data.set(dataId, { pcm, sr, videoBlob: videoBlob || null, tonos: new Map() }); }

  clear() {
    this.stop();
    this.data.clear();
    this.cacheClips.clear();
    this.vaciar();
    this.pos = 0;
    this.syncMezcla();
  }
}

/** Valor de una curva de volumen (puntos unidos con rectas) en un momento. */
export function valorAuto(auto, x) {
  if (!auto.length) return 1;
  if (x <= auto[0].t) return auto[0].v;
  for (let i = 1; i < auto.length; i++) {
    if (x < auto[i].t) { const a = auto[i - 1], b = auto[i]; return a.v + ((b.v - a.v) * (x - a.t)) / Math.max(1e-6, b.t - a.t); }
  }
  return auto[auto.length - 1].v;
}

/** Programa una curva hecha de rectas en un parámetro, entre from y end. */
function rampas(param, pts, val, from, when, end) {
  param.setValueAtTime(val(from), when);
  for (const p of pts) if (p > from && p < end) param.linearRampToValueAtTime(val(p), when + p - from);
  if (end < Infinity) param.linearRampToValueAtTime(val(end), when + end - from);
}

/** Tramos donde de verdad suena algo, con un poco de aire para que la imagen no titile. */
function tramosConSonido(env) {
  const out = [], U = 0.07, ANTES = 6, DESPUES = 17, UNIR = 14; // en cuadros de 20 ms
  for (let i = 0; i < env.length; i++) {
    if (env[i] < U) continue;
    const a = i - ANTES, b = i + DESPUES, u = out[out.length - 1];
    if (u && a <= u[1] + UNIR) u[1] = b; else out.push([a, b]);
  }
  return out.map(([a, b]) => [a / 50, b / 50]);
}

function peaks(buffer, n) {
  const out = new Float32Array(n);
  const len = buffer.length, step = Math.max(1, Math.floor(len / n));
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const d = buffer.getChannelData(c);
    for (let i = 0; i < n; i++) {
      let m = 0;
      const a = i * step, b = Math.min(len, a + step);
      for (let j = a; j < b; j += 4) { const v = Math.abs(d[j]); if (v > m) m = v; }
      if (m > out[i]) out[i] = m;
    }
  }
  let mx = 0.0001;
  for (let i = 0; i < n; i++) mx = Math.max(mx, out[i]);
  for (let i = 0; i < n; i++) out[i] /= mx;
  return out;
}

/** Nivel RMS a 50 Hz, normalizado para que lo más fuerte de la voz sea ~1. */
function envelope(pcm, sr) {
  const hop = Math.round(sr / 50);
  const n = Math.ceil(pcm.length / hop);
  const out = new Float32Array(n);
  let mx = 0;
  for (let i = 0; i < n; i++) {
    let s = 0;
    const a = i * hop, b = Math.min(pcm.length, a + hop);
    for (let j = a; j < b; j++) s += pcm[j] * pcm[j];
    out[i] = Math.sqrt(s / Math.max(1, b - a));
    if (out[i] > mx) mx = out[i];
  }
  const ref = Math.max(mx * 0.8, 0.02);
  for (let i = 0; i < n; i++) out[i] = Math.min(1, out[i] / ref);
  return out;
}

/** Envolvente a 1 kHz (promedio del valor absoluto cada 1 ms, comprimido). */
function env1k(x, sr) {
  const hop = sr / 1000;
  const n = Math.floor(x.length / hop);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let s = 0;
    const a = Math.floor(i * hop), b = Math.floor((i + 1) * hop);
    for (let j = a; j < b; j++) s += Math.abs(x[j]);
    out[i] = Math.sqrt(s / Math.max(1, b - a));
  }
  return out;
}

// ---------- ediciones ----------
export function cleanEdit(e) {
  return { in: e?.in || 0, out: e?.out ?? null, sil: (e?.sil || []).map(([a, b]) => [a, b]) };
}

/** Agrega un tramo borrado y junta los que se pisan. */
export function addSilence(list, a, b) {
  const all = [...list.map(([x, y]) => [x, y]), [a, b]].sort((p, q) => p[0] - q[0]);
  const out = [];
  for (const r of all) {
    const last = out[out.length - 1];
    if (last && r[0] <= last[1] + 0.001) last[1] = Math.max(last[1], r[1]);
    else out.push(r);
  }
  return out;
}

/** Aplica una edición: recorta entre in y out, deja en silencio los tramos borrados y suaviza los bordes. */
export function renderEdit(chs, sr, edit) {
  const n = chs[0].length;
  const a = Math.max(0, Math.min(n, Math.round(edit.in * sr)));
  const b = edit.out == null ? n : Math.max(a, Math.min(n, Math.round(edit.out * sr)));
  const F = Math.round(sr * 0.006); // 6 ms para que los cortes no hagan "clic"
  return chs.map((ch) => {
    const o = ch.slice(a, b);
    const L = o.length;
    const fadeIn = (i0) => { for (let i = 0; i < F && i0 + i < L; i++) o[i0 + i] *= i / F; };
    const fadeOut = (i1) => { for (let i = 0; i < F && i1 - i >= 0; i++) o[i1 - i] *= i / F; };
    if (a > 0) fadeIn(0);
    if (b < n) fadeOut(L - 1);
    for (const [s0, s1] of edit.sil) {
      const i0 = Math.max(0, Math.round(s0 * sr) - a), i1 = Math.min(L, Math.round(s1 * sr) - a);
      if (i1 <= 0 || i0 >= L || i1 <= i0) continue;
      o.fill(0, i0, i1);
      if (i0 > 0) fadeOut(i0 - 1);
      if (i1 < L) fadeIn(i1);
    }
    return o;
  });
}
