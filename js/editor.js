// Editor de audio: elegís una parte de una voz (o de la canción) y la cortás.
// Trabaja sobre la grabación original, así los cortes se pueden deshacer y
// todo sigue en el tiempo de la canción.
import { fmt } from './playlist.js';
import { addSilence, cleanEdit } from './engine.js';

const $ = (s) => document.querySelector(s);
const BLOCK = 256;

export class Editor {
  /** hooks: setEdit(target, edit), split(take, raw), undo(), canUndo(), playMix(a, b), stopMix(), toast(msg) */
  constructor(eng, hooks) {
    this.eng = eng;
    this.h = hooks;
    this.dlg = $('#dlgEditor');
    this.c = $('#edOnda');
    this.g = this.c.getContext('2d');
    this.target = null;
    this.sel = null;     // [a, b] en segundos de la grabación original
    this.cursor = 0;
    this.view = [0, 1];
    this.solo = null;    // reproducción de esta voz sola
    this.drag = null;

    this.c.addEventListener('pointerdown', (e) => this.down(e));
    this.c.addEventListener('pointermove', (e) => this.move(e));
    this.c.addEventListener('pointerup', (e) => this.up(e));
    this.c.addEventListener('pointercancel', () => { this.drag = null; });
    this.c.addEventListener('wheel', (e) => {
      e.preventDefault();
      const r = this.xToRaw(e.offsetX);
      this.zoom(e.deltaY < 0 ? 1.4 : 1 / 1.4, r);
    }, { passive: false });

    $('#edZoomMas').addEventListener('click', () => this.zoom(2));
    $('#edZoomMenos').addEventListener('click', () => this.zoom(0.5));
    $('#edZoomSel').addEventListener('click', () => this.zoomToSel());
    $('#edScroll').addEventListener('input', (e) => {
      const span = this.view[1] - this.view[0];
      const v0 = (Number(e.target.value) / 1000) * Math.max(0, this.rawDur - span);
      this.view = [v0, v0 + span];
    });
    $('#edPlay').addEventListener('click', () => this.togglePlay());
    $('#edRecortar').addEventListener('click', () => this.keepSel());
    $('#edBorrar').addEventListener('click', () => this.eraseSel());
    $('#edDividir').addEventListener('click', () => this.split());
    $('#edDeshacer').addEventListener('click', async () => { this.stop(); await this.h.undo(); this.sel = null; this.reenganchar(); });
    $('#edGolpe').addEventListener('click', () => { if (this.sel) { this.stop(); this.h.golpe(this.target.take, this.sel[0], this.sel[1]); this.dlg.close(); } });
    $('#edOriginal').addEventListener('click', () => {
      this.stop();
      this.h.setEdit(this.target, cleanEdit(null));
      this.sel = null;
    });
    this.dlg.addEventListener('close', () => { if (!this.dlg.open) { this.stop(); this.target = null; } });
  }

  // ---------- datos ----------
  open(target) {
    this.target = target;
    this.refreshData();
    this.view = [0, this.rawDur];
    this.sel = null;
    this.cursor = this.edit().in;
    const isTake = target.kind === 'take';
    $('#edTitulo').textContent = isTake ? `Editar ${this.eng.voz(target.take.voz)?.name || 'la voz'}` : 'Editar la canción';
    $('#edDividir').hidden = $('#edGolpe').hidden = !isTake;
    $('#edSoloTxt').textContent = isTake ? 'Solo esta voz' : 'Solo la canción';
    $('#edAyuda').textContent = isTake
      ? 'Arrastrá sobre la onda para elegir una parte. Lo que borrás queda en silencio, así el resto sigue justo en el tiempo.'
      : 'Arrastrá sobre la onda para elegir una parte. Si dejás solo un pedazo, las voces se corren con la canción para seguir en el tiempo.';
    if (!this.dlg.open) this.dlg.showModal();
    const id = (this.loopId = (this.loopId || 0) + 1);
    const loop = () => { if (!this.target || id !== this.loopId) return; this.draw(); this.updateUI(); requestAnimationFrame(loop); };
    requestAnimationFrame(loop);
  }

  /** Después de deshacer, los clips son objetos nuevos: se busca el mismo por id. */
  reenganchar() {
    if (this.target?.kind === 'take') this.target = { kind: 'take', take: this.eng.clip(this.target.take.id) };
    this.refreshData();
    if (this.target) this.cursor = this.clampRaw(this.cursor);
  }

