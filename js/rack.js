// Ventana de ritmo: los canales (batería, instrumentos y pedazos de tu voz con
// su video) y los pasos de cada patrón.
import { BATERIA, INSTRUMENTOS } from './sonidos.js';
import { RITMOS, filasDeRitmo } from './ritmo.js';

const simple = (ns) => ns.every((n) => n.p === 60 && n.l === 1 && Number.isInteger(n.s));

export class Rack {
  /** h: cambio(audio), piano(canal), toast, voces() → clips para usar de sonido, usarClip(id) */
  constructor(eng, { barra, lista }, h) {
    Object.assign(this, { eng, barra, el: lista, h });
    this.pinta = null;
    document.addEventListener('pointerup', () => { if (this.pinta) { this.pinta = null; h.cambio(false); } });
  }
  render() { this.renderBarra(); this.renderLista(); }

  renderBarra() {
    const e = this.eng, p = e.patron(), b = this.barra;
    b.innerHTML = `
      <select class="pat" title="Patrón que estás editando" aria-label="Patrón"></select>
      <button class="mini nuevo" title="Patrón nuevo">＋</button>
      <button class="mini copia" title="Duplicar este patrón">⧉</button>
      <button class="mini saca" title="Borrar este patrón">✕</button>
      <input class="nompat" maxlength="20" aria-label="Nombre del patrón">
      <label>Pasos <select class="pasos"><option>16</option><option>32</option><option>48</option><option>64</option></select></label>
      <label>Swing <input type="range" class="sw" min="0" max="1" step="0.05"></label>
      <select class="ritmo" title="Carga un ritmo de batería en este patrón"><option value="">🥁 Ritmos listos…</option>${RITMOS.map((r, i) => `<option value="${i}">${r.n} (${r.bpm})</option>`).join('')}</select>
      <button class="btn chico poner">⬇ Poner en el cabezal</button>
      <button class="btn chico llenar">⬇ En toda la canción</button>`;
    const q = (s) => b.querySelector(s), sel = q('.pat');
    for (const x of e.patrones) { const o = document.createElement('option'); o.value = x.id; o.textContent = x.name; sel.appendChild(o); }
    sel.value = p.id;
    sel.addEventListener('change', () => { e.patSel = Number(sel.value); this.h.cambio(false); });
    q('.nuevo').addEventListener('click', () => { e.patSel = e.nuevoPatron().id; this.h.cambio(false); });
    q('.copia').addEventListener('click', () => { e.patSel = e.nuevoPatron({ name: p.name + ' bis', pasos: p.pasos, sw: p.sw, f: JSON.parse(JSON.stringify(p.f)) }).id; this.h.cambio(false); });
    q('.saca').addEventListener('click', () => { e.borrarPatron(p.id); this.h.cambio(false); });
    q('.nompat').value = p.name;
    q('.nompat').addEventListener('change', (ev) => { p.name = ev.target.value.trim() || p.name; this.h.cambio(false); });
    q('.pasos').value = p.pasos;
    q('.pasos').addEventListener('change', (ev) => { p.pasos = Number(ev.target.value); this.h.cambio(false); });
    q('.sw').value = p.sw;
    q('.sw').addEventListener('input', (ev) => { p.sw = Number(ev.target.value); this.h.suave(); });
    q('.ritmo').addEventListener('change', (ev) => { if (ev.target.value !== '') this.ritmo(RITMOS[ev.target.value]); });
    q('.poner').addEventListener('click', () => this.h.poner(p.id, false));
    q('.llenar').addEventListener('click', () => this.h.poner(p.id, true));
  }

  ritmo(r) {
    const e = this.eng, p = e.patron(), filas = filasDeRitmo(r);
    for (const c of e.canales) if (c.src.t === 'bat') delete p.f[c.id];
    for (const k in filas) {
      const c = e.canales.find((x) => x.src.t === 'bat' && x.src.k === k) || e.nuevoCanal({ t: 'bat', k });
      const rep = [];
      for (let o = 0; o < p.pasos; o += 16) for (const n of filas[k]) rep.push({ ...n, s: n.s + o });
      p.f[c.id] = rep;
    }
    p.sw = r.sw;
    if (/^Patrón \d+$/.test(p.name)) p.name = r.n;
    if (!e.track && !e.takes.length) e.bpm = r.bpm; // con canción manda el tempo de la canción
    this.h.cambio(false);
  }

