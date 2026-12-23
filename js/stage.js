// La pantalla: un rectángulo negro repartido en celdas. Cuando una voz se
// escucha se prende su celda con su video; cuando se calla, vuelve a negro.
import { celdas } from './layout.js';
import { BroteActor, drawBrote } from './brote.js';

export const FORMATOS = { vertical: [1080, 1920], cuadrado: [1080, 1080], horizontal: [1920, 1080] };
const FPS = 15, MAX_GOLPE = 3; // los videos que se disparan como golpes se guardan en cuadros sueltos

export class Stage {
  constructor(eng, { root, canvas, videos, centro, broteCanvas, msg, onCelda }) {
    Object.assign(this, { eng, root, canvas, videosEl: videos, centerEl: centro, msgEl: msg });
    this.g = canvas.getContext('2d');
    this.centerG = broteCanvas.getContext('2d');
    this.opts = { formato: 'vertical', iguales: false, todoElClip: false, nombres: false, firma: false };
    this.tiles = new Map(); // id de celda → { a, actor, els, dib }
    this.frames = new Map(); // cuadros de los golpes con video
    this.cola = Promise.resolve();
    this.urls = new WeakMap();
    this.live = null;
    this.center = new BroteActor();
    this.center.set('wave');
    this.idleFor = 0;
    this.titulo = '';
    this.corriendo = false;
    canvas.addEventListener('click', (e) => { const u = this.enPunto(e); if (u) onCelda(u, false); });
    canvas.addEventListener('dblclick', (e) => { const u = this.enPunto(e); if (u) onCelda(u, true); });
  }

  enPunto(e) {
    const r = this.canvas.getBoundingClientRect();
    const x = ((e.clientX - r.left) / r.width) * this.canvas.width, y = ((e.clientY - r.top) / r.height) * this.canvas.height;
    const us = this.eng.unidades(), rs = celdas(us.length, this.canvas.width, this.canvas.height, this.opts.iguales);
    const i = rs.findIndex((c) => x >= c.x && x < c.x + c.w && y >= c.y && y < c.y + c.h);
    return us[i];
  }

  tile(id) {
    if (!this.tiles.has(id)) this.tiles.set(id, { a: 0, lv: 0, actor: new BroteActor(), els: [], dib: null });
    return this.tiles.get(id);
  }

  // ---------- videos ----------
  nuevoVideo(blob) {
    const v = document.createElement('video');
    v.muted = true; v.playsInline = true; v.preload = 'auto';
    v.setAttribute('playsinline', ''); v.setAttribute('muted', '');
    const e = { v, blob, ready: false, clip: null };
    // los webm del MediaRecorder no traen duración: este truco hace que
    // el navegador la calcule y después se puede saltar a cualquier punto
    v.addEventListener('loadedmetadata', () => {
      if (!Number.isFinite(v.duration)) {
        v.currentTime = 1e101;
        v.addEventListener('timeupdate', () => { v.currentTime = 0; e.ready = true; }, { once: true });
      } else e.ready = true;
    }, { once: true });
    if (!this.urls.has(blob)) this.urls.set(blob, URL.createObjectURL(blob));
    v.src = this.urls.get(blob);
    this.videosEl.appendChild(v);
    return e;
  }
  soltar(e) { e.v.pause(); e.v.removeAttribute('src'); e.v.load(); e.v.remove(); }

  /** Un video parado (o por pararse) en el lugar que necesita este clip. Hay hasta dos por voz: el que se ve y el que viene. */
  videoPara(ti, clip, target, evitar) {
    const libres = ti.els.filter((e) => e !== evitar);
    let e = libres.find((x) => x.clip === clip.id && x.blob === clip.videoBlob)
      || libres.find((x) => x.blob === clip.videoBlob && x.ready && Math.abs(x.v.currentTime - target) < 0.3)
      || libres.find((x) => x.blob === clip.videoBlob && x !== ti.dib);
    if (!e) {
      if (ti.els.length >= 2) { const viejo = libres.find((x) => x !== ti.dib) || libres[0]; this.soltar(viejo); ti.els.splice(ti.els.indexOf(viejo), 1); if (ti.dib === viejo) ti.dib = null; }
      e = this.nuevoVideo(clip.videoBlob);
      ti.els.push(e);
    }
    e.clip = clip.id;
    return e;
  }

