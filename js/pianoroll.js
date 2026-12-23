// Piano roll: las notas de un canal dentro del patrón. Vertical = altura,
// horizontal = pasos (semicorcheas).
import { ESCALAS, NOTAS, ACORDES, nombreNota, enEscala, aEscala } from './ritmo.js';

const LO = 24, HI = 96, TEC = 46, ARR = 22;
const negra = (p) => [1, 3, 6, 8, 10].includes(p % 12);

export class PianoRoll {
  constructor(eng, { barra, caja, canvas }, h) {
    Object.assign(this, { eng, barra, caja, c: canvas, g: canvas.getContext('2d'), h });
    this.canal = null;
    this.raiz = 0; this.esc = ''; this.acorde = ''; this.largo = 2; this.borrador = false;
    this.sel = null; this.drag = null;
    this.F = matchMedia('(pointer: coarse)').matches ? 20 : 16;
    canvas.addEventListener('pointerdown', (e) => this.down(e));
    canvas.addEventListener('pointermove', (e) => this.move(e));
    canvas.addEventListener('pointerup', () => this.up());
    canvas.addEventListener('pointercancel', () => { this.drag = null; this.toque = null; });
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    canvas.addEventListener('touchstart', (e) => { const t = e.touches[0], r = canvas.getBoundingClientRect(); if (this.notaEn(t.clientX - r.left, t.clientY - r.top)) e.preventDefault(); }, { passive: false });
    caja.addEventListener('scroll', () => this.dibujar());
  }
  ch() { const e = this.eng; if (!e.canal(this.canal)) this.canal = (e.canales.find((c) => c.src.t === 'syn') || e.canales[0])?.id ?? null; return e.canal(this.canal); }
  notas() { const p = this.eng.patron(); return (p.f[this.canal] = p.f[this.canal] || []); }
  abrir(id) { this.canal = id; this.sel = null; this.centrar = true; }

  render() {
    const e = this.eng, c = this.ch(), b = this.barra;
    this.sel = null;
    b.innerHTML = `<select class="can" title="Canal" aria-label="Canal"></select>
      <label>Escala <select class="raiz">${NOTAS.map((n, i) => `<option value="${i}">${n}</option>`).join('')}</select><select class="esc">${Object.keys(ESCALAS).map((k) => `<option value="${k}">${k || 'libre'}</option>`).join('')}</select></label>
      <label>Poner <select class="ac">${Object.keys(ACORDES).map((k) => `<option value="${k}">${k ? 'acorde ' + k : 'nota'}</option>`).join('')}</select></label>
      <button class="mb goma ${this.borrador ? 'on' : ''}" title="Goma: tocá notas para borrarlas (o clic derecho)">🧽</button>
      <button class="mb sube" title="Subir todo una octava">8↑</button><button class="mb baja" title="Bajar todo una octava">8↓</button>
      <label>Fuerza <input type="range" class="vel" min="0.1" max="1" step="0.05"></label>`;
    const q = (s) => b.querySelector(s), sel = q('.can');
    for (const x of e.canales) { const o = document.createElement('option'); o.value = x.id; o.textContent = x.name; sel.appendChild(o); }
    sel.value = c?.id ?? '';
    sel.addEventListener('change', () => { this.abrir(Number(sel.value)); this.render(); });
    q('.raiz').value = this.raiz; q('.esc').value = this.esc; q('.ac').value = this.acorde;
    q('.raiz').addEventListener('change', (ev) => { this.raiz = Number(ev.target.value); });
    q('.esc').addEventListener('change', (ev) => { this.esc = ev.target.value; });
    q('.ac').addEventListener('change', (ev) => { this.acorde = ev.target.value; });
    q('.goma').addEventListener('click', (ev) => { this.borrador = !this.borrador; ev.target.classList.toggle('on', this.borrador); });
    const oct = (d) => { const ns = this.notas(); if (ns.length && ns.every((n) => n.p + d >= LO && n.p + d < HI)) { ns.forEach((n) => { n.p += d; }); this.h.cambio(false); } };
    q('.sube').addEventListener('click', () => oct(12)); q('.baja').addEventListener('click', () => oct(-12));
    q('.vel').value = 0.8;
    q('.vel').addEventListener('input', (ev) => { this.v = Number(ev.target.value); if (this.sel) { this.sel.v = this.v; this.h.suave(); } });
    this.dibujar();
    if (this.centrar !== false) {
      this.centrar = false;
      const ns = c ? this.notas() : [], m = ns.length ? ns.reduce((s, n) => s + n.p, 0) / ns.length : 62;
      this.caja.scrollTop = (HI - m) * this.F - this.caja.clientHeight / 2 + ARR;
    }
  }
  PX() { const p = this.eng.patron(); return Math.max(24, (this.caja.clientWidth - TEC - 4) / p.pasos); }
  pos(x, y) { return { s: (x - TEC) / this.PX(), p: HI - 1 - Math.floor((y - ARR) / this.F) }; }
  notaEn(x, y) { const { s, p } = this.pos(x, y); return [...this.notas()].reverse().find((n) => n.p === p && s >= n.s - 0.1 && s < n.s + n.l + 0.1); }

