// Escenario: los videos de cada voz aparecen a medida que suenan sobre la canción.
import { AnimLayout } from './layout.js';
import { BroteActor, drawBrote } from './brote.js';

export class Stage {
  constructor(eng, root, tilesEl, centerEl, centerCanvas, msgEl) {
    this.eng = eng;
    this.root = root;
    this.tilesEl = tilesEl;
    this.centerEl = centerEl;
    this.centerG = centerCanvas.getContext('2d');
    this.msgEl = msgEl;
    this.tiles = new Map();   // id → tile
    this.layout = new AnimLayout();
    this.center = new BroteActor();
    this.center.set('wave');
    this.idleFor = 0;
    this.showAll = false;
  }

  /** Crea o borra mosaicos para que coincidan con las voces. */
  sync(takes) {
    const ids = new Set(takes.map((t) => t.id));
    for (const [id, tile] of this.tiles) {
      if (id === 'live' || ids.has(id)) continue;
      this.removeTile(id, tile);
    }
    for (const t of takes) {
      const tile = this.tiles.get(t.id);
      if (tile) { tile.take = t; tile.el.style.setProperty('--c', t.color); tile.label.textContent = t.name; continue; }
      this.tiles.set(t.id, this.makeTile(t));
    }
  }

  removeTile(id, tile) {
    if (tile.video) { tile.video.pause(); if (tile.url) URL.revokeObjectURL(tile.url); }
    tile.el.remove();
    this.tiles.delete(id);
    this.layout.items.delete(id);
  }

  makeTile(take) {
    const el = document.createElement('div');
    el.className = 'tile';
    el.style.setProperty('--c', take.color);
    const label = document.createElement('span');
    label.className = 'etiqueta';
    label.textContent = take.name;
    const tile = { el, label, take, video: null, canvas: null, actor: null, ready: false };
    if (take.videoBlob) {
      const v = document.createElement('video');
      v.muted = true; v.playsInline = true; v.preload = 'auto';
      v.setAttribute('playsinline', ''); v.setAttribute('muted', '');
      tile.url = URL.createObjectURL(take.videoBlob);
      v.src = tile.url;
      // los webm del MediaRecorder no traen duración: este truco hace que
      // el navegador la calcule y después se puede saltar a cualquier punto
      v.addEventListener('loadedmetadata', () => {
        if (!Number.isFinite(v.duration)) {
          v.currentTime = 1e101;
          v.addEventListener('timeupdate', () => { v.currentTime = 0; tile.ready = true; }, { once: true });
        } else tile.ready = true;
      }, { once: true });
      el.appendChild(v);
      tile.video = v;
    } else {
      tile.canvas = document.createElement('canvas');
      tile.canvas.width = tile.canvas.height = 32;
      tile.g = tile.canvas.getContext('2d');
      tile.actor = new BroteActor();
      tile.actor.set('sing');
      el.appendChild(tile.canvas);
    }
    el.appendChild(label);
    el.style.opacity = 0;
    this.tilesEl.appendChild(el);
    return tile;
  }

  /** Mosaico en vivo mientras se graba (cámara o Brote cantando). */
  setLive(stream, withVideo, name) {
    const old = this.tiles.get('live');
    if (old) this.removeTile('live', old);
    if (!stream) return;
    const el = document.createElement('div');
    el.className = 'tile vivo';
    const label = document.createElement('span');
    label.className = 'etiqueta';
    label.textContent = name || 'Vos, ahora';
    const tile = { el, label, live: true, video: null, canvas: null, actor: null };
    if (withVideo) {
      const v = document.createElement('video');
      v.muted = true; v.playsInline = true; v.autoplay = true;
      v.setAttribute('playsinline', ''); v.setAttribute('muted', '');
      v.srcObject = new MediaStream(stream.getVideoTracks());
      v.play().catch(() => {});
      el.appendChild(v);
      tile.video = v;
    } else {
      tile.canvas = document.createElement('canvas');
      tile.canvas.width = tile.canvas.height = 32;
      tile.g = tile.canvas.getContext('2d');
      tile.actor = new BroteActor();
      tile.actor.set('sing');
      el.appendChild(tile.canvas);
    }
    el.appendChild(label);
    el.style.opacity = 0;
    this.tilesEl.appendChild(el);
    this.tiles.set('live', tile);
  }

