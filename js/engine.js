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
    this.track = null;      // { name, blob, buffer, cache: Map(semis → AudioBuffer), peaks }
    this.semis = 0;
    this.takes = [];
    this.nextId = 1;
    this.playing = false;
    this.pos = 0;
    this.t0 = 0; this.p0 = 0;
    this.sources = [];
    this.stream = null; this.streamKey = '';
    this.capChunks = null; this.capLast = 0;
    this.rec = null;
    this.recording = false;
    this.worker = null; this.pitchJob = null;
    const l = parseFloat(localStorage.getItem('latencia'));
    this.latency = Number.isFinite(l) ? l : null;
    this.latencySource = localStorage.getItem('latenciaFuente') || '';
  }

  async init() {
    setAudioSession('playback');
    const ctx = (this.ctx = new AudioContext({ latencyHint: 'interactive' }));
    await ctx.audioWorklet.addModule('js/capture-worklet.js');
    this.master = ctx.createGain();
    this.master.connect(ctx.destination);
    this.trackGain = ctx.createGain();
    this.trackGain.connect(this.master);
    this.takesBus = ctx.createGain();
    this.takesBus.connect(this.master);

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

  // ---------- pista ----------
  // La canción original (raw) nunca se toca: los cortes son una "edición"
  // ({in, out, sil}) que se aplica encima y se puede deshacer.
  async loadTrack(blob, name, edit) {
    const ab = await blob.arrayBuffer();
    const raw = await this.ctx.decodeAudioData(ab);
    this.track = { name, blob, raw, edit: cleanEdit(edit) };
    this.rebuildTrack();
    if (this.semis) await this.setSemitones(this.semis);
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
    tr.peaks = peaks(buffer, 2400);
    this.current = this.semis === 0 ? buffer : null;
  }

  /** Cambia el tono de la pista. Rechaza con 'cancelado' si llega otro pedido. */
  async setSemitones(s, onProgress) {
    this.semis = s;
    if (!this.track) return;
    const cached = this.track.cache.get(s);
    if (cached) { this.current = cached; return; }
    if (this.pitchJob) { this.worker.terminate(); this.worker = null; this.pitchJob.reject(new Error('cancelado')); }
    if (!this.worker) this.worker = new Worker('js/pitch-worker.js');
    const src = this.track.buffer;
    const id = Math.random();
    const channels = [];
    for (let c = 0; c < src.numberOfChannels; c++) channels.push(src.getChannelData(c).slice());
    const out = await new Promise((resolve, reject) => {
      this.pitchJob = { resolve, reject };
      this.worker.onmessage = (e) => {
        if (e.data.id !== id) return;
        if (e.data.done) resolve(e.data.channels);
        else if (onProgress) onProgress(e.data.progress);
      };
      this.worker.onerror = (e) => reject(e);
      this.worker.postMessage({ id, ratio: 2 ** (s / 12), channels }, channels.map((c) => c.buffer));
    }).finally(() => { this.pitchJob = null; });
    const buf = this.ctx.createBuffer(src.numberOfChannels, src.length, src.sampleRate);
    out.forEach((ch, c) => buf.copyToChannel(ch, c));
    const track = this.track;
    track.cache.set(s, buf);
    if (this.semis === s) this.current = buf;
  }

  // ---------- voces ----------
  /** Agrega una voz a partir de sus datos guardados. */
  addTake(d) {
    const gain = this.ctx.createGain();
    gain.connect(this.takesBus);
    const take = {
      id: d.id, name: d.name, color: d.color,
      sampleRate: d.sampleRate, raw: d.pcm, dataId: d.dataId ?? d.id, edit: cleanEdit(d.edit), gain,
      trackStart: d.trackStart, nudge: d.nudge || 0, latUsed: d.latUsed ?? null,
      videoBlob: d.videoBlob || null, videoOffset: d.videoOffset || 0, videoDuration: d.videoDuration || 0,
      volume: d.volume ?? 1, muted: !!d.muted, semis: d.semis || 0,
    };
    this.rebuildTake(take);
    this.takes.push(take);
    this.nextId = Math.max(this.nextId, take.id + 1);
    this.applyGain(take);
    return take;
  }
  removeTake(id) {
    const i = this.takes.findIndex((t) => t.id === id);
    if (i < 0) return;
    this.takes[i].gain.disconnect();
    this.takes.splice(i, 1);
  }
  /** Arma el audio de la voz con sus cortes aplicados. */
  rebuildTake(t) {
    const [pcm] = renderEdit([t.raw], t.sampleRate, t.edit);
    const buffer = this.ctx.createBuffer(1, Math.max(1, pcm.length), t.sampleRate);
    buffer.copyToChannel(pcm, 0);
    t.buffer = buffer;
    t.env = envelope(pcm, t.sampleRate);
    t.duration = buffer.duration;
  }
  applyGain(t) { t.gain.gain.value = t.muted ? 0 : t.volume; }
  /** Dónde cae en la canción la muestra 0 de la grabación original. */
  origin(t) { return t.trackStart + t.nudge; }
  rawDuration(t) { return t.raw.length / t.sampleRate; }
  start(t) { return this.origin(t) + t.edit.in; }
  end(t) { return this.start(t) + t.duration; }
  videoStart(t) { return this.origin(t) + t.videoOffset; }
  /** ¿Esa parte de la voz fue borrada? */
  silentAt(t, time) {
    const r = time - this.origin(t);
    return t.edit.sil.some(([a, b]) => r >= a && r <= b);
  }
  /** Nivel (0..1) de una voz en un momento de la canción. */
  levelAt(t, time) {
    const i = Math.floor((time - this.start(t)) * 50);
    return i >= 0 && i < t.env.length ? t.env[i] : 0;
  }

  duration() {
    let d = this.track ? this.track.buffer.duration : 0;
    for (const t of this.takes) d = Math.max(d, this.end(t));
    return d;
  }

  // ---------- reproducción ----------
  time() { return this.playing ? Math.max(this.p0, this.p0 + (this.ctx.currentTime - this.t0)) : this.pos; }
  /** Lo que se está escuchando ahora mismo (descuenta la latencia de salida). */
  heardTime() { return this.playing ? Math.max(this.p0, this.time() - this.outLatency()) : this.pos; }

  _start(from, when) {
    this._stopSources();
    const ctx = this.ctx;
    const srcs = [];
    if (this.track) {
      const b = this.current || this.track.buffer;
      if (from < b.duration) {
        const s = ctx.createBufferSource();
        s.buffer = b;
        s.connect(this.trackGain);
        s.start(when, Math.max(0, from));
        srcs.push(s);
      }
    }
    for (const t of this.takes) {
      const st = this.start(t);
      if (st + t.duration <= from) continue;
      const s = ctx.createBufferSource();
      s.buffer = t.buffer;
      s.connect(t.gain);
      const off = from - st;
      if (off >= 0) s.start(when, off);
      else s.start(when - off, 0);
      srcs.push(s);
    }
    this.sources = srcs;
    this.t0 = when;
    this.p0 = from;
    this.playing = true;
  }
  _stopSources() {
    for (const s of this.sources) { try { s.stop(); } catch { /* ya paró */ } s.disconnect(); }
    this.sources = [];
  }
  play(from = this.pos) { this._start(from, this.ctx.currentTime + 0.05); }
  stop() {
    if (this.playing) this.pos = this.time();
    this._stopSources();
    this.playing = false;
  }
  restart() { if (this.playing) { const t = this.time(); this.stop(); this.play(t); } }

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
    this._start(rec.recPos, rec.T0);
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

  clear() {
    this.stop();
    for (const t of this.takes) t.gain.disconnect();
    this.takes = [];
    this.track = null;
    this.current = null;
    this.semis = 0;
    this.pos = 0;
    this.nextId = 1;
  }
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
