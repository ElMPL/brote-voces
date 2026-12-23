// El Playlist: la canción, las pistas de voz y los patrones sobre una grilla de
// compases. Los clips se mueven, se cortan, se estiran, se duplican y se silencian.
import { valorAuto, cleanEdit } from './engine.js';

const REGLA = 30, FILA = 48, FPAT = 34, TOPE = 1.5;

export const HERRAMIENTAS = [
  ['mover', '✋', 'Mover', 'Elegir, mover y estirar clips (E)', 'e'],
  ['dibujar', '✏️', 'Dibujar', 'Poner patrones tocando la grilla (P)', 'p'],
  ['cortar', '🔪', 'Cortar', 'Tocá un clip para partirlo ahí (C)', 'c'],
  ['deslizar', '↔️', 'Deslizar', 'Correr lo que suena adentro del clip sin mover sus bordes (S)', 's'],
  ['silenciar', '🔇', 'Silenciar', 'Tocá un clip para silenciarlo (T)', 't'],
  ['borrar', '🧽', 'Borrar', 'Tocá un clip para sacarlo (D). También con clic derecho', 'd'],
  ['auto', '📈', 'Volumen', 'Dibujá cómo sube y baja el volumen de una pista (A)', 'a'],
];

export class Playlist {
  /** h: seek(t), cambio(), sel(), doble(item), patron(id), pista(tipo, id), tecla(accion), libre() */
  constructor(eng, { canvas, cab, scroll }, h) {
    Object.assign(this, { eng, c: canvas, g: canvas.getContext('2d'), cab, scroll, h });
    this.t0 = -0.4; this.pps = 0; // segundo de la izquierda y píxeles por segundo
    this.sel = new Set();
    this.tool = 'mover';
    this.snap = 1; // en tiempos; 0 = libre
    this.drag = null;
    this.dedos = new Map();
    this.pista = null;
    const c = canvas;
    c.addEventListener('pointerdown', (e) => this.down(e));
    c.addEventListener('pointermove', (e) => this.move(e));
    c.addEventListener('pointerup', (e) => this.up(e));
    c.addEventListener('pointercancel', (e) => { this.dedos.delete(e.pointerId); this.drag = null; });
    c.addEventListener('contextmenu', (e) => e.preventDefault());
    // en el celular: si el dedo cae sobre un clip se arrastra el clip, si no la página se mueve
    c.addEventListener('touchstart', (e) => {
      const t = e.touches[0], r = c.getBoundingClientRect();
      if (e.touches.length > 1 || this.itemEn(t.clientX - r.left, t.clientY - r.top) || t.clientY - r.top < REGLA || this.tool === 'auto') e.preventDefault();
    }, { passive: false });
    c.addEventListener('dblclick', (e) => { const it = this.itemEn(...this.xy(e)); if (it && this.tool === 'mover') h.doble(it); });
    c.addEventListener('wheel', (e) => {
      if (e.ctrlKey) { e.preventDefault(); this.zoom(e.deltaY < 0 ? 1.25 : 0.8, this.xy(e)[0]); } else if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) { e.preventDefault(); this.correr(((e.deltaX || e.deltaY) / this.pps)); }
    }, { passive: false });
    scroll.addEventListener('input', () => { this.t0 = -0.4 + (scroll.value / 1000) * Math.max(0, this.largo() - this.span()); this.quieto = performance.now(); });
  }

  // ---------- filas, tiempo y píxeles ----------
  filas() {
    const f = [{ k: 'song', tipo: 'song', h: FILA }];
    for (const v of this.eng.voces) f.push({ k: 'v' + v.id, tipo: 'voz', v, h: FILA });
    if (this.rec != null) f.push({ k: 'rec', tipo: 'rec', h: FILA });
    for (const p of this.eng.patrones) f.push({ k: 'p' + p.id, tipo: 'pat', p, h: FPAT });
    let y = REGLA;
    for (const r of f) { r.y = y; y += r.h; }
    return f;
  }
  alto() { const f = this.filas(), u = f[f.length - 1]; return u.y + u.h; }
  largo() { return Math.max(this.eng.duration() + 8, 24) + 0.4; }
  span() { return this.c.clientWidth / this.pps; }
  X(t) { return (t - this.t0) * this.pps; }
  T(x) { return this.t0 + x / this.pps; }
  correr(dt) { this.t0 = Math.max(-0.4, Math.min(Math.max(-0.4, this.largo() - this.span() - 0.4), this.t0 + dt)); this.quieto = performance.now(); }
  zoom(k, x = this.c.clientWidth / 2) {
    const t = this.T(x), min = this.c.clientWidth / this.largo();
    this.pps = Math.max(min, Math.min(600, this.pps * k));
    this.t0 = t - x / this.pps;
    this.correr(0);
  }
  encuadrar() { this.pps = this.c.clientWidth / this.largo(); this.t0 = -0.4; }
  /** Lleva un segundo a la línea de grilla más cercana. */
  iman(t, libre) {
    if (!this.snap || libre) return t;
    return this.eng.tOf(Math.round(this.eng.bOf(t) / this.snap) * this.snap);
  }

  // ---------- clips ----------
  items() {
    const e = this.eng, out = [], f = this.filas();
    const fila = (k) => f.find((r) => r.k === k);
    if (e.track) out.push({ k: 'song', tipo: 'song', fila: f[0], a: 0, b: e.track.buffer.duration, color: '#35b8a0', mute: e.stSong.mute });
    for (const t of e.takes) { const r = fila('v' + t.voz); if (r) out.push({ k: 't' + t.id, tipo: 'take', o: t, fila: r, a: e.start(t), b: e.end(t), color: r.v.color, mute: t.mute || r.v.st.mute }); }
    for (const c of e.pclips) { const r = fila('p' + c.p); if (r) out.push({ k: 'c' + c.id, tipo: 'pat', o: c, fila: r, a: e.tOf(c.b), b: e.tOf(c.b + c.l), color: r.p.color, mute: c.mute }); }
    return out;
  }
  itemEn(x, y) {
    let r = null;
    for (const it of this.items()) {
      if (y < it.fila.y || y >= it.fila.y + it.fila.h) continue;
      const a = this.X(it.a), b = Math.max(a + 10, this.X(it.b));
      if (x >= a - 3 && x <= b + 3) r = { ...it, borde: it.tipo === 'song' ? '' : x > b - 11 && b - a > 26 ? 'der' : x < a + 11 && b - a > 26 ? 'izq' : '' };
    }
    return r;
  }
  elegidos() { return this.items().filter((i) => this.sel.has(i.k)); }
  elegir(k, sumar) {
    if (!sumar) { if (this.sel.has(k)) return this.h.sel(); this.sel.clear(); } else if (this.sel.has(k)) { this.sel.delete(k); this.h.sel(); return undefined; }
    if (k) this.sel.add(k);
    return this.h.sel();
  }

  // ---------- acciones ----------
  borrar(items = this.elegidos()) {
    for (const i of items) {
      if (i.tipo === 'take') this.eng.borrarClip(i.o.id);
      else if (i.tipo === 'pat') this.eng.pclips = this.eng.pclips.filter((c) => c.id !== i.o.id);
      this.sel.delete(i.k);
    }
    if (items.length) { this.h.sel(); this.h.cambio(); }
  }
  silenciar(items = this.elegidos()) {
    for (const i of items) if (i.o) i.o.mute = !i.o.mute;
    if (items.length) this.h.cambio();
  }
  cortar(items, t) {
    const e = this.eng;
    let n = 0;
    for (const i of items) {
      if (t < i.a + 0.05 || t > i.b - 0.05) continue;
      if (i.tipo === 'take') {
        const o = i.o, at = t - e.origin(o), ed = o.edit;
        const otro = e.nuevoClip({ ...o, id: undefined, fi: 0, edit: { in: at, out: ed.out, sil: ed.sil.filter(([, b]) => b > at) } });
        o.edit = { in: ed.in, out: at, sil: cleanEdit(ed).sil.filter(([a]) => a < at) };
        o.fo = 0;
        e.rebuildTake(o);
        this.sel.clear(); this.sel.add('t' + otro.id);
      } else if (i.tipo === 'pat') {
        const o = i.o, x = e.bOf(t) - o.b, largo = e.patron(o.p).pasos / 4;
        const otro = { ...o, id: e.nextId++, b: o.b + x, l: o.l - x, d: ((o.d || 0) + x) % largo };
        o.l = x;
        e.pclips.push(otro);
        this.sel.clear(); this.sel.add('c' + otro.id);
      } else continue;
      n++;
    }
    if (n) { this.h.sel(); this.h.cambio(); }
    return n;
  }
  /** Repite lo elegido justo después, respetando la grilla. */
  duplicar(items = this.elegidos()) {
    items = items.filter((i) => i.o);
    if (!items.length) return;
    const e = this.eng, spb = 60 / e.bpm;
    let d = Math.max(...items.map((i) => i.b)) - Math.min(...items.map((i) => i.a));
    if (this.snap) d = Math.ceil(d / spb / this.snap - 0.02) * this.snap * spb;
    this.sel.clear();
    for (const i of items) {
      if (i.tipo === 'take') this.sel.add('t' + e.nuevoClip({ ...i.o, id: undefined, trackStart: i.o.trackStart + d }).id);
      else { const c = { ...i.o, id: e.nextId++, b: i.o.b + d / spb }; e.pclips.push(c); this.sel.add('c' + c.id); }
    }
    this.h.sel(); this.h.cambio();
  }
  ponerPatron(id, t, largo) {
    const e = this.eng, p = e.patron(id), c = { id: e.nextId++, p: id, b: e.bOf(t), l: largo || p.pasos / 4, d: 0, mute: false };
    e.pclips.push(c);
    this.sel.clear(); this.sel.add('c' + c.id);
    this.h.sel(); this.h.cambio();
    return c;
  }

  // ---------- gestos ----------
  /** Posición del puntero dentro del canvas. */
  xy(e) { const r = this.c.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; }
  down(e) {
    if (!this.h.libre()) return;
    const [x, y] = this.xy(e);
    this.c.setPointerCapture(e.pointerId);
    this.dedos.set(e.pointerId, x);
    if (this.dedos.size === 2) { const [a, b] = [...this.dedos.values()]; this.drag = { tipo: 'pellizco', d: Math.max(20, Math.abs(a - b)) }; return; }
    if (y < REGLA) {
      const l = this.eng.loop;
      if (l.on && Math.abs(this.X(l.a) - x) < 12) this.drag = { tipo: 'bucle', fijo: l.b };
      else if (l.on && Math.abs(this.X(l.b) - x) < 12) this.drag = { tipo: 'bucle', fijo: l.a };
      else if (e.shiftKey) this.drag = { tipo: 'bucle', fijo: this.iman(this.T(x)) };
      else { this.drag = { tipo: 'regla' }; this.h.seek(Math.max(0, this.T(x))); }
      return;
    }
    if (this.tool === 'auto') { this.downAuto(e, x, y); return; }
    const it = this.itemEn(x, y);
    if (it) {
      if (e.button === 2 || this.tool === 'borrar') { if (it.o) this.borrar([it]); else this.h.toast('La canción se saca desde Ajustes → proyecto nuevo, o subiendo otra'); return; }
      if (this.tool === 'silenciar') { if (it.o) this.silenciar([it]); else { this.eng.stSong.mute = !this.eng.stSong.mute; this.h.cambio(); } return; }
      if (this.tool === 'cortar') {
        if (!it.o) { this.h.toast('Para cortar la canción usá ✂️ en su panel: así las voces se corren con ella'); return; }
        if (!this.cortar([it], this.iman(this.T(x), e.altKey)) && !this.cortar([it], this.T(x))) this.h.toast('Cortá un poco más adentro del clip');
        return;
      }
      this.elegir(it.k, e.shiftKey || e.ctrlKey);
      if (it.o && this.sel.has(it.k)) this.drag = { tipo: this.tool === 'deslizar' ? 'deslizar' : it.borde || 'mover', it, x, y, todos: this.elegidos().filter((i) => i.o), mod: new Map(), movio: false };
      return;
    }
    const r = this.filas().find((f) => y >= f.y && y < f.y + f.h);
    if (this.tool === 'dibujar' && r?.tipo === 'pat' && e.button === 0) {
      const b = this.eng.bOf(this.T(x)), s = this.snap || 0.25;
      const c = this.ponerPatron(r.p.id, this.eng.tOf(Math.floor(b / s + 1e-6) * s));
      this.drag = { tipo: 'mover', it: this.items().find((i) => i.k === 'c' + c.id), x, y, todos: this.elegidos(), mod: new Map(), movio: false };
      return;
    }
    this.drag = { tipo: 'vista', x, t0: this.t0, movio: false, r };
  }

  move(e) {
    const [x, y] = this.xy(e), d = this.drag, eng = this.eng;
    if (this.dedos.has(e.pointerId)) this.dedos.set(e.pointerId, x);
    if (!d) {
      if (e.pointerType === 'mouse') { const it = y > REGLA && this.itemEn(x, y); this.c.style.cursor = y < REGLA ? 'col-resize' : it?.borde && (this.tool === 'mover' || this.tool === 'dibujar') ? 'ew-resize' : it ? { mover: 'grab', cortar: 'text', borrar: 'not-allowed' }[this.tool] || 'pointer' : 'default'; }
      return;
    }
    if (d.tipo === 'pellizco') {
      if (this.dedos.size < 2) return;
      const [a, b] = [...this.dedos.values()], n = Math.max(20, Math.abs(a - b));
      this.zoom(n / d.d, (a + b) / 2); d.d = n;
      return;
    }
    if (d.tipo === 'regla') { this.h.seek(Math.max(0, this.T(x))); return; }
    if (d.tipo === 'bucle') { const t = Math.max(0, this.iman(this.T(x), e.altKey)); eng.loop = { on: true, a: Math.min(t, d.fijo), b: Math.max(t, d.fijo) }; d.movio = true; return; }
    if (d.tipo === 'auto') { this.moveAuto(e, x, y); return; }
    if (Math.abs(x - d.x) > 4 || (d.y != null && Math.abs(y - d.y) > 8)) d.movio = true;
    if (!d.movio) return;
    if (d.tipo === 'vista') { this.t0 = d.t0; this.correr((d.x - x) / this.pps); return; }
    const dt = (x - d.x) / this.pps, spb = 60 / eng.bpm;
    d.mod.clear();
    if (d.tipo === 'mover') {
      const min = Math.min(...d.todos.map((i) => i.a));
      let k = this.iman(d.it.a + dt, e.altKey) - d.it.a;
      if (min + k < 0) k = Math.max(k, Math.min(0, -min));
      const r = d.todos.length === 1 && d.it.tipo === 'take' ? this.filas().find((f) => f.tipo === 'voz' && y >= f.y && y < f.y + f.h) : null;
      for (const i of d.todos) d.mod.set(i.k, { a: i.a + k, b: i.b + k, dt: k, fila: r || i.fila });
    } else if (d.tipo === 'izq' || d.tipo === 'der') {
      const i = d.it, o = i.o;
      let a = i.a, b = i.b;
      if (d.tipo === 'izq') {
        a = Math.min(b - 0.08, this.iman(i.a + dt, e.altKey));
        if (i.tipo === 'take') a = Math.max(a, eng.origin(o)); else a = Math.max(a, 0, i.a - (o.d || 0) * spb);
      } else {
        b = Math.max(a + (i.tipo === 'pat' ? spb / 4 : 0.08), this.iman(i.b + dt, e.altKey));
        if (i.tipo === 'take') b = Math.min(b, eng.origin(o) + eng.rawDuration(o));
      }
      d.mod.set(i.k, { a, b, fila: i.fila });
    } else if (d.tipo === 'deslizar') {
      const i = d.it, o = i.o;
      if (i.tipo === 'take') {
        const out = o.edit.out ?? eng.rawDuration(o);
        d.mod.set(i.k, { a: i.a, b: i.b, fila: i.fila, slip: Math.max(out - eng.rawDuration(o), Math.min(o.edit.in, dt)) });
      } else d.mod.set(i.k, { a: i.a, b: i.b, fila: i.fila, slip: this.snap ? Math.round(dt / spb / Math.min(this.snap, 1)) * Math.min(this.snap, 1) * spb : dt });
    }
  }

  up(e) {
    const d = this.drag, eng = this.eng, spb = 60 / eng.bpm;
    this.dedos.delete(e.pointerId);
    if (d?.tipo === 'pellizco') { if (!this.dedos.size) this.drag = null; return; }
    this.drag = null;
    if (!d) return;
    if (d.tipo === 'vista') {
      if (d.movio) return;
      this.elegir(null);
      this.h.seek(Math.max(0, this.iman(this.T(d.x), e.altKey)));
      return;
    }
    if (d.tipo === 'bucle' || d.tipo === 'auto') { if (eng.loop.b - eng.loop.a < 0.1) eng.loop.on = false; this.h.cambio(); return; }
    if (!d.mod || !d.movio || !d.mod.size) return;
    for (const i of d.todos) {
      const m = d.mod.get(i.k), o = i.o;
      if (!m) continue;
      if (i.tipo === 'take') {
        if (d.tipo === 'mover') { o.trackStart += m.dt; o.voz = m.fila.v.id; continue; }
        const og = eng.origin(o), out = o.edit.out ?? eng.rawDuration(o);
        if (d.tipo === 'izq') o.edit.in = Math.max(0, m.a - og);
        else if (d.tipo === 'der') o.edit.out = Math.min(eng.rawDuration(o), m.b - og);
        else { o.trackStart += m.slip; o.edit.in -= m.slip; o.edit.out = out - m.slip; }
        eng.rebuildTake(o);
      } else {
        const largo = eng.patron(o.p).pasos / 4;
        if (d.tipo === 'mover') o.b = Math.round((o.b + m.dt / spb) * 1e6) / 1e6;
        else if (d.tipo === 'izq') { const x = (m.a - i.a) / spb; o.b += x; o.l -= x; o.d = (((o.d || 0) + x) % largo + largo) % largo; } else if (d.tipo === 'der') o.l = (m.b - m.a) / spb;
        else o.d = (((o.d || 0) - m.slip / spb) % largo + largo) % largo;
      }
    }
    this.h.sel(); this.h.cambio();
  }

  // ---------- curva de volumen ----------
  stDe(r) { return r.tipo === 'song' ? this.eng.stSong : r.tipo === 'voz' ? r.v.st : null; }
  vaY(r, v) { return r.y + r.h - 5 - (v / TOPE) * (r.h - 10); }
  downAuto(e, x, y) {
    const r = this.filas().find((f) => y >= f.y && y < f.y + f.h), st = r && this.stDe(r);
    if (!st) { this.h.toast('El volumen se dibuja sobre la canción o sobre una pista de voz'); return; }
    let p = st.auto.find((a) => Math.abs(this.X(a.t) - x) < 13 && Math.abs(this.vaY(r, a.v) - y) < 15);
    if (p && (e.button === 2 || e.detail >= 2)) { st.auto.splice(st.auto.indexOf(p), 1); this.h.cambio(); return; }
    if (e.button === 2) return;
    if (!p) {
      p = { t: Math.max(0, this.T(x)), v: 1 };
      st.auto.push(p);
    }
    this.drag = { tipo: 'auto', p, st, r };
    this.moveAuto(e, x, y);
  }
  moveAuto(e, x, y) {
    const { p, st, r } = this.drag;
    p.t = Math.max(0, this.T(x));
    p.v = Math.max(0, Math.min(TOPE, ((r.y + r.h - 5 - y) / (r.h - 10)) * TOPE));
    if (Math.abs(p.v - 1) < 0.05) p.v = 1;
    st.auto.sort((a, b) => a.t - b.t);
  }

  // ---------- dibujo ----------
  /** Los nombres de las pistas, a la izquierda. Solo se rearman si algo cambió. */
  cabeceras() {
    const e = this.eng, ppal = e.unidades()[0]?.id;
    const f = this.filas();
    const firma = JSON.stringify([f.map((r) => [r.k, r.v?.name, r.v?.color, r.p?.name, r.p?.color, this.stDe(r)?.mute, this.stDe(r)?.solo]), ppal, this.pista, e.patSel]);
    if (firma === this.firma) return;
    this.firma = firma;
    this.cab.innerHTML = '';
    const mk = (tag, cls, txt, tit) => { const n = document.createElement(tag); n.className = cls; if (txt != null) n.textContent = txt; if (tit) n.title = tit; return n; };
    this.cab.appendChild(mk('div', 'cab regla'));
    for (const r of f) {
      const d = mk('div', `cab ${r.tipo}` + (this.pista === r.k ? ' sel' : ''));
      d.style.height = r.h + 'px';
      d.style.setProperty('--c', r.v?.color || r.p?.color || (r.tipo === 'rec' ? '#f0506e' : '#35b8a0'));
      const nom = mk('button', 'nom', { song: 'Canción', voz: r.v?.name, pat: r.p?.name, rec: 'Grabando' }[r.tipo]);
      nom.addEventListener('click', () => (r.tipo === 'pat' ? this.h.patron(r.p.id) : this.h.pista(r.k)));
      d.appendChild(nom);
      const st = this.stDe(r);
      if (st) {
        const bs = mk('div', 'bs');
        if (r.tipo === 'voz') {
          const b = mk('button', 'mb estrella' + (ppal === r.k ? ' on' : ''), '★', 'Ponerla en el centro de la pantalla');
          b.addEventListener('click', () => { e.principal = r.k; this.h.cambio(false); });
          bs.appendChild(b);
        }
        for (const [k, l, t] of [['mute', 'M', 'Silenciar'], ['solo', 'S', 'Escuchar solo esta']]) {
          const b = mk('button', `mb ${k}` + (st[k] ? ' on' : ''), l, t);
          b.addEventListener('click', () => { st[k] = !st[k]; this.h.cambio(false); });
          bs.appendChild(b);
        }
        d.appendChild(bs);
      }
      this.cab.appendChild(d);
    }
  }

  dibujar(time, recFrom) {
    this.rec = recFrom;
    const c = this.c, g = this.g, e = this.eng, W = c.clientWidth;
    if (!W) return;
    if (!this.pps) this.encuadrar();
    this.pps = Math.max(this.pps, W / this.largo());
    this.cabeceras();
    const H = this.alto(), dpr = window.devicePixelRatio || 1;
    if (c.width !== Math.round(W * dpr) || c.height !== Math.round(H * dpr)) { c.width = Math.round(W * dpr); c.height = Math.round(H * dpr); c.style.height = H + 'px'; }
    // seguir al cabezal
    if (e.playing && !e.patMode && !this.drag && performance.now() - (this.quieto || 0) > 2500) {
      const x = this.X(time);
      if (x > W * 0.9 || x < 0) this.t0 = Math.max(-0.4, time - this.span() * 0.1);
    }
    if (!this.scroll.matches(':active')) this.scroll.value = Math.round(((this.t0 + 0.4) / Math.max(0.01, this.largo() - this.span())) * 1000);
    this.scroll.disabled = this.largo() - this.span() < 0.05;

    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.fillStyle = '#effcf8'; g.fillRect(0, 0, W, H);
    const filas = this.filas();
    filas.forEach((r, i) => { g.fillStyle = r.tipo === 'pat' ? (i % 2 ? '#f6f1ff' : '#faf7ff') : i % 2 ? '#e4f8f1' : '#effcf8'; g.fillRect(0, r.y, W, r.h); });

    // grilla de compases
    g.fillStyle = '#12403b'; g.fillRect(0, 0, W, REGLA);
    const pxb = (60 / e.bpm) * this.pps;
    const paso = [0.25, 1, 4, 8, 16, 32, 64, 128].find((s) => s * pxb >= 11) || 256;
    const rot = [4, 8, 16, 32, 64, 128].find((s) => s * pxb >= 38) || 256;
    const b0 = Math.floor(e.bOf(this.t0) / paso) * paso;
    g.font = '800 12px Nunito, "Segoe UI", sans-serif'; g.textBaseline = 'middle';
    for (let b = b0; ; b += paso) {
      const x = Math.round(this.X(e.tOf(b))) + 0.5;
      if (x > W) break;
      const comp = Math.abs(b % 4) < 1e-6;
      g.fillStyle = comp ? 'rgba(18,64,59,.32)' : Math.abs(b % 1) < 1e-6 ? 'rgba(18,64,59,.14)' : 'rgba(18,64,59,.07)';
      g.fillRect(x, REGLA, 1, H - REGLA);
      if (Math.abs(b % rot) < 1e-6 && this.X(e.tOf(b)) >= -2) { g.fillStyle = '#8fe5cf'; g.fillRect(x, REGLA - 9, 1, 9); if (e.tOf(b) > -0.01) { g.fillStyle = '#fff'; g.fillText(String(Math.round(b / 4) + 1), x + 4, REGLA / 2); } }
    }
    // bucle
    if (e.loop.on) {
      const a = this.X(e.loop.a), b = this.X(e.loop.b);
      g.fillStyle = 'rgba(242,184,75,.16)'; g.fillRect(a, REGLA, b - a, H - REGLA);
      g.fillStyle = '#f2b84b'; g.fillRect(a, REGLA - 8, b - a, 8);
      for (const x of [a, b]) { g.beginPath(); g.roundRect(x - 5, 4, 10, REGLA - 4, 4); g.fill(); }
    }
    if (!e.track) { g.fillStyle = '#3d6b65'; g.font = '700 13px Nunito, "Segoe UI", sans-serif'; g.fillText('Subí una canción, o armá tu base en Ritmo', 10, REGLA + FILA / 2); }

    for (const it of this.items()) this.clip(g, it, W);

    // curvas de volumen
    for (const r of filas) {
      const st = this.stDe(r);
      if (!st || (!st.auto.length && this.tool !== 'auto')) continue;
      g.strokeStyle = '#12403b'; g.lineWidth = 2; g.globalAlpha = this.tool === 'auto' ? 1 : 0.45;
      g.beginPath();
      g.moveTo(0, this.vaY(r, valorAuto(st.auto, this.t0)));
      for (const p of st.auto) g.lineTo(this.X(p.t), this.vaY(r, p.v));
      g.lineTo(W, this.vaY(r, valorAuto(st.auto, this.T(W))));
      g.stroke();
      if (this.tool === 'auto') for (const p of st.auto) { g.fillStyle = '#f2b84b'; g.beginPath(); g.arc(this.X(p.t), this.vaY(r, p.v), 6, 0, 7); g.fill(); g.stroke(); }
      g.globalAlpha = 1;
    }
    // lo que se está grabando
    if (recFrom != null) {
      const r = filas.find((f) => f.tipo === 'rec'), x = this.X(recFrom);
      g.fillStyle = 'rgba(240,80,110,.85)';
      g.beginPath(); g.roundRect(x, r.y + 3, Math.max(3, this.X(time) - x), r.h - 6, 7); g.fill();
    }
    // cabezal
    if (!e.patMode) {
      const x = Math.round(this.X(time)) + 0.5;
      g.fillStyle = recFrom != null ? '#f0506e' : '#5ad1b4';
      g.beginPath(); g.moveTo(x - 7, 2); g.lineTo(x + 7, 2); g.lineTo(x, 13); g.fill();
      g.fillStyle = recFrom != null ? '#f0506e' : '#12403b';
      g.fillRect(x - 1, REGLA, 2, H - REGLA);
      g.fillStyle = recFrom != null ? '#f0506e' : '#5ad1b4'; g.fillRect(x - 1, 10, 2, REGLA - 10);
    }
  }

  clip(g, it, W) {
    const e = this.eng, m = this.drag?.mod?.get(it.k);
    const a = m ? m.a : it.a, b = m ? m.b : it.b, r = m ? m.fila : it.fila;
    const x0 = this.X(a), x1 = Math.max(x0 + 4, this.X(b)), y = r.y + 3, h = r.h - 6;
    if (x1 < 0 || x0 > W) return;
    const izq = Math.max(-10, x0), der = Math.min(W + 10, x1);
    g.save();
    g.globalAlpha = it.mute ? 0.32 : 1;
    g.beginPath(); g.roundRect(x0, y, x1 - x0, h, 7); g.clip();
    g.fillStyle = it.color; g.fillRect(izq, y, der - izq, h);
    g.fillStyle = 'rgba(18,64,59,.62)';
    const mid = y + h / 2 + 5, amp = h / 2 - 7;
    if (it.tipo === 'pat') {
      const p = e.patron(it.o.p), largo = p.pasos / 4, spb = 60 / e.bpm;
      const d = (it.o.d || 0) + (m && this.drag.tipo === 'izq' ? (a - it.a) / spb : 0) - (m?.slip || 0) / spb;
      const ids = Object.keys(p.f).filter((k) => p.f[k].length);
      for (let k = Math.floor(d / largo); (k * largo - d) * spb < b - a; k++) {
        const xb = x0 + (k * largo - d) * spb * this.pps;
        if (xb > W || xb + largo * spb * this.pps < 0) continue;
        if (k * largo > d) { g.fillStyle = 'rgba(255,255,255,.75)'; g.fillRect(xb, y, 1.5, h); g.fillStyle = 'rgba(18,64,59,.62)'; }
        ids.forEach((id, i) => { for (const n of p.f[id]) if (n.s < p.pasos) g.fillRect(xb + (n.s / 4) * spb * this.pps, y + 5 + (i * (h - 10)) / Math.max(1, ids.length), Math.max(1.5, (n.l / 4) * spb * this.pps - 1), Math.max(2, (h - 10) / ids.length - 1)); });
      }
    } else if (it.tipo === 'song') {
      const pk = e.track.peaks;
      for (let x = Math.max(0, x0); x < der; x += 2) { const v = pk[Math.min(pk.length - 1, Math.floor(((x - x0) / (x1 - x0)) * pk.length))]; g.fillRect(x, mid - v * amp, 1.4, Math.max(1, v * amp * 2)); }
    } else {
      // al estirar o deslizar se ve cómo va quedando la onda
      const t = it.o, off = m && this.drag.tipo !== 'mover' ? a - it.a - (m.slip || 0) : 0;
      for (let x = Math.max(0, x0); x < der; x += 2) {
        const v = t.env[Math.floor(((x - x0) / this.pps + off) * 50)] || 0;
        g.fillRect(x, mid - v * amp, 1.4, Math.max(1, v * amp * 2));
      }
      g.strokeStyle = 'rgba(18,64,59,.8)'; g.lineWidth = 1.5;
      if (t.fi) { g.beginPath(); g.moveTo(x0, y + h); g.lineTo(x0 + t.fi * this.pps, y); g.stroke(); }
      if (t.fo) { g.beginPath(); g.moveTo(x1, y + h); g.lineTo(x1 - t.fo * this.pps, y); g.stroke(); }
    }
    // nombre
    g.font = '800 11px Nunito, "Segoe UI", sans-serif'; g.textBaseline = 'top';
    let txt = it.tipo === 'song' ? e.track.name : it.tipo === 'pat' ? '' : (it.o.videoBlob ? '🎥 ' : '🎙️ ') + r.v.name + (it.o.tono ? ` ${it.o.tono > 0 ? '+' : ''}${it.o.tono}` : '');
    if (it.mute) txt = '🔇 ' + txt;
    g.fillStyle = '#12403b';
    if (txt && x1 - x0 > 30) g.fillText(txt, Math.max(x0, 0) + 6, y + 3);
    g.restore();
    if (this.sel.has(it.k)) {
      g.strokeStyle = '#12403b'; g.lineWidth = 3;
      g.beginPath(); g.roundRect(x0 + 1, y + 1, x1 - x0 - 2, h - 2, 6); g.stroke();
      if (it.o && x1 - x0 > 26) { g.fillStyle = '#12403b'; for (const x of [x0 + 5, x1 - 7]) g.fillRect(x, y + h / 2 - 7, 2.5, 14); }
    }
  }
}

export function fmt(s, tenths = false) {
  s = Math.max(0, s);
  const m = Math.floor(s / 60);
  const r = s - m * 60;
  return tenths ? `${m}:${r.toFixed(1).padStart(4, '0')}` : `${m}:${String(Math.floor(r)).padStart(2, '0')}`;
}