  /** Posición del puntero dentro del canvas. */
  xy(e) { const r = this.c.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; }
  down(e) {
    if (!this.ch()) return;
    const [x, y] = this.xy(e), { s, p } = this.pos(x, y);
    if (p < LO || p >= HI) return;
    if (x - this.caja.scrollLeft < TEC) { this.eng.probar(this.canal, { p, v: 0.8 }); return; }
    const n = this.notaEn(x, y), ns = this.notas();
    if (n) {
      if (e.button === 2 || this.borrador) { ns.splice(ns.indexOf(n), 1); this.sel = null; this.h.cambio(false); return; }
      this.c.setPointerCapture(e.pointerId);
      this.sel = n; this.barra.querySelector('.vel').value = n.v;
      this.drag = { n, borde: s > n.s + n.l - Math.min(0.4, n.l / 3), ds: s - n.s, s0: n.s, p0: n.p, l0: n.l };
      this.eng.probar(this.canal, n);
      return;
    }
    if (e.button === 2 || this.borrador) return;
    this.toque = { x: e.clientX, y: e.clientY, s: Math.floor(s), p, mouse: e.pointerType === 'mouse' };
    if (this.toque.mouse) { this.c.setPointerCapture(e.pointerId); this.agregar(); }
  }
  agregar() {
    const { s, p } = this.toque, ns = this.notas(), P = this.eng.patron();
    if (s < 0 || s >= P.pasos) return;
    const raiz = aEscala(p, this.raiz, this.esc);
    let ult;
    for (const d of ACORDES[this.acorde]) {
      const q = aEscala(raiz + d, this.raiz, this.esc);
      if (q < HI) { ult = { s, l: Math.min(this.largo, P.pasos - s), p: q, v: this.v || 0.8 }; ns.push(ult); this.eng.probar(this.canal, ult); }
    }
    this.sel = ult;
    if (!this.acorde && ult) this.drag = { n: ult, borde: true, nueva: true, ds: 0, s0: s, p0: p, l0: ult.l };
    else this.h.cambio(false);
    this.toque = null;
  }
  move(e) {
    const { s, p } = this.pos(...this.xy(e)), d = this.drag;
    if (!d) { this.c.style.cursor = this.notaEn(...this.xy(e)) ? 'grab' : 'crosshair'; return; }
    const P = this.eng.patron(), n = d.n;
    if (d.borde) { const l = Math.max(1, Math.min(P.pasos - n.s, Math.round(s - n.s))); if (!d.nueva || l > d.l0 || d.crecio) { n.l = l; d.crecio = true; } } else {
      n.s = Math.max(0, Math.min(P.pasos - n.l, Math.round(s - d.ds)));
      const q = aEscala(Math.max(LO, Math.min(HI - 1, p)), this.raiz, this.esc);
      if (q !== n.p) { n.p = q; this.eng.probar(this.canal, n, 0.15); }
    }
    this.dibujar();
  }
  up() {
    if (this.toque && !this.toque.mouse) this.agregar(); // en el celular se agrega al soltar (si no fue un desplazamiento)
    this.toque = null;
    if (this.drag) { this.largo = this.drag.n.l; this.drag = null; this.h.cambio(false, true); }
    this.dibujar();
  }