  refreshData() {
    const t = this.target;
    if (!t) return;
    if (t.kind === 'take') {
      if (!this.eng.takes.includes(t.take)) { this.target = null; this.dlg.close(); return; }
      this.chs = [t.take.raw];
      this.sr = t.take.sampleRate;
      this.color = this.eng.voz(t.take.voz)?.color || '#74dec6';
    } else {
      const raw = this.eng.track.raw;
      this.chs = [];
      for (let c = 0; c < raw.numberOfChannels; c++) this.chs.push(raw.getChannelData(c));
      this.sr = raw.sampleRate;
      this.color = '#35b8a0';
    }
    this.rawDur = this.chs[0].length / this.sr;
    if (this.peaksFor !== this.chs[0]) {
      // picos por bloques para dibujar rápido aunque la canción sea larga
      const n = Math.ceil(this.chs[0].length / BLOCK);
      const pk = new Float32Array(n);
      for (const ch of this.chs) {
        for (let i = 0; i < n; i++) {
          let m = pk[i];
          const a = i * BLOCK, b = Math.min(ch.length, a + BLOCK);
          for (let j = a; j < b; j++) { const v = Math.abs(ch[j]); if (v > m) m = v; }
          pk[i] = m;
        }
      }
      let mx = 0.0001;
      for (let i = 0; i < n; i++) if (pk[i] > mx) mx = pk[i];
      this.norm = 1 / mx;
      this.pk = pk;
      this.peaksFor = this.chs[0];
    }
  }

  edit() {
    return this.target.kind === 'take' ? this.target.take.edit : this.eng.track.edit;
  }
  outOf(e) { return e.out ?? this.rawDur; }
  /** Segundo de la grabación original → segundo de la canción. */
  toSong(r) {
    return this.target.kind === 'take' ? this.eng.origin(this.target.take) + r : r - this.eng.track.edit.in;
  }
  fromSong(s) {
    return this.target.kind === 'take' ? s - this.eng.origin(this.target.take) : s + this.eng.track.edit.in;
  }

  // ---------- vista ----------
  W() { return this.c.clientWidth; }
  rawToX(r) { return ((r - this.view[0]) / (this.view[1] - this.view[0])) * this.W(); }
  xToRaw(x) { return this.view[0] + (x / this.W()) * (this.view[1] - this.view[0]); }
  zoom(k, center) {
    const span = this.view[1] - this.view[0];
    const ns = Math.max(0.05, Math.min(this.rawDur, span / k));
    const c = center ?? (this.sel ? (this.sel[0] + this.sel[1]) / 2 : (this.view[0] + this.view[1]) / 2);
    const f = (c - this.view[0]) / span;
    let v0 = c - ns * f;
    v0 = Math.max(0, Math.min(this.rawDur - ns, v0));
    this.view = [v0, v0 + ns];
  }
  zoomToSel() {
    if (!this.sel) { this.view = [0, this.rawDur]; return; }
    const pad = (this.sel[1] - this.sel[0]) * 0.15 + 0.05;
    this.view = [Math.max(0, this.sel[0] - pad), Math.min(this.rawDur, this.sel[1] + pad)];
  }

  // ---------- gestos ----------
  down(e) {
    if (!this.target) return;
    this.c.setPointerCapture(e.pointerId);
    const r = this.clampRaw(this.xToRaw(e.offsetX));
    // agarrar un borde de la selección para ajustarlo
    if (this.sel) {
      const near = 12;
      if (Math.abs(this.rawToX(this.sel[0]) - e.offsetX) < near) { this.drag = { edge: 0 }; return; }
      if (Math.abs(this.rawToX(this.sel[1]) - e.offsetX) < near) { this.drag = { edge: 1 }; return; }
    }
    this.drag = { from: r, x: e.offsetX };
    this.sel = null;
    this.cursor = r;
  }
  move(e) {
    if (!this.drag || !this.target) return;
    const r = this.clampRaw(this.xToRaw(e.offsetX));
    if (this.drag.edge !== undefined) {
      const s = [...this.sel];
      s[this.drag.edge] = r;
      this.sel = [Math.min(s[0], s[1]), Math.max(s[0], s[1])];
      if (s[0] > s[1]) this.drag.edge = 1 - this.drag.edge;
      return;
    }
    if (Math.abs(e.offsetX - this.drag.x) > 4) this.sel = [Math.min(this.drag.from, r), Math.max(this.drag.from, r)];
  }
  up() { this.drag = null; }
  clampRaw(r) { const e = this.edit(); return Math.max(e.in, Math.min(this.outOf(e), r)); }