  /** Lleva un video al cuadro que corresponde al tiempo de la canción. */
  ubicar(e, clip, time, running) {
    const v = e.v;
    if (!e.ready) return;
    const target = time - this.eng.videoStart(clip);
    const dur = clip.videoDuration || v.duration || 0;
    if (!running || target < 0 || target > dur) {
      if (!v.paused) v.pause();
      const t = Math.min(Math.max(target, 0), Math.max(0, dur - 0.05));
      if (!v.seeking && Math.abs(v.currentTime - t) > 0.04) v.currentTime = t;
      return;
    }
    const diff = v.currentTime - target;
    if (v.paused) {
      if (!v.seeking && Math.abs(diff) > 0.05) v.currentTime = target;
      v.playbackRate = 1;
      v.play().catch(() => {});
    } else if (Math.abs(diff) > 0.25) {
      if (!v.seeking) v.currentTime = target;
      v.playbackRate = 1;
    } else v.playbackRate = Math.max(0.9, Math.min(1.1, 1 - diff * 1.5));
  }

  /** Saca los cuadros de un pedacito de video para poder dispararlo como un golpe de batería. */
  cuadros(ch) {
    const { dataId, in: a, out, videoOffset = 0 } = ch.src, d = this.eng.data.get(dataId);
    if (!d?.videoBlob) return null;
    const key = [dataId, a, out].join('|');
    let f = this.frames.get(key);
    if (!f) {
      f = { lista: [], listo: false };
      this.frames.set(key, f);
      this.cola = this.cola.then(async () => {
        const e = this.nuevoVideo(d.videoBlob), v = e.v;
        const espera = (ok, ms) => new Promise((r) => { const t0 = performance.now(); const id = setInterval(() => { if (ok() || performance.now() - t0 > ms) { clearInterval(id); r(); } }, 8); });
        await espera(() => e.ready && !v.seeking && v.videoWidth, 5000);
        const k = Math.min(1, 420 / Math.max(v.videoWidth, v.videoHeight, 1));
        const n = Math.ceil(Math.min(MAX_GOLPE, out - a) * FPS);
        for (let i = 0; i < n && v.videoWidth; i++) {
          v.currentTime = Math.max(0, a - videoOffset + (i + 0.5) / FPS);
          await espera(() => !v.seeking && v.readyState >= 2, 800);
          const c = document.createElement('canvas');
          c.width = Math.round(v.videoWidth * k); c.height = Math.round(v.videoHeight * k);
          c.getContext('2d').drawImage(v, 0, 0, c.width, c.height);
          f.lista.push(c);
        }
        f.listo = true;
        this.soltar(e);
      }).catch((err) => console.warn('No pude preparar los cuadros', err));
    }
    return f;
  }

  /** La celda en vivo mientras se graba. */
  setLive(stream, withVideo, name) {
    if (this.live) { if (this.live.v) { this.live.v.srcObject = null; this.live.v.remove(); } this.live = null; }
    if (!stream) return;
    const l = { name, actor: new BroteActor(), v: null };
    if (withVideo) {
      const v = (l.v = document.createElement('video'));
      v.muted = true; v.playsInline = true; v.autoplay = true;
      v.setAttribute('playsinline', ''); v.setAttribute('muted', '');
      v.srcObject = new MediaStream(stream.getVideoTracks());
      this.videosEl.appendChild(v);
      v.play().catch(() => {});
    }
    this.live = l;
  }