  renderLista() {
    const e = this.eng, p = e.patron(), el = this.el;
    el.innerHTML = '';
    el.style.setProperty('--n', p.pasos);
    for (const c of e.canales) {
      const ns = (p.f[c.id] = p.f[c.id] || []);
      const cab = document.createElement('div');
      cab.className = 'canal' + (c.st.mute ? ' muda' : '');
      cab.style.setProperty('--c', c.color);
      cab.innerHTML = `<button class="led ${c.st.mute ? '' : 'on'}" title="Prender o silenciar"></button><button class="cnom" title="Escucharlo"></button>
        <input type="range" class="cvol" min="0" max="1.5" step="0.01" title="Volumen" aria-label="Volumen"><button class="mb piano" title="Abrir en el piano roll">🎹</button><button class="mb saca" title="Quitar este canal">✕</button>`;
      const q = (s) => cab.querySelector(s);
      q('.cnom').textContent = (c.src.t === 'voz' ? (e.data.get(c.src.dataId)?.videoBlob ? '🎥 ' : '🎙️ ') : '') + c.name;
      q('.led').addEventListener('click', () => { c.st.mute = !c.st.mute; this.h.cambio(false); });
      q('.cnom').addEventListener('click', () => e.probar(c.id));
      q('.cnom').addEventListener('dblclick', () => { const n = prompt('Nombre del canal', c.name); if (n?.trim()) { c.name = n.trim().slice(0, 20); this.h.cambio(false); } });
      q('.cvol').value = c.st.vol;
      q('.cvol').addEventListener('input', (ev) => { c.st.vol = Number(ev.target.value); this.h.suave(); });
      q('.piano').addEventListener('click', () => this.h.piano(c.id));
      q('.saca').addEventListener('click', () => { e.borrarCanal(c.id); this.h.cambio(false); });
      el.appendChild(cab);

      const fila = document.createElement('div');
      fila.className = 'pasos-fila';
      fila.style.setProperty('--c', c.color);
      if (simple(ns)) {
        for (let s = 0; s < p.pasos; s++) {
          const b = document.createElement('button');
          const on = ns.find((n) => n.s === s);
          b.className = 'paso' + (Math.floor(s / 4) % 2 ? ' par' : '') + (on ? ' on' : '');
          b.dataset.s = s;
          b.setAttribute('aria-label', `${c.name}, paso ${s + 1}`);
          if (on) b.style.setProperty('--v', on.v);
          const poner = (x) => {
            const i = ns.findIndex((n) => n.s === s);
            if (x && i < 0) ns.push({ s, l: 1, p: 60, v: 0.8 }); else if (!x && i >= 0) ns.splice(i, 1);
            b.classList.toggle('on', x); if (x) b.style.setProperty('--v', 0.8);
          };
          b.addEventListener('contextmenu', (ev) => ev.preventDefault());
          b.addEventListener('pointerdown', (ev) => { if (ev.pointerType !== 'mouse') return; this.pinta = { c: c.id, x: ev.button !== 2 && !b.classList.contains('on') }; poner(this.pinta.x); if (this.pinta.x && !e.playing) e.probar(c.id); });
          b.addEventListener('pointerenter', (ev) => { if (this.pinta?.c === c.id && ev.buttons) poner(this.pinta.x); });
          b.addEventListener('click', (ev) => { if (ev.pointerType === 'mouse') return; const x = !b.classList.contains('on'); poner(x); if (x && !e.playing) e.probar(c.id); this.h.cambio(false, true); });
          fila.appendChild(b);
        }
      } else {
        const cv = document.createElement('canvas');
        cv.className = 'mini-roll'; cv.width = p.pasos * 12; cv.height = 30;
        const g = cv.getContext('2d'), ps = ns.map((n) => n.p), lo = Math.min(...ps) - 1, hi = Math.max(...ps) + 1;
        g.fillStyle = '#12403b';
        for (const n of ns) g.fillRect(n.s * 12, 27 - ((n.p - lo) / (hi - lo)) * 24, Math.max(3, n.l * 12 - 1), 3);
        cv.title = 'Abrir en el piano roll';
        cv.addEventListener('click', () => this.h.piano(c.id));
        fila.appendChild(cv);
      }
      el.appendChild(fila);
    }
    const mas = document.createElement('select');
    mas.className = 'mas-canal';
    const vs = this.h.clips();
    mas.innerHTML = `<option value="">＋ Agregar sonido…</option><optgroup label="Batería">${BATERIA.map(([k, n]) => `<option value="bat:${k}">${n}</option>`).join('')}</optgroup>
      <optgroup label="Instrumentos (piano roll)">${INSTRUMENTOS.map(([k, n]) => `<option value="syn:${k}">${n}</option>`).join('')}</optgroup>
      ${vs.length ? '<optgroup label="Tus grabaciones, como golpe"></optgroup>' : ''}`;
    if (vs.length) for (const v of vs) { const o = document.createElement('option'); o.value = 'voz:' + v.id; o.textContent = v.name; mas.lastElementChild.appendChild(o); }
    mas.addEventListener('change', () => {
      const [t, k] = mas.value.split(':');
      if (!t) return;
      if (t === 'voz') this.h.usarClip(Number(k)); else { const c = e.nuevoCanal({ t, k }); this.h.cambio(false); e.probar(c.id); if (t === 'syn') this.h.toast('Tocá 🎹 para escribir la melodía'); }
    });
    el.appendChild(mas);
  }

  /** Marca el paso que está sonando. */
  cuadro(paso) {
    if (paso === this.pasoAnt) return;
    this.pasoAnt = paso;
    this.el.querySelectorAll('.paso.suena').forEach((b) => b.classList.remove('suena'));
    if (paso != null) this.el.querySelectorAll(`.paso[data-s="${paso}"]`).forEach((b) => b.classList.add('suena'));
  }
}
