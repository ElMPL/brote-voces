// Línea de tiempo: forma de onda de la canción y un carril por voz.
const RULER = 18, WAVE = 58, LANE = 20, PAD = 6;

export class Timeline {
  constructor(canvas, eng, { onSeek, onSelect }) {
    this.c = canvas;
    this.g = canvas.getContext('2d');
    this.eng = eng;
    this.onSeek = onSeek;
    this.onSelect = onSelect;
    this.selected = null;
    this.dragging = false;
    canvas.addEventListener('pointerdown', (e) => this.down(e));
    canvas.addEventListener('pointermove', (e) => { if (this.dragging) this.seekFrom(e); });
    const up = () => { this.dragging = false; };
    canvas.addEventListener('pointerup', up);
    canvas.addEventListener('pointercancel', up);
  }

  span() { return Math.max(this.eng.duration(), 20); }
  xToTime(x) { return (x / this.c.clientWidth) * this.span(); }
  height() { return RULER + WAVE + PAD + Math.max(1, this.eng.takes.length) * LANE + PAD; }

  down(e) {
    const r = this.c.getBoundingClientRect();
    const y = e.clientY - r.top, x = e.clientX - r.left;
    if (y > RULER + WAVE + PAD) {
      const i = Math.floor((y - RULER - WAVE - PAD) / LANE);
      const take = this.eng.takes[i];
      const t = this.xToTime(x);
      if (take && t >= this.eng.start(take) - 0.3 && t <= this.eng.end(take) + 0.3) { this.onSelect(take.id); return; }
    }
    this.dragging = true;
    this.c.setPointerCapture(e.pointerId);
    this.seekFrom(e);
  }
  seekFrom(e) {
    const r = this.c.getBoundingClientRect();
    const t = Math.max(0, Math.min(this.span(), this.xToTime(e.clientX - r.left)));
    this.onSeek(t);
  }

  draw(time, recFrom) {
    const c = this.c, g = this.g;
    const dpr = window.devicePixelRatio || 1;
    const W = c.clientWidth, H = this.height();
    if (c.width !== Math.round(W * dpr) || c.height !== Math.round(H * dpr)) {
      c.width = Math.round(W * dpr); c.height = Math.round(H * dpr);
      c.style.height = H + 'px';
    }
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, W, H);
    const span = this.span(), px = W / span;

    // regla
    g.fillStyle = '#dcf8f0';
    g.fillRect(0, 0, W, RULER);
    g.fillStyle = '#3d6b65';
    g.font = '700 11px Nunito, "Segoe UI", sans-serif';
    g.textBaseline = 'middle';
    const stepS = [1, 2, 5, 10, 15, 30, 60].find((s) => s * px > 60) || 120;
    for (let s = 0; s <= span; s += stepS) {
      const x = Math.round(s * px) + 0.5;
      g.fillRect(x, RULER - 6, 1, 6);
      g.fillText(fmt(s), x + 3, RULER / 2);
    }

    // onda de la canción
    const top = RULER, mid = top + WAVE / 2;
    g.fillStyle = '#effcf8';
    g.fillRect(0, top, W, WAVE);
    const tr = this.eng.track;
    if (tr) {
      const pk = tr.peaks, dur = tr.buffer.duration;
      const w = dur * px;
      g.fillStyle = '#35b8a0';
      for (let x = 0; x < w; x += 2) {
        const v = pk[Math.min(pk.length - 1, Math.floor((x / w) * pk.length))];
        const h = Math.max(1, v * (WAVE / 2 - 4));
        g.fillRect(x, mid - h, 1.5, h * 2);
      }
    } else {
      g.fillStyle = '#3d6b65';
      g.font = '700 13px Nunito, "Segoe UI", sans-serif';
      g.fillText('Sin canción: podés grabar a capela o subir una pista', 10, mid);
    }

    // carriles
    let y = RULER + WAVE + PAD;
    this.eng.takes.forEach((t) => {
      const x0 = this.eng.start(t) * px, x1 = this.eng.end(t) * px;
      g.globalAlpha = t.muted ? 0.35 : 1;
      g.fillStyle = t.color;
      g.beginPath(); g.roundRect(x0, y + 2, Math.max(4, x1 - x0), LANE - 4, 6); g.fill();
      g.fillStyle = 'rgba(18,64,59,.55)';
      const e = t.env;
      for (let x = Math.max(0, x0); x < x1 && x < W; x += 2) {
        const v = e[Math.floor(((x - x0) / px) * 50)] || 0;
        const h = v * (LANE / 2 - 4);
        g.fillRect(x, y + LANE / 2 - h, 1.5, h * 2);
      }
      if (t.id === this.selected) {
        g.strokeStyle = '#12403b'; g.lineWidth = 2.5;
        g.beginPath(); g.roundRect(x0, y + 2, Math.max(4, x1 - x0), LANE - 4, 6); g.stroke();
      }
      g.globalAlpha = 1;
      y += LANE;
    });

    // lo que se está grabando
    if (recFrom != null) {
      const ly = RULER + WAVE + PAD + this.eng.takes.length * LANE;
      g.fillStyle = 'rgba(240,80,110,.85)';
      const x0 = recFrom * px;
      g.fillRect(x0, Math.min(ly, H - LANE) + 2, Math.max(2, (time - recFrom) * px), LANE - 4);
    }

    // cabezal
    const hx = Math.round(time * px) + 0.5;
    g.fillStyle = recFrom != null ? '#f0506e' : '#12403b';
    g.fillRect(hx - 1, 0, 2.5, H);
    g.beginPath(); g.moveTo(hx - 6, 0); g.lineTo(hx + 7, 0); g.lineTo(hx + 0.5, 8); g.fill();
  }
}

export function fmt(s, tenths = false) {
  s = Math.max(0, s);
  const m = Math.floor(s / 60);
  const r = s - m * 60;
  return tenths ? `${m}:${r.toFixed(1).padStart(4, '0')}` : `${m}:${String(Math.floor(r)).padStart(2, '0')}`;
}