  // ---------- qué está prendido ----------
  /** Actualiza qué celdas se prenden y deja cada video en su cuadro. */
  avanzar({ time, wall, running, dt, micLevel }) {
    const eng = this.eng, us = eng.unidades(), oye = eng.oyentes(), pat = eng.patMode;
    this.corriendo = running;
    const vivos = new Set(us.map((u) => u.id));
    for (const [id, ti] of this.tiles) if (!vivos.has(id)) { ti.els.forEach((e) => this.soltar(e)); this.tiles.delete(id); }
    for (const u of us) {
      const ti = this.tile(u.id);
      let on = false, lv = 0;
      if (u.voz) {
        let cur = null, prox = null;
        for (const t of u.clips) {
          const st = eng.start(t), en = eng.end(t);
          if (time >= st && time < en) { if (!cur || (eng.suena(t, time) && !eng.suena(cur, time)) || (st > eng.start(cur) && eng.suena(t, time))) cur = t; }
          else if (st > time && (!prox || st < eng.start(prox))) prox = t;
        }
        if (pat) cur = null;
        if (cur) {
          on = !running || this.opts.todoElClip || eng.suena(cur, time);
          lv = running ? eng.levelAt(cur, time) : 0;
          ti.brote = !cur.videoBlob;
          if (cur.videoBlob) { ti.dib = this.videoPara(ti, cur, time - eng.videoStart(cur), null); this.ubicar(ti.dib, cur, time, running); }
        } else if (ti.dib && !ti.dib.v.paused) ti.dib.v.pause();
        // el próximo pedazo se va preparando para que aparezca en su cuadro justo
        const seguido = cur && prox && prox.videoBlob === cur.videoBlob && Math.abs(eng.videoStart(prox) - eng.videoStart(cur)) < 0.02;
        if (prox?.videoBlob && !seguido && !pat && eng.start(prox) - time < 4) {
          const t0 = eng.start(prox), e = this.videoPara(ti, prox, t0 - eng.videoStart(prox), cur ? ti.dib : null);
          if (cur || ti.a < 0.05) { if (!cur) ti.dib = e; this.ubicar(e, prox, t0, false); }
        }
        for (const e of ti.els) if (e !== ti.dib && !e.v.paused) e.v.pause();
      } else {
        const f = this.cuadros(u.canal), h = running ? eng.golpeEn(u.canal.id, wall) : null;
        ti.brote = !f;
        if (h && h.hace < h.dur) {
          on = true; lv = h.v;
          if (f?.lista.length) ti.cuadro = f.lista[Math.min(f.lista.length - 1, Math.floor(h.hace * h.rate * FPS))];
        }
      }
      if (!oye(u.st)) on = false;
      ti.a = on ? Math.min(1, ti.a + dt / 0.07) : Math.max(0, ti.a - dt / 0.22);
      ti.lv = lv;
      ti.actor.tick(dt, lv);
      ti.actor.set(running && lv > 0.04 ? 'sing' : 'idle');
    }
    if (this.live) { this.live.actor.tick(dt, micLevel); this.live.actor.set('sing'); }
  }

  apagar() { for (const ti of this.tiles.values()) ti.a = 0; }
  /** Espera a que los videos cercanos al cabezal estén en su cuadro y los golpes tengan los suyos. */
  async preparado(ms = 15000) {
    const t0 = performance.now(), falta = () => [...this.tiles.values()].some((ti) => ti.els.some((e) => !e.ready || e.v.seeking || e.v.readyState < 2)) || [...this.frames.values()].some((f) => !f.listo);
    await new Promise((r) => setTimeout(r, 300)); // el bucle principal los manda a su lugar
    while (falta() && performance.now() - t0 < ms) await new Promise((r) => setTimeout(r, 30));
  }

  // ---------- dibujo ----------
  imagen(g, src, sw0, sh0, r) {
    const vr = sw0 / sh0, tr = r.w / r.h;
    let sw = sw0, sh = sh0, sx = 0, sy = 0;
    if (vr > tr) { sw = sh * tr; sx = (sw0 - sw) / 2; } else { sh = sw / tr; sy = (sh0 - sh) * 0.42; } // las caras suelen estar un poco arriba del medio
    g.save();
    g.translate(r.x + r.w, r.y); g.scale(-1, 1); // espejado, como te ves al grabarte
    g.imageSmoothingEnabled = true;
    g.drawImage(src, sx, sy, sw, sh, 0, 0, r.w, r.h);
    g.restore();
  }
  broteEn(g, r, actor, color, a) {
    const luz = g.createRadialGradient(r.x + r.w / 2, r.y + r.h / 2, 0, r.x + r.w / 2, r.y + r.h / 2, Math.max(r.w, r.h) * 0.65);
    luz.addColorStop(0, color); luz.addColorStop(1, '#000');
    g.globalAlpha = a * 0.55; g.fillStyle = luz; g.fillRect(r.x, r.y, r.w, r.h);
    g.globalAlpha = a;
    const s = Math.min(r.w, r.h) * 0.74;
    drawBrote(g, actor.pose(), r.x + (r.w - s) / 2, r.y + (r.h - s) / 2, s);
  }