  dibujar(paso) {
    if (paso !== undefined) this.paso = paso;
    const W0 = this.caja.clientWidth;
    if (!W0 || !this.ch()) return;
    const P = this.eng.patron(), px = this.PX(), F = this.F, c = this.c, g = this.g;
    const W = Math.round(TEC + px * P.pasos), H = ARR + (HI - LO) * F, dpr = Math.min(2, window.devicePixelRatio || 1);
    if (c.width !== Math.round(W * dpr) || c.height !== Math.round(H * dpr)) { c.width = Math.round(W * dpr); c.height = Math.round(H * dpr); c.style.width = W + 'px'; c.style.height = H + 'px'; }
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const y0 = this.caja.scrollTop, x0 = this.caja.scrollLeft, Y = (p) => ARR + (HI - 1 - p) * F;
    g.fillStyle = '#effcf8'; g.fillRect(0, 0, W, H);
    for (let p = LO; p < HI; p++) {
      const en = enEscala(p, this.raiz, this.esc);
      g.fillStyle = this.esc ? (en ? '#dcf8f0' : '#bcd9d1') : negra(p) ? '#d3efe7' : '#effcf8';
      g.fillRect(TEC, Y(p), W, F);
      g.fillStyle = p % 12 === 0 ? 'rgba(18,64,59,.4)' : 'rgba(18,64,59,.1)'; g.fillRect(TEC, Y(p) + F - 1, W, 1);
    }
    for (let s = 0; s <= P.pasos; s++) { g.fillStyle = s % 16 === 0 ? 'rgba(18,64,59,.6)' : s % 4 === 0 ? 'rgba(18,64,59,.32)' : 'rgba(18,64,59,.1)'; g.fillRect(Math.round(TEC + s * px), 0, 1, H); }
    // notas de los otros canales, de fondo
    for (const id in P.f) if (Number(id) !== this.canal && this.eng.canal(Number(id))?.src.t !== 'bat') { g.fillStyle = 'rgba(18,64,59,.16)'; for (const n of P.f[id]) g.fillRect(TEC + n.s * px + 1, Y(n.p) + 2, n.l * px - 2, F - 4); }
    const col = this.ch().color;
    for (const n of this.notas()) {
      if (n.s >= P.pasos) continue;
      g.fillStyle = col; g.globalAlpha = 0.35 + n.v * 0.65;
      g.beginPath(); g.roundRect(TEC + n.s * px + 1, Y(n.p) + 1, n.l * px - 2, F - 2, 4); g.fill();
      g.globalAlpha = 1; g.strokeStyle = '#12403b'; g.lineWidth = n === this.sel ? 3 : 1.5; g.stroke();
    }
    if (this.paso != null) { g.fillStyle = '#f0506e'; g.fillRect(TEC + this.paso * px, 0, 2, H); }
    // teclas (quedan fijas a la izquierda)
    g.font = '800 10px Nunito, "Segoe UI", sans-serif'; g.textBaseline = 'middle';
    for (let p = LO; p < HI; p++) {
      g.fillStyle = negra(p) ? '#12403b' : '#fff'; g.fillRect(x0, Y(p), TEC, F);
      g.fillStyle = 'rgba(18,64,59,.35)'; g.fillRect(x0, Y(p) + F - 1, TEC, 1);
      if (p % 12 === 0 || (this.esc && enEscala(p, this.raiz, this.esc))) { g.fillStyle = negra(p) ? '#fff' : '#12403b'; g.fillText(nombreNota(p), x0 + 5, Y(p) + F / 2); }
    }
    g.fillStyle = '#12403b'; g.fillRect(x0, y0, W0, ARR); g.fillRect(x0 + TEC - 1, 0, 2, H);
    g.fillStyle = '#fff'; g.font = '800 12px Nunito, "Segoe UI", sans-serif';
    for (let s = 0; s < P.pasos; s += 4) if (TEC + s * px > x0 + TEC - 4) g.fillText(`${Math.floor(s / 16) + 1}.${(s / 4) % 4 + 1}`, TEC + s * px + 4, y0 + ARR / 2);
  }
}
