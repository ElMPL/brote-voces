// Ventana del mezclador: una tira por canal, con medidor, y el panel de efectos.
import { PRESETS_FX, FX0 } from './fx.js';

const db = (v) => (v <= 0.001 ? '−∞' : (20 * Math.log10(v)).toFixed(1).replace('-', '−')) + ' dB';
const PERILLAS = [
  ['corte', 'Corte de graves', 0, 600, 5, (v) => (v ? v + ' Hz' : 'no')],
  ['graves', 'Graves', -18, 18, 0.5, (v) => v + ' dB'],
  ['medios', 'Medios', -18, 18, 0.5, (v) => v + ' dB'],
  ['agudos', 'Agudos', -18, 18, 0.5, (v) => v + ' dB'],
  ['drive', 'Saturación', 0, 1, 0.01, (v) => Math.round(v * 100) + '%'],
  ['comp', 'Compresor', 0, 1, 0.01, (v) => Math.round(v * 100) + '%'],
  ['eco', 'Eco', 0, 1, 0.01, (v) => Math.round(v * 100) + '%'],
  ['rev', 'Reverb', 0, 1, 0.01, (v) => Math.round(v * 100) + '%'],
];

export class Mixer {
  constructor(eng, { tiras, fx }, h) {
    Object.assign(this, { eng, el: tiras, fxEl: fx, h });
    this.sel = 'master';
    this.med = new Map();
  }
  canales() {
    const e = this.eng;
    return [
      { id: 'master', name: 'Máster', color: '#12403b', st: e.stMaster },
      { id: 'song', name: 'Canción', color: '#35b8a0', st: e.stSong },
      ...e.voces.map((v) => ({ id: 'v' + v.id, name: v.name, color: v.color, st: v.st })),
      ...e.canales.map((c) => ({ id: 'c' + c.id, name: c.name, color: c.color, st: c.st })),
    ];
  }
  render() {
    const cs = this.canales();
    if (!cs.some((c) => c.id === this.sel)) this.sel = 'master';
    this.el.innerHTML = '';
    this.med.clear();
    for (const c of cs) {
      const d = document.createElement('div');
      d.className = 'tira' + (c.id === this.sel ? ' sel' : '') + (c.id === 'master' ? ' master' : '');
      d.style.setProperty('--c', c.color);
      const con = Object.values(c.st.fx).some(Boolean);
      d.innerHTML = `<button class="tnom"></button>
        <div class="fader"><input type="range" class="vol" min="0" max="1.5" step="0.01" aria-label="Volumen" title="Volumen (doble clic: normal)"><div class="medidor"><i></i></div></div>
        <output></output>
        <input type="range" class="pan" min="-1" max="1" step="0.05" aria-label="Paneo" title="Izquierda / derecha (doble clic: centro)">
        <div class="bs">${c.id === 'master' ? '' : `<button class="mb mute ${c.st.mute ? 'on' : ''}" title="Silenciar">M</button><button class="mb solo ${c.st.solo ? 'on' : ''}" title="Escuchar solo este">S</button>`}<button class="mb fx ${con ? 'on' : ''}" title="Efectos">FX</button></div>`;
      const q = (s) => d.querySelector(s);
      q('.tnom').textContent = c.name;
      const vol = q('.vol'), out = q('output'), pan = q('.pan');
      vol.value = c.st.vol; out.textContent = db(c.st.vol); pan.value = c.st.pan;
      const setVol = () => { c.st.vol = Number(vol.value); out.textContent = db(c.st.vol); this.h.suave(); };
      vol.addEventListener('input', setVol);
      vol.addEventListener('dblclick', () => { vol.value = 1; setVol(); });
      const setPan = () => { c.st.pan = Math.abs(pan.value) < 0.06 ? 0 : Number(pan.value); this.h.suave(); };
      pan.addEventListener('input', setPan);
      pan.addEventListener('dblclick', () => { pan.value = 0; setPan(); });
      q('.mute')?.addEventListener('click', () => { c.st.mute = !c.st.mute; this.h.cambio(false); });
      q('.solo')?.addEventListener('click', () => { c.st.solo = !c.st.solo; this.h.cambio(false); });
      const elegir = () => { this.sel = c.id; this.render(); };
      q('.fx').addEventListener('click', elegir);
      q('.tnom').addEventListener('click', elegir);
      this.med.set(c.id, { el: q('.medidor i'), v: 0 });
      this.el.appendChild(d);
    }
    this.renderFx(cs.find((c) => c.id === this.sel));
  }
  renderFx(c) {
    const el = this.fxEl;
    el.innerHTML = `<h3></h3><label class="campo-l">Ajuste listo <select><option value="">Elegir…</option>${PRESETS_FX.map((p, i) => `<option value="${i}">${p[0]}</option>`).join('')}</select></label><div class="perillas"></div>`;
    el.querySelector('h3').textContent = 'Efectos de ' + c.name;
    el.querySelector('select').addEventListener('change', (e) => { if (e.target.value === '') return; c.st.fx = { ...FX0, ...PRESETS_FX[e.target.value][1] }; if (c.id === 'master') c.st.fx.eco = c.st.fx.rev = 0; this.h.cambio(false); });
    const box = el.querySelector('.perillas');
    for (const [k, n, min, max, step, f] of PERILLAS) {
      if (c.id === 'master' && (k === 'eco' || k === 'rev')) continue;
      const l = document.createElement('label');
      l.innerHTML = `<span>${n}</span><input type="range" min="${min}" max="${max}" step="${step}"><output></output>`;
      const i = l.querySelector('input'), o = l.querySelector('output');
      i.value = c.st.fx[k]; o.textContent = f(c.st.fx[k]);
      const set = () => { c.st.fx[k] = Number(i.value); o.textContent = f(c.st.fx[k]); this.h.suave(); };
      i.addEventListener('input', set);
      i.addEventListener('dblclick', () => { i.value = 0; set(); });
      box.appendChild(l);
    }
    if (c.id === 'master') box.insertAdjacentHTML('beforeend', '<p class="ayuda">El máster tiene un limitador siempre puesto: aunque sumes muchas voces, no satura.</p>');
  }
  cuadro() {
    for (const [id, m] of this.med) {
      const t = id === 'master' ? this.eng.mz.master : this.eng.mz.tiras.get(id);
      const n = t && this.eng.playing ? t.nivel() : 0;
      m.v = Math.max(n, m.v * 0.88);
      const h = m.v < 0.001 ? 0 : Math.max(0, Math.min(100, 100 + (20 * Math.log10(m.v)) * 2));
      m.el.style.height = h.toFixed(0) + '%';
    }
  }
}