  /** Qué voces se ven en un momento dado. */
  visibleIds(time, running) {
    const ids = [];
    for (const t of this.eng.takes) {
      if (t.muted) continue;
      if (!running || this.showAll) { ids.push(t.id); continue; }
      const st = this.eng.start(t), en = this.eng.end(t);
      if (time >= st - 0.05 && time <= en && !this.eng.silentAt(t, time)) ids.push(t.id);
    }
    if (this.tiles.has('live')) ids.push('live');
    return ids;
  }

  /** Pone cada video en el cuadro que corresponde al tiempo de la canción. */
  syncVideo(tile, time, running, visible) {
    const v = tile.video;
    if (!v || tile.live || !tile.ready) return;
    const target = time - this.eng.videoStart(tile.take);
    const dur = tile.take.videoDuration || v.duration || 0;
    if (!visible || target < 0 || target > dur) {
      if (!v.paused) v.pause();
      if (!running && visible && !v.seeking) {
        const clamped = Math.min(Math.max(target, 0), Math.max(0, dur - 0.05));
        if (Math.abs(v.currentTime - clamped) > 0.05) v.currentTime = clamped;
      }
      return;
    }
    if (!running) {
      if (!v.paused) v.pause();
      if (!v.seeking && Math.abs(v.currentTime - target) > 0.04) v.currentTime = target;
      return;
    }
    const diff = v.currentTime - target;
    if (v.paused) {
      if (!v.seeking && Math.abs(diff) > 0.05) v.currentTime = target;
      v.playbackRate = 1;
      v.play().catch(() => {});
      return;
    }
    if (Math.abs(diff) > 0.25) {
      if (!v.seeking) v.currentTime = target;
      v.playbackRate = 1;
    } else {
      v.playbackRate = Math.max(0.9, Math.min(1.1, 1 - diff * 1.5));
    }
  }

  levelOf(tile, time, micLevel) {
    if (tile.live) return micLevel;
    return this.eng.levelAt(tile.take, time);
  }