  // ---------- acciones ----------
  keepSel() {
    if (!this.sel) return;
    this.stop();
    const e = cleanEdit(this.edit());
    e.in = this.sel[0];
    e.out = this.sel[1];
    e.sil = e.sil.filter(([a, b]) => b > e.in && a < e.out);
    if (e.out - e.in < 0.05) { this.h.toast('Elegí una parte un poco más larga'); return; }
    this.h.setEdit(this.target, e);
    this.cursor = e.in;
    this.sel = null;
    this.zoomToSel();
  }
  eraseSel() {
    if (!this.sel) return;
    this.stop();
    const e = cleanEdit(this.edit());
    e.sil = addSilence(e.sil, this.sel[0], this.sel[1]);
    this.h.setEdit(this.target, e);
    this.sel = null;
  }
  split() {
    if (this.target.kind !== 'take') return;
    this.stop();
    this.h.split(this.target.take, this.cursor);
  }

  // ---------- escuchar ----------
  playing() { return !!this.solo || this.mixPlaying; }
  togglePlay() {
    if (this.playing()) { this.stop(); return; }
    const e = this.edit();
    const a = this.sel ? this.sel[0] : this.cursor;
    const b = this.sel ? this.sel[1] : this.outOf(e);
    if (b - a < 0.02) return;
    if ($('#edSolo').checked) {
      const ctx = this.eng.ctx;
      const src = ctx.createBufferSource();
      if (this.target.kind === 'take') {
        src.buffer = this.target.take.buffer;
        src.connect(this.eng.mz.tira('v' + this.target.take.voz).input);
        src.start(ctx.currentTime + 0.03, a - e.in, b - a);
      } else {
        src.buffer = this.eng.current || this.eng.track.buffer;
        src.connect(this.eng.mz.tira('song').input);
        src.start(ctx.currentTime + 0.03, a - e.in, b - a);
      }
      this.solo = { src, t0: ctx.currentTime + 0.03, a, b };
      src.onended = () => { if (this.solo && this.solo.src === src) this.solo = null; };
    } else {
      this.mixPlaying = true;
      this.mixRange = [a, b];
      this.h.playMix(this.toSong(a), this.toSong(b));
    }
  }
  stop() {
    if (this.solo) { try { this.solo.src.stop(); } catch { /* ya paró */ } this.solo = null; }
    if (this.mixPlaying) { this.mixPlaying = false; this.h.stopMix(); }
  }
  playheadRaw() {
    if (this.solo) {
      const ctx = this.eng.ctx;
      return this.solo.a + Math.max(0, ctx.currentTime - this.solo.t0 - this.eng.outLatency());
    }
    if (this.mixPlaying) {
      if (!this.eng.playing) { this.mixPlaying = false; return null; }
      return this.fromSong(this.eng.heardTime());
    }
    return null;
  }

  // ---------- dibujo ----------
  updateUI() {
    const e = this.edit();
    const out = this.outOf(e);
    let info;
    if (this.sel) {
      info = `Selección: ${fmt(this.toSong(this.sel[0]), true)} → ${fmt(this.toSong(this.sel[1]), true)} (${(this.sel[1] - this.sel[0]).toFixed(2)} s)`;
    } else {
      info = `Cursor en ${fmt(this.toSong(this.cursor), true)} · la ${this.target.kind === 'take' ? 'voz' : 'canción'} dura ${(out - e.in).toFixed(1)} s`;
    }
    const el = $('#edInfo');
    if (el.textContent !== info) el.textContent = info;
    $('#edRecortar').disabled = !this.sel;
    $('#edBorrar').disabled = $('#edGolpe').disabled = !this.sel;
    $('#edDividir').disabled = !(this.cursor > e.in + 0.05 && this.cursor < out - 0.05) || !!this.sel;
    $('#edDeshacer').disabled = !this.h.canUndo();
    $('#edOriginal').disabled = e.in === 0 && e.out == null && !e.sil.length;
    $('#edPlay').textContent = this.playing() ? '⏹ Parar' : (this.sel ? '▶ Escuchar la selección' : '▶ Escuchar desde el cursor');
    const span = this.view[1] - this.view[0];
    const sc = $('#edScroll');
    sc.disabled = span >= this.rawDur - 0.001;
    if (!sc.matches(':active')) sc.value = span >= this.rawDur ? 0 : Math.round((this.view[0] / (this.rawDur - span)) * 1000);
  }

