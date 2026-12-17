// Grilla de mosaicos que se reacomoda sola, con animación al entrar y salir.

/** Calcula rectángulos para n mosaicos dentro de W×H. */
export function gridRects(n, W, H, gap) {
  if (!n) return [];
  let best = null;
  for (let cols = 1; cols <= n; cols++) {
    const rows = Math.ceil(n / cols);
    let w = (W - gap * (cols + 1)) / cols;
    let h = (H - gap * (rows + 1)) / rows;
    if (w <= 0 || h <= 0) continue;
    // ni muy apaisados ni muy finitos
    if (w / h > 1.35) w = h * 1.35;
    if (w / h < 0.72) h = w / 0.72;
    const area = w * h;
    if (!best || area > best.area + 1) best = { cols, rows, w, h, area };
  }
  const { cols, rows, w, h } = best;
  const rects = [];
  const totalH = rows * h + (rows - 1) * gap;
  const y0 = (H - totalH) / 2;
  for (let i = 0; i < n; i++) {
    const r = Math.floor(i / cols);
    const inRow = r === rows - 1 ? n - r * cols : cols;
    const c = i - r * cols;
    const rowW = inRow * w + (inRow - 1) * gap;
    const x0 = (W - rowW) / 2;
    rects.push({ x: x0 + c * (w + gap), y: y0 + r * (h + gap), w, h });
  }
  return rects;
}

export class AnimLayout {
  constructor() { this.items = new Map(); }
  /** ids visibles en orden; devuelve Map id → {x,y,w,h,a,s}. */
  update(ids, W, H, dt, gap = 12) {
    const rects = gridRects(ids.length, W, H, gap);
    const k = 1 - Math.exp(-dt * 9);
    const seen = new Set();
    ids.forEach((id, i) => {
      const r = rects[i];
      let it = this.items.get(id);
      if (!it) { it = { ...r, a: 0, s: 0.55 }; this.items.set(id, it); }
      it.x += (r.x - it.x) * k; it.y += (r.y - it.y) * k;
      it.w += (r.w - it.w) * k; it.h += (r.h - it.h) * k;
      it.a += (1 - it.a) * k; it.s += (1 - it.s) * k;
      it.on = true;
      seen.add(id);
    });
    for (const [id, it] of this.items) {
      if (seen.has(id)) continue;
      it.on = false;
      it.a += (0 - it.a) * k * 1.4; it.s += (0.8 - it.s) * k;
      if (it.a < 0.02) this.items.delete(id);
    }
    return this.items;
  }
}