  /** Un cuadro de animación del escenario en pantalla. */
  update({ time, running, recording, dt, micLevel, message }) {
    const W = this.root.clientWidth, H = this.root.clientHeight;
    const ids = this.visibleIds(time, running);
    const gap = Math.max(8, Math.min(W, H) * 0.025);
    const items = this.layout.update(ids, W, H, dt, gap);

    for (const [id, tile] of this.tiles) {
      const it = items.get(id);
      const vis = !!(it && it.on);
      this.syncVideo(tile, time, running, vis);
      if (!it) { tile.el.style.opacity = 0; tile.el.style.visibility = 'hidden'; continue; }
      const lv = running || tile.live ? this.levelOf(tile, time, micLevel) : 0;
      tile.el.style.visibility = 'visible';
      tile.el.style.width = it.w + 'px';
      tile.el.style.height = it.h + 'px';
      tile.el.style.transform = `translate(${it.x}px, ${it.y}px) scale(${it.s})`;
      tile.el.style.opacity = it.a.toFixed(3);
      tile.el.style.setProperty('--lv', lv.toFixed(2));
      if (tile.actor) {
        tile.actor.tick(dt, lv);
        tile.actor.set(lv > 0.04 || tile.live ? 'sing' : 'idle');
        tile.g.clearRect(0, 0, 32, 32);
        drawBrote(tile.g, tile.actor.pose());
      }
    }

    // Brote grande en el medio cuando no hay nadie cantando
    const empty = ids.length === 0;
    this.centerEl.classList.toggle('oculto', !empty);
    if (empty) {
      const c = this.center;
      if (running) { c.set('dance'); this.idleFor = 0; }
      else {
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
    if (recording) this.idleFor = 0;
  }

  wake() { this.idleFor = 0; if (this.center.state === 'sleep') this.center.set('wave'); }

  /** Dibuja el escenario en un canvas (para exportar el video final). */
  drawTo(g, W, H, layout, time, dt, title) {
    const grad = g.createLinearGradient(0, 0, W * 0.3, H);
    grad.addColorStop(0, '#2fa792'); grad.addColorStop(0.7, '#1f7c6e'); grad.addColorStop(1, '#1a6a5f');
    g.fillStyle = grad;
    g.fillRect(0, 0, W, H);
    g.fillStyle = 'rgba(255,255,255,.16)';
    const step = Math.round(Math.min(W, H) / 40);
    for (let y = step / 2; y < H; y += step) for (let x = step / 2; x < W; x += step) g.fillRect(x, y, 3, 3);

    const foot = Math.round(Math.min(W, H) * 0.09);
    const ids = this.visibleIds(time, true).filter((id) => id !== 'live');
    const gap = Math.round(Math.min(W, H) * 0.025);
    const items = layout.update(ids, W, H - foot, dt, gap);
    const unit = Math.min(W, H) / 1080;

    if (!items.size) {
      this.center.set('dance');
      this.center.tick(dt, 0);
      const s = Math.min(W, H) * 0.42;
      drawBrote(g, this.center.pose(), (W - s) / 2, (H - foot - s) / 2, s);
    }

    for (const [id, it] of items) {
      const tile = this.tiles.get(id);
      if (!tile) continue;
      const lv = this.eng.levelAt(tile.take, time);
      const cx = it.x + it.w / 2, cy = it.y + it.h / 2;
      const w = it.w * it.s, h = it.h * it.s, x = cx - w / 2, y = cy - h / 2;
      const r = 26 * unit;
      g.save();
      g.globalAlpha = it.a;
      g.shadowColor = tile.take.color;
      g.shadowBlur = lv * 50 * unit;
      g.fillStyle = tile.take.color;
      g.beginPath(); g.roundRect(x - 6 * unit, y - 6 * unit, w + 12 * unit, h + 12 * unit, r + 6 * unit); g.fill();
      g.shadowBlur = 0;
      g.beginPath(); g.roundRect(x, y, w, h, r); g.clip();
      g.fillStyle = '#12403b';
      g.fillRect(x, y, w, h);
      const v = tile.video;
      if (v && v.readyState >= 2 && v.videoWidth) {
        const vr = v.videoWidth / v.videoHeight, tr = w / h;
        let sw = v.videoWidth, sh = v.videoHeight, sx = 0, sy = 0;
        if (vr > tr) { sw = sh * tr; sx = (v.videoWidth - sw) / 2; } else { sh = sw / tr; sy = (v.videoHeight - sh) / 2; }
        g.translate(x + w, y); g.scale(-1, 1);
        g.drawImage(v, sx, sy, sw, sh, 0, 0, w, h);
        g.setTransform(1, 0, 0, 1, 0, 0);
      } else if (tile.actor) {
        g.fillStyle = tile.take.color;
        g.globalAlpha = it.a * 0.35;
        g.fillRect(x, y, w, h);
        g.globalAlpha = it.a;
        const s = Math.min(w, h) * 0.78;
        drawBrote(g, tile.actor.pose(), cx - s / 2, cy - s * 0.55, s);
      }
      g.restore();
      // etiqueta
      g.save();
      g.globalAlpha = it.a;
      g.font = `900 ${Math.round(26 * unit)}px Nunito, "Segoe UI", sans-serif`;
      const tw = g.measureText(tile.take.name).width + 26 * unit;
      const lh = 38 * unit;
      g.fillStyle = tile.take.color; g.strokeStyle = '#12403b'; g.lineWidth = 3 * unit;
      g.beginPath(); g.roundRect(x + 12 * unit, y + h - lh - 12 * unit, tw, lh, lh / 2); g.fill(); g.stroke();
      g.fillStyle = '#12403b'; g.textBaseline = 'middle';
      g.fillText(tile.take.name, x + 25 * unit, y + h - lh / 2 - 12 * unit);
      g.restore();
    }

    // marca de agua con Brote
    const bs = foot * 0.9;
    const pose = { state: 'idle', t: 0, clock: time, blink: false, level: 0 };
    drawBrote(g, pose, gap, H - foot + (foot - bs) / 2, bs);
    g.font = `900 ${Math.round(foot * 0.36)}px Nunito, "Segoe UI", sans-serif`;
    g.textBaseline = 'middle';
    g.lineWidth = Math.max(2, foot * 0.05);
    g.strokeStyle = '#12403b';
    g.fillStyle = '#ffffff';
    const tx = gap + bs + gap * 0.6, ty = H - foot / 2;
    g.strokeText(title, tx, ty);
    g.fillText(title, tx, ty);
  }
}