  /** Dibuja el cuadro. guias = nombres y bordes apagados para editar (nunca salen en el video final). */
  pintar(g, W, H, guias = false) {
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.globalAlpha = 1;
    g.fillStyle = '#000';
    g.fillRect(0, 0, W, H);
    const us = this.eng.unidades();
    if (this.live) us.push({ id: 'live', name: this.live.name, color: '#f0506e' });
    const rs = celdas(us.length, W, H, this.opts.iguales), k = Math.min(W, H) / 1080;
    us.forEach((u, i) => {
      const r = rs[i], vivo = u.id === 'live', ti = vivo ? this.live : this.tiles.get(u.id);
      if (!ti) return;
      const a = vivo ? 1 : ti.a;
      if (a > 0.004) {
        g.save();
        g.beginPath(); g.rect(r.x, r.y, r.w, r.h); g.clip();
        g.globalAlpha = a;
        const v = vivo ? ti.v : ti.dib?.v;
        if (vivo ? ti.v : !ti.brote) {
          if (u.canal) { if (ti.cuadro) this.imagen(g, ti.cuadro, ti.cuadro.width, ti.cuadro.height, r); }
          else if (v && v.readyState >= 2 && v.videoWidth) this.imagen(g, v, v.videoWidth, v.videoHeight, r);
        } else this.broteEn(g, r, ti.actor, u.color, a);
        g.restore();
      }
      if (guias) {
        g.strokeStyle = vivo ? '#f0506e' : 'rgba(143,229,207,.28)'; g.lineWidth = vivo ? 6 * k : 2 * k;
        g.strokeRect(r.x + g.lineWidth / 2, r.y + g.lineWidth / 2, r.w - g.lineWidth, r.h - g.lineWidth);
      }
      if (guias || (this.opts.nombres && a > 0.004)) {
        g.save();
        g.globalAlpha = guias ? 1 : a;
        const fs = Math.max(guias ? 11 * (window.devicePixelRatio || 1) : 0, 30 * k);
        g.font = `900 ${Math.round(fs)}px Nunito, "Segoe UI", sans-serif`;
        g.textBaseline = 'middle';
        const txt = (guias && i === 0 && us.length > 1 && !vivo ? '★ ' : '') + u.name;
        const tw = Math.min(r.w - fs, g.measureText(txt).width + fs), h = fs * 1.5, m = fs * 0.4;
        g.fillStyle = u.color;
        g.beginPath(); g.roundRect(r.x + m, r.y + r.h - h - m, tw, h, h / 2); g.fill();
        g.fillStyle = '#12403b';
        g.fillText(txt, r.x + m + fs * 0.5, r.y + r.h - h / 2 - m, tw - fs * 0.8);
        g.restore();
      }
    });
    if (this.opts.firma) {
      const s = 110 * k, m = 18 * k;
      drawBrote(g, { state: 'idle', t: 0, clock: 0, blink: false, level: 0 }, W - s - m, H - s - m, s);
      g.font = `900 ${Math.round(34 * k)}px Nunito, "Segoe UI", sans-serif`;
      g.textAlign = 'right'; g.textBaseline = 'middle';
      g.lineWidth = 8 * k; g.lineJoin = 'round'; g.strokeStyle = '#12403b'; g.fillStyle = '#fff';
      g.strokeText(this.titulo, W - s - m * 1.6, H - s / 2 - m, W * 0.7);
      g.fillText(this.titulo, W - s - m * 1.6, H - s / 2 - m, W * 0.7);
      g.textAlign = 'left';
    }
  }

  /** Un cuadro en pantalla. */
  update({ dt, message, ...o }) {
    this.avanzar({ ...o, dt });
    const n = this.eng.unidades().length + (this.live ? 1 : 0);
    this.canvas.hidden = n === 0;
    this.centerEl.hidden = n > 0;
    if (n) {
      const [fw, fh] = FORMATOS[this.opts.formato];
      const bw = this.root.clientWidth - 12, bh = this.root.clientHeight - 12, k = Math.min(bw / fw, bh / fh);
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const w = Math.round(fw * k), h = Math.round(fh * k);
      if (this.canvas.width !== Math.round(w * dpr) || this.canvas.height !== Math.round(h * dpr)) {
        this.canvas.width = Math.round(w * dpr); this.canvas.height = Math.round(h * dpr);
        this.canvas.style.width = w + 'px'; this.canvas.style.height = h + 'px';
      }
      this.pintar(this.g, this.canvas.width, this.canvas.height, !o.running);
    } else {
      const c = this.center;
      if (o.running) { c.set('dance'); this.idleFor = 0; } else {
        this.idleFor += dt;
        if (c.state === 'wave' && c.t > 2.2) c.set('idle');
        else if (c.state === 'dance') c.set('happy');
        else if (c.state === 'happy' && c.t > 1.6) c.set('idle');
        if (this.idleFor > 60 && c.state === 'idle') c.set('sleep');
      }
      c.tick(dt, 0);
      this.centerG.clearRect(0, 0, 32, 32);
      drawBrote(this.centerG, c.pose());
      if (this.msgEl.textContent !== message) this.msgEl.textContent = message || '';
    }
  }
  wake() { this.idleFor = 0; if (this.center.state === 'sleep') this.center.set('wave'); }
}