  draw() {
    const c = this.c, g = this.g;
    const dpr = window.devicePixelRatio || 1;
    const W = c.clientWidth, H = c.clientHeight;
    if (c.width !== Math.round(W * dpr) || c.height !== Math.round(H * dpr)) { c.width = Math.round(W * dpr); c.height = Math.round(H * dpr); }
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, W, H);
    const e = this.edit(), out = this.outOf(e);
    const RUL = 20, mid = RUL + (H - RUL) / 2, amp = (H - RUL) / 2 - 6;

    // fondo y regla (en tiempo de la canción)
    g.fillStyle = '#effcf8'; g.fillRect(0, 0, W, H);
    g.fillStyle = '#dcf8f0'; g.fillRect(0, 0, W, RUL);
    const span = this.view[1] - this.view[0];
    const pxs = W / span;
    const step = [0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60].find((s) => s * pxs > 70) || 120;
    g.fillStyle = '#3d6b65';
    g.font = '700 11px Nunito, "Segoe UI", sans-serif';
    g.textBaseline = 'middle';
    const s0 = this.toSong(this.view[0]), s1 = this.toSong(this.view[1]);
    for (let s = Math.ceil(s0 / step) * step; s <= s1; s += step) {
      const x = Math.round(this.rawToX(this.fromSong(s))) + 0.5;
      g.fillRect(x, RUL - 6, 1, 6);
      g.fillText(step < 1 ? fmt(s, true) : fmt(s), x + 3, RUL / 2);
    }

    // onda: lo que queda en color, lo recortado en gris
    const spp = (span * this.sr) / W;
    for (let x = 0; x < W; x++) {
      const r = this.xToRaw(x);
      const i = Math.floor(r * this.sr);
      const j = Math.floor(this.xToRaw(x + 1) * this.sr);
      let m = 0;
      if (spp >= BLOCK) {
        for (let k = Math.floor(i / BLOCK); k <= Math.floor(j / BLOCK) && k < this.pk.length; k++) if (this.pk[k] > m) m = this.pk[k];
      } else {
        for (const ch of this.chs) for (let k = Math.max(0, i); k <= j && k < ch.length; k++) { const v = Math.abs(ch[k]); if (v > m) m = v; }
      }
      const h = Math.max(0.5, m * this.norm * amp);
      const kept = r >= e.in && r <= out && !e.sil.some(([a, b]) => r >= a && r <= b);
      g.fillStyle = kept ? this.color : 'rgba(61,107,101,.25)';
      g.fillRect(x, mid - h, 1, h * 2);
    }
    // tramos borrados: rayado
    g.save();
    g.strokeStyle = 'rgba(240,80,110,.45)';
    g.lineWidth = 1;
    for (const [a, b] of e.sil) {
      const x0 = this.rawToX(a), x1 = this.rawToX(b);
      if (x1 < 0 || x0 > W) continue;
      g.save(); g.beginPath(); g.rect(x0, RUL, x1 - x0, H - RUL); g.clip();
      g.beginPath();
      for (let x = x0 - H; x < x1; x += 9) { g.moveTo(x, H); g.lineTo(x + (H - RUL), RUL); }
      g.stroke();
      g.restore();
    }
    g.restore();
    // bordes de lo que queda
    g.fillStyle = '#12403b';
    for (const r of [e.in, out]) { const x = this.rawToX(r); if (x >= -2 && x <= W + 2) g.fillRect(x - 1, RUL, 2, H - RUL); }

    // selección
    if (this.sel) {
      const x0 = this.rawToX(this.sel[0]), x1 = this.rawToX(this.sel[1]);
      g.fillStyle = 'rgba(242,184,75,.32)';
      g.fillRect(x0, RUL, x1 - x0, H - RUL);
      g.fillStyle = '#f2b84b';
      for (const x of [x0, x1]) {
        g.fillRect(x - 1.5, RUL, 3, H - RUL);
        g.beginPath(); g.roundRect(x - 7, mid - 14, 14, 28, 6); g.fill();
        g.strokeStyle = '#12403b'; g.lineWidth = 2; g.stroke();
      }
    } else {
      const x = this.rawToX(this.cursor);
      g.fillStyle = '#12403b';
      g.fillRect(x - 1, RUL, 2, H - RUL);
      g.beginPath(); g.moveTo(x - 6, RUL); g.lineTo(x + 6, RUL); g.lineTo(x, RUL + 8); g.fill();
    }

    // cabezal mientras suena
    const ph = this.playheadRaw();
    if (ph != null) {
      const x = this.rawToX(ph);
      g.fillStyle = '#f0506e';
      g.fillRect(x - 1, 0, 2.5, H);
      if (this.solo && ph >= this.solo.b) this.solo = null;
    }
  }
}
