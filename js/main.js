import { Engine, COLORES } from './engine.js';
import { Editor } from './editor.js';
import { Stage, FORMATOS } from './stage.js';
import { Playlist, HERRAMIENTAS, fmt } from './playlist.js';
import { Rack } from './rack.js';
import { PianoRoll } from './pianoroll.js';
import { Mixer } from './mixer.js';
import { tiraNueva } from './fx.js';
import { detectarTempo } from './ritmo.js';
import { BroteActor, drawBrote } from './brote.js';
import * as store from './store.js';
import { measureLoopback, measureClaps } from './calibrate.js';
import { wavBlob, exportVideo, download } from './export.js';

const $ = (s) => document.querySelector(s);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const TITULO = 'Brote Voces';

const eng = new Engine();
let stage, pl, rack, piano, mixer, editor;
const ui = {
  mode: 'idle', // idle | play | count | rec | busy | export
  tab: 'playlist',
  recMode: localStorage.getItem('modoGrabacion') || 'video',
  playFrom: 0,
  countdown: Number(localStorage.getItem('cuenta') ?? 3),
  micId: localStorage.getItem('micId') || '',
  camId: localStorage.getItem('camId') || '',
  semisTarget: 0,
  exportJob: null,
};
const libre = () => ui.mode === 'idle' || ui.mode === 'play';

// ---------- avisos ----------
let toastT;
function toast(msg, ms = 3200) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.add('on');
  clearTimeout(toastT);
  toastT = setTimeout(() => el.classList.remove('on'), ms);
}

const busyActor = new BroteActor();
function showBusy(text, progress = null) {
  $('#busyText').textContent = text;
  $('#busy').classList.add('on');
  $('#busyBar').parentElement.style.visibility = progress == null ? 'hidden' : 'visible';
  if (progress != null) $('#busyBar').style.width = Math.round(progress * 100) + '%';
  busyActor.set('dance');
}
function setBusyProgress(p) {
  $('#busyBar').parentElement.style.visibility = 'visible';
  $('#busyBar').style.width = Math.round(p * 100) + '%';
}
function hideBusy() { $('#busy').classList.remove('on'); }

// ---------- guardar y deshacer ----------
// Cada cambio queda asentado un instante después: así mover una perilla es un
// solo paso para deshacer. Se guarda el proyecto entero, sin las grabaciones.
let asentarT, ultimo = null;
const atras = [], adelante = [];
const clave = (e) => JSON.stringify({ ...e, nextId: 0, patSel: 0 });
function anotar() { clearTimeout(asentarT); asentarT = setTimeout(asentar, 300); }
function asentar() {
  clearTimeout(asentarT);
  const e = eng.estado();
  if (ultimo && clave(e) !== clave(ultimo)) {
    atras.push(ultimo);
    if (atras.length > 120) atras.shift();
    adelante.length = 0;
  }
  ultimo = e;
  guardar();
  updButtons();
}
function guardar() {
  const sr = {};
  for (const [id, d] of eng.data) sr[id] = d.sr;
  return store.set('meta', { ...eng.estado(), sr, pantalla: stage.opts }).catch((e) => console.warn('No se pudo guardar', e));
}
function historiaNueva() { atras.length = adelante.length = 0; ultimo = eng.estado(); guardar(); }

async function viajar(de, a) {
  if (!libre()) return;
  asentar();
  if (!de.length) return;
  const sonaba = ui.mode === 'play', t = eng.time(), pat = eng.patSel;
  if (sonaba) stopPlay(false);
  a.push(ultimo);
  ultimo = de.pop();
  ui.mode = 'busy';
  try { await eng.aplicar(ultimo, (p) => showBusy('Rehaciendo el tono…', p)); } catch (e) { console.error(e); }
  hideBusy();
  ui.mode = 'idle';
  if (eng.patron(pat)) eng.patSel = pat;
  ui.semisTarget = eng.semis;
  renderSemis();
  guardar();
  refresh();
  if (sonaba) { eng.pos = t; startPlay(); }
}
const deshacer = () => viajar(atras, adelante);
const rehacer = () => viajar(adelante, atras);

/** Algo cambió: se aplica a lo que suena, se anota y se redibuja. */
function cambio(audio = true, sinDibujar = false) {
  eng.syncMezcla();
  if (audio) eng.restart();
  anotar();
  if (!sinDibujar) refresh();
}
/** Cambios continuos (perillas): sin redibujar para no soltarlas. */
function suave() { eng.syncMezcla(); anotar(); }

/** Proyectos de la primera versión: cada voz pasa a ser una pista con un clip. */
function migrar(m) {
  const e = eng.estado();
  let id = Math.max(m.nextId || 1, e.nextId, ...(m.takes || []).map((t) => t.id + 1));
  const sr = {}, voces = [], takes = [];
  for (const t of m.takes || []) {
    const v = { id: id++, name: t.name, color: t.color, st: tiraNueva({ vol: t.volume ?? 1, mute: !!t.muted }) };
    voces.push(v);
    sr[t.dataId ?? t.id] = t.sampleRate;
    takes.push({ ...t, dataId: t.dataId ?? t.id, voz: v.id });
  }
  return { ...e, nextId: id, semis: m.semis || 0, track: m.track, stSong: tiraNueva({ vol: m.trackVolume ?? 1 }), voces, takes, sr };
}

async function restore() {
  let meta;
  try { meta = await store.get('meta'); } catch { return; }
  if (!meta) return;
  showBusy('Abriendo tu proyecto…');
  try {
    if (meta.v !== 2) meta = migrar(meta);
    if (meta.pantalla) Object.assign(stage.opts, meta.pantalla);
    if (meta.track) {
      const blob = await store.get('track');
      if (blob) await eng.loadTrack(blob, meta.track.name, meta.track.edit);
    }
    const usados = new Set([...meta.takes.map((t) => t.dataId), ...meta.canales.filter((c) => c.src.dataId != null).map((c) => c.src.dataId)]);
    for (const id of usados) {
      const d = await store.get('take:' + id);
      if (d) eng.guardarData(id, d.pcm, d.sr || meta.sr?.[id] || eng.ctx.sampleRate, d.videoBlob);
    }
    await eng.aplicar(meta, (p) => showBusy('Preparando los tonos…', p));
    // recién ahora se tiran las grabaciones que ya no usa nadie (antes podían volver con deshacer)
    for (const k of await store.keys()) if (String(k).startsWith('take:') && !usados.has(Number(String(k).slice(5)))) await store.del(k);
  } catch (e) {
    console.error(e);
    toast('No pude abrir todo el proyecto guardado');
  }
  ui.semisTarget = eng.semis;
  renderSemis();
  hideBusy();
  pl.encuadrar();
  ultimo = eng.estado();
  refresh();
}

// ---------- interfaz ----------
function refresh() {
  $('#trackName').textContent = eng.track ? eng.track.name : 'Sin canción todavía';
  if (document.activeElement !== $('#bpm')) $('#bpm').value = Math.round(eng.bpm * 100) / 100;
  if (ui.tab === 'ritmo') rack.render();
  else if (ui.tab === 'piano') piano.render();
  else if (ui.tab === 'mezcla') mixer.render();
  renderInspector();
  updButtons();
}
function setTab(t) {
  ui.tab = t;
  document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === t));
  for (const k of ['playlist', 'ritmo', 'piano', 'mezcla']) $('#tab-' + k).hidden = k !== t;
  refresh();
}
function setTool(t) {
  pl.tool = t;
  document.querySelectorAll('#herr [data-h]').forEach((b) => b.classList.toggle('on', b.dataset.h === t));
}

function updButtons() {
  const m = ui.mode;
  keepAwake(m !== 'idle' && m !== 'busy');
  $('#btnPlay').classList.toggle('activo', m === 'play');
  $('#btnRec').classList.toggle('activo', m === 'rec' || m === 'count');
  $('#btnPlay').disabled = m === 'rec' || m === 'count' || m === 'busy' || m === 'export';
  $('#btnInicio').disabled = m === 'rec' || m === 'count' || m === 'export';
  $('#btnRec').disabled = m === 'busy' || m === 'export';
  const lock = !libre();
  $('#tonoMenos').disabled = $('#tonoMas').disabled = lock;
  document.querySelectorAll('#modoGrab button').forEach((b) => { b.classList.toggle('on', b.dataset.modo === ui.recMode); b.disabled = lock; });
  document.querySelectorAll('#modoSong button').forEach((b) => { b.classList.toggle('on', (b.dataset.pat === '1') === eng.patMode); b.disabled = lock; });
  $('#btnLoop').classList.toggle('on', eng.loop.on);
  $('#btnMetro').classList.toggle('on', eng.metro);
  $('#btnDeshacer').disabled = lock || !atras.length;
  $('#btnRehacer').disabled = lock || !adelante.length;
  $('#fileTrack').disabled = lock;
  $('#recBadge').classList.toggle('on', m === 'rec');
  $('#avisoAuris').classList.toggle('on', m === 'count' || (m === 'rec' && eng.time() - (eng.rec?.recPos ?? 0) < 4));
}
function renderSemis() { const s = ui.semisTarget; $('#tonoVal').textContent = s > 0 ? '+' + s : String(s); }

// ---------- panel de la derecha: lo que está elegido ----------
function el(html) { const d = document.createElement('div'); d.innerHTML = html.trim(); return d.firstElementChild; }
function perilla(cont, n, min, max, step, val, txt, set, fin) {
  const l = el(`<label class="perilla"><span>${n}</span><input type="range" min="${min}" max="${max}" step="${step}"><output></output></label>`);
  const i = l.querySelector('input'), o = l.querySelector('output');
  i.value = val; o.textContent = txt(val);
  i.addEventListener('input', () => { set(Number(i.value)); o.textContent = txt(Number(i.value)); });
  i.addEventListener('change', () => fin && fin(Number(i.value)));
  cont.appendChild(l);
}
function botones(cont, lista) {
  const f = el('<div class="acc"></div>');
  for (const [txt, fn, cls, tit] of lista) { const b = el(`<button class="btn chico ${cls || ''}" type="button"></button>`); b.textContent = txt; if (tit) b.title = tit; b.addEventListener('click', fn); f.appendChild(b); }
  cont.appendChild(f);
}
const pc = (v) => Math.round(v * 100) + '%';

function renderInspector() {
  const c = $('#inspector');
  c.innerHTML = '';
  const its = pl.elegidos();
  if (its.length > 1) {
    c.appendChild(el(`<h2>${its.length} clips elegidos</h2>`));
    botones(c, [['⧉ Duplicar', () => pl.duplicar()], ['🔇 Silenciar', () => pl.silenciar()], ['🗑 Borrar', () => pl.borrar(), 'peligro']]);
    return;
  }
  const it = its[0];
  if (it?.tipo === 'take') return panelClip(c, it.o);
  if (it?.tipo === 'pat') return panelPatron(c, it);
  if (it?.tipo === 'song' || pl.pista === 'song') return panelCancion(c);
  const v = pl.pista?.[0] === 'v' && eng.voz(Number(pl.pista.slice(1)));
  if (v) return panelVoz(c, v);
  return panelPantalla(c);
}

function panelClip(c, t) {
  const v = eng.voz(t.voz);
  c.appendChild(el('<h2></h2>')).textContent = (t.videoBlob ? '🎥 ' : '🎙️ ') + v.name;
  c.firstElementChild.style.setProperty('--c', v.color);
  if (t.semis !== eng.semis && eng.track) c.appendChild(el(`<small class="aviso-tono">⚠ grabada con la canción en ${t.semis > 0 ? '+' : ''}${t.semis}</small>`));
  botones(c, [
    ['✂️ Editar el audio', () => openEditor({ kind: 'take', take: t }), 'primario'],
    ['🔪 Cortar en el cabezal', () => { if (!pl.cortar(pl.elegidos(), eng.pos)) toast('Poné el cabezal adentro del clip'); }],
    ['⧉ Duplicar', () => pl.duplicar()],
    ['🥁 Usar como golpe', () => hacerGolpe(t, t.edit.in, t.edit.out ?? eng.rawDuration(t)), '', 'Lo convierte en un sonido del Ritmo: cada paso lo dispara con su video'],
    [t.mute ? '🔊 Activar' : '🔇 Silenciar', () => pl.silenciar()],
    ['🗑 Borrar', () => pl.borrar(), 'peligro'],
  ]);
  perilla(c, 'Volumen', 0, 2, 0.01, t.gan, pc, (x) => { t.gan = x; anotar(); }, () => cambio(true, true));
  perilla(c, 'Tono', -12, 12, 1, t.tono, (x) => (x > 0 ? '+' : '') + x, () => {}, (x) => tonoClip(t, x));
  const med = t.duration / 2;
  perilla(c, 'Entrada suave', 0, Math.min(4, med), 0.01, t.fi, (x) => x.toFixed(2) + ' s', (x) => { t.fi = x; anotar(); }, () => cambio(true, true));
  perilla(c, 'Salida suave', 0, Math.min(4, med), 0.01, t.fo, (x) => x.toFixed(2) + ' s', (x) => { t.fo = x; anotar(); }, () => cambio(true, true));
  perilla(c, 'Ajuste fino', -200, 200, 1, Math.round(t.nudge * 1000), (x) => (x > 0 ? '+' : '') + x + ' ms', (x) => { t.nudge = x / 1000; anotar(); }, () => cambio(true, true));
  const a = el(`<label class="campo-l">Armonía <select><option value="">Copiar en otra pista a…</option>${[[3, '3 arriba (tercera menor)'], [4, '4 arriba (tercera mayor)'], [7, '7 arriba (quinta)'], [12, 'Una octava arriba'], [-5, '5 abajo (cuarta)'], [-12, 'Una octava abajo']].map(([n, x]) => `<option value="${n}">${x}</option>`).join('')}</select></label>`);
  a.querySelector('select').addEventListener('change', (e) => { if (e.target.value) armonia(t, Number(e.target.value)); });
  c.appendChild(a);
  const m = el('<label class="campo-l">Pista <select></select></label>'), sel = m.querySelector('select');
  for (const x of eng.voces) { const o = new Option(x.name, x.id); sel.appendChild(o); }
  sel.appendChild(new Option('＋ Una pista nueva', 'n'));
  sel.value = t.voz;
  sel.addEventListener('change', () => { t.voz = sel.value === 'n' ? eng.nuevaVoz().id : Number(sel.value); cambio(); });
  c.appendChild(m);
}

function panelPatron(c, it) {
  const p = eng.patron(it.o.p);
  c.appendChild(el('<h2></h2>')).textContent = '🥁 ' + p.name;
  c.firstElementChild.style.setProperty('--c', p.color);
  c.appendChild(el(`<p class="ayuda">Dura ${Math.round((it.o.l / 4) * 100) / 100} compases. Estirá el borde derecho para que se repita.</p>`));
  botones(c, [
    ['🥁 Editar los pasos', () => { eng.patSel = p.id; setTab('ritmo'); }, 'primario'],
    ['⧉ Duplicar', () => pl.duplicar()],
    ['🔪 Cortar en el cabezal', () => { if (!pl.cortar(pl.elegidos(), eng.pos)) toast('Poné el cabezal adentro del clip'); }],
    [it.o.mute ? '🔊 Activar' : '🔇 Silenciar', () => pl.silenciar()],
    ['✨ Hacerlo único', () => { const n = eng.nuevoPatron({ name: p.name + ' bis', pasos: p.pasos, sw: p.sw, f: JSON.parse(JSON.stringify(p.f)) }); it.o.p = n.id; cambio(false); }, '', 'Lo separa de sus copias para cambiarlo sin tocar las otras'],
    ['🗑 Borrar', () => pl.borrar(), 'peligro'],
  ]);
}

function panelCancion(c) {
  c.appendChild(el('<h2>🎵 Canción</h2>'));
  if (!eng.track) { c.appendChild(el('<p class="ayuda">Subila con el botón Canción, arriba. También podés armar tu base en Ritmo.</p>')); return; }
  botones(c, [['✂️ Cortar la canción', () => openEditor({ kind: 'track' }), 'primario'], ['🎚️ Efectos', () => { mixer.sel = 'song'; setTab('mezcla'); }]]);
  perilla(c, 'Volumen', 0, 1.5, 0.01, eng.stSong.vol, pc, (x) => { eng.stSong.vol = x; suave(); });
  if (eng.stSong.auto.length) botones(c, [['📈 Borrar la curva de volumen', () => { eng.stSong.auto = []; cambio(); }]]);
}

function panelVoz(c, v) {
  const h = el('<div class="vcab"><input type="color" title="Color"><input class="nombre" maxlength="24" aria-label="Nombre de la voz"></div>');
  const [col, nom] = h.children;
  col.value = v.color; nom.value = v.name;
  col.addEventListener('input', () => { v.color = col.value; anotar(); });
  nom.addEventListener('change', () => { v.name = nom.value.trim() || v.name; cambio(false); });
  c.appendChild(h);
  const mover = (d) => { const i = eng.voces.indexOf(v), j = i + d; if (j < 0 || j >= eng.voces.length) return; eng.voces.splice(i, 1); eng.voces.splice(j, 0, v); cambio(false); };
  botones(c, [
    ['★ Al centro de la pantalla', () => { eng.principal = 'v' + v.id; cambio(false); }, eng.unidades()[0]?.id === 'v' + v.id ? 'primario' : ''],
    ['🎚️ Efectos', () => { mixer.sel = 'v' + v.id; setTab('mezcla'); }],
    ['▲ Subir', () => mover(-1)], ['▼ Bajar', () => mover(1)],
    ...(v.st.auto.length ? [['📈 Borrar la curva de volumen', () => { v.st.auto = []; cambio(); }]] : []),
    ['🗑 Borrar la voz', () => { eng.borrarVoz(v.id); pl.pista = null; cambio(); toast('Voz borrada. Si fue sin querer: ↶'); }, 'peligro'],
  ]);
  perilla(c, 'Volumen', 0, 1.5, 0.01, v.st.vol, pc, (x) => { v.st.vol = x; suave(); });
  perilla(c, 'Izq / der', -1, 1, 0.05, v.st.pan, (x) => (Math.abs(x) < 0.03 ? 'centro' : pc(Math.abs(x)) + (x < 0 ? ' izq' : ' der')), (x) => { v.st.pan = x; suave(); });
}

function panelPantalla(c) {
  const o = stage.opts;
  c.appendChild(el('<h2>🖥️ Pantalla</h2>'));
  const seg = (tit, k, ops) => {
    const d = el(`<div class="campo"><span>${tit}</span><div class="seg"></div></div>`), s = d.querySelector('.seg');
    for (const [v, t] of ops) { const b = el(`<button type="button" class="${o[k] === v ? 'on' : ''}">${t}</button>`); b.addEventListener('click', () => { o[k] = v; guardar(); renderInspector(); }); s.appendChild(b); }
    c.appendChild(d);
  };
  seg('Formato', 'formato', [['vertical', '9:16'], ['cuadrado', '1:1'], ['horizontal', '16:9']]);
  seg('Celdas', 'iguales', [[false, 'Una al centro'], [true, 'Todas iguales']]);
  seg('Se prende', 'todoElClip', [[false, 'Cuando suena'], [true, 'Todo el clip']]);
  const n = el('<label class="check"><input type="checkbox"> Mostrar los nombres en el video</label>');
  n.firstElementChild.checked = o.nombres;
  n.firstElementChild.addEventListener('change', (e) => { o.nombres = e.target.checked; guardar(); });
  c.appendChild(n);
  const us = eng.unidades().length;
  c.appendChild(el(`<p class="ayuda">${us ? `Hay ${us} ${us === 1 ? 'voz' : 'voces'} en pantalla. Tocá una celda para elegirla y con doble clic (o ★) pasa al centro.` : 'Cada voz que grabes va a tener su lugar en la pantalla, y se prende cuando suena.'}</p>`));
}

// ---------- acciones sobre clips ----------
async function conEspera(txt, fn) {
  if (!libre()) return;
  const sonaba = ui.mode === 'play', t = eng.time();
  if (sonaba) stopPlay(false);
  ui.mode = 'busy'; updButtons(); showBusy(txt, 0);
  try { await fn(); } catch (e) { console.error(e); toast('No se pudo: ' + e.message); }
  hideBusy(); ui.mode = 'idle';
  cambio();
  if (sonaba) { eng.pos = t; startPlay(); }
}
const tonoClip = (t, s) => conEspera('Cambiando el tono de la voz…', async () => { await eng.prepararTono(t.dataId, s, setBusyProgress); t.tono = s; eng.rebuildTake(t); });
const armonia = (t, s) => conEspera('Armando la armonía…', async () => {
  const total = Math.max(-24, Math.min(24, t.tono + s)), v0 = eng.voz(t.voz);
  await eng.prepararTono(t.dataId, total, setBusyProgress);
  const st = JSON.parse(JSON.stringify(v0.st));
  st.vol = Math.round(st.vol * 65) / 100; st.pan = eng.voces.length % 2 ? 0.35 : -0.35;
  const v = eng.nuevaVoz({ name: `${v0.name} ${s > 0 ? '+' : ''}${s}`.slice(0, 24), st });
  const n = eng.nuevoClip({ ...t, id: undefined, voz: v.id, tono: total });
  pl.sel.clear(); pl.sel.add('t' + n.id);
  toast(`Listo: "${v.name}" en su propia pista`);
});

/** Un pedazo de grabación pasa a ser un sonido del ritmo, que se dispara con su video. */
function hacerGolpe(t, a, b) {
  const d = eng.data.get(t.dataId), v = eng.voz(t.voz);
  // se arranca justo donde empieza el sonido, para que caiga en el tiempo
  const i0 = Math.round(a * d.sr), i1 = Math.min(d.pcm.length, Math.round(b * d.sr));
  let m = 0;
  for (let i = i0; i < i1; i++) m = Math.max(m, Math.abs(d.pcm[i]));
  let i = i0;
  while (i < i1 && Math.abs(d.pcm[i]) < m * 0.12) i++;
  const ini = Math.max(a, i / d.sr - 0.006);
  if (b - ini < 0.03) { toast('Ahí no hay sonido para usar'); return; }
  const n = eng.nuevoCanal({ t: 'voz', dataId: t.dataId, in: ini, out: b, videoOffset: t.videoOffset }, { name: v.name.slice(0, 16) + ' golpe', color: v.color });
  setTab('ritmo');
  cambio(false);
  eng.probar(n.id);
  toast(b - ini > 4 ? 'Ya es un sonido del ritmo. Es largo: con ✂️ podés elegir solo un pedacito' : '¡Ya es un sonido del ritmo! Marcá los pasos donde querés que suene', 5000);
}

function openEditor(target) {
  if (!libre()) return;
  if (ui.mode === 'play') stopPlay(false);
  editor.open(target);
}
/** Cambia los cortes de un clip o de la canción. */
async function setEdit(target, edit) {
  if (target.kind === 'take') { target.take.edit = edit; eng.rebuildTake(target.take); cambio(); return; }
  // la canción cambia de comienzo: todo lo demás se corre igual para seguir en el tiempo
  const tr = eng.track, d = edit.in - tr.edit.in;
  asentar();
  tr.edit = edit;
  for (const t of eng.takes) t.trackStart -= d;
  for (const st of [eng.stMaster, ...eng.estados().values()]) for (const a of st.auto) a.t -= d;
  eng.off -= d;
  eng.loop.a = Math.max(0, eng.loop.a - d); eng.loop.b -= d;
  if (eng.loop.b - eng.loop.a < 0.1) eng.loop.on = false;
  eng.pos = Math.max(0, eng.pos - d);
  eng.rebuildTrack();
  if (eng.semis) await applySemis(eng.semis, true);
  cambio();
}
function ponerPatron(id, llenar) {
  const p = eng.patron(id), l = p.pasos / 4;
  if (!Object.values(p.f).some((n) => n.length)) { toast('Este patrón está vacío: marcá algunos pasos primero'); return; }
  setTab('playlist');
  if (llenar) {
    const b0 = Math.ceil(eng.bOf(0) / 4 - 0.02) * 4, fin = eng.duration() ? eng.bOf(eng.duration()) : b0 + l * 4;
    eng.pclips = eng.pclips.filter((c) => c.p !== id);
    // con canción termina justo con ella; sin canción, en un compás entero
    const largo = eng.track ? Math.floor((fin - b0) * 4 + 0.01) / 4 : Math.ceil((fin - b0) / 4 - 0.02) * 4;
    pl.ponerPatron(id, eng.tOf(b0), Math.max(l, largo));
  } else pl.ponerPatron(id, eng.tOf(Math.round(eng.bOf(eng.pos) / 4) * 4));
  eng.patMode = false;
  updButtons();
}

// ---------- reproducción ----------
async function startPlay() {
  await eng.resume();
  const dur = eng.duration();
  if (eng.patMode) eng.pos = 0;
  else {
    if (!dur) { toast('Subí una canción, grabá una voz o armá un ritmo primero'); return; }
    if (eng.pos >= dur - 0.05) eng.pos = 0;
    if (eng.loop.on && eng.pos >= eng.loop.b - 0.02) eng.pos = eng.loop.a;
  }
  ui.playFrom = eng.pos;
  eng.play();
  ui.mode = 'play';
  stage.wake();
  updButtons();
}
function stopPlay(back) {
  ui.stopAt = null;
  eng.stop();
  if (back || eng.patMode) eng.pos = ui.playFrom;
  ui.mode = 'idle';
  updButtons();
}
function togglePlay() {
  if (ui.mode === 'play') stopPlay(false);
  else if (ui.mode === 'idle') startPlay();
}
function setPat(on) {
  if (!libre() || eng.patMode === on) return;
  const sonaba = ui.mode === 'play';
  if (sonaba) stopPlay(true);
  if (on) ui.posSong = eng.pos; else eng.pos = ui.posSong || 0;
  eng.patMode = on;
  updButtons();
  if (sonaba) startPlay();
}
function seek(t) {
  if (!libre()) return;
  stage.wake();
  if (eng.patMode) { const s = ui.mode === 'play'; if (s) stopPlay(true); eng.patMode = false; eng.pos = t; updButtons(); if (s) startPlay(); return; }
  if (ui.mode === 'play') { eng.stop(); eng.pos = t; ui.playFrom = t; eng.play(); } else eng.pos = t;
}
function toStart() { seek(0); }
function toggleLoop() {
  const l = eng.loop;
  l.on = !l.on;
  if (l.on && l.b - l.a < 0.1) {
    const its = pl.elegidos();
    if (its.length) { l.a = Math.max(0, Math.min(...its.map((i) => i.a))); l.b = Math.max(...its.map((i) => i.b)); } else { const b = Math.floor(eng.bOf(eng.pos) / 4 + 0.01) * 4; l.a = Math.max(0, eng.tOf(b)); l.b = eng.tOf(b + 16); }
    toast('Se repite ese pedazo. Mové las puntas amarillas de arriba para cambiarlo');
  }
  cambio();
}

// ---------- tempo ----------
function setBpm(v, off) {
  if (!Number.isFinite(v)) { refresh(); return; }
  eng.bpm = Math.max(40, Math.min(240, Math.round(v * 100) / 100));
  if (off != null) eng.off = off;
  cambio();
}
const taps = [];
function tap() {
  const n = performance.now();
  if (taps.length && n - taps[taps.length - 1] > 2000) taps.length = 0;
  taps.push(n);
  if (taps.length > 9) taps.shift();
  if (taps.length >= 4) setBpm(Math.round(60000 / ((n - taps[0]) / (taps.length - 1))));
}
function detectar(avisar) {
  if (!eng.track) { toast('Primero subí una canción'); return; }
  const b = eng.track.buffer, chs = [];
  for (let i = 0; i < b.numberOfChannels; i++) chs.push(b.getChannelData(i));
  const r = detectarTempo(chs, b.sampleRate);
  if (!r || r.conf < 0.12) { if (avisar) toast('No encontré un pulso claro. Probá con TAP, tocando al ritmo'); return; }
  setBpm(r.bpm, r.off);
  if (avisar) toast(`Encontré ${r.bpm} BPM. Si la grilla no cae justo, usá TAP o ÷2 ×2`);
  return r;
}

// ---------- entrada ----------
async function ensureInput(video) {
  await eng.openInput({ video, micId: ui.micId, camId: ui.camId });
  eng.setMonitor($('#chkMonitor').checked);
  fillDevices();
}

async function fillDevices() {
  if (!navigator.mediaDevices?.enumerateDevices) return;
  const list = await navigator.mediaDevices.enumerateDevices();
  const fill = (sel, kind, cur, def) => {
    sel.innerHTML = `<option value="">${def}</option>`;
    list.filter((d) => d.kind === kind && d.deviceId && d.deviceId !== 'default').forEach((d, i) => {
      const o = document.createElement('option');
      o.value = d.deviceId;
      o.textContent = d.label || `${kind === 'audioinput' ? 'Micrófono' : 'Cámara'} ${i + 1}`;
      sel.appendChild(o);
    });
    sel.value = cur;
    if (sel.value !== cur) sel.value = '';
  };
  fill($('#selMic'), 'audioinput', ui.micId, 'Predeterminado');
  fill($('#selCam'), 'videoinput', ui.camId, 'Predeterminada');
}

// ---------- grabación ----------
async function toggleRec() {
  if (ui.mode === 'rec') return finishRec();
  if (ui.mode === 'count') return cancelCount();
  if (ui.mode === 'busy' || ui.mode === 'export') return;
  if (ui.mode === 'play') stopPlay(false);
  await eng.resume();
  const wantVideo = ui.recMode === 'video';
  keepAwake(true);
  eng.patMode = false;
  if (eng.latency == null && !sessionStorage.getItem('tipLat')) {
    sessionStorage.setItem('tipLat', '1');
    toast('Consejo: medí el desfase de tu equipo en Ajustes para que las voces caigan justas', 5000);
  }
  try {
    await ensureInput(wantVideo);
  } catch (e) {
    console.error(e);
    toast(wantVideo
      ? 'No pude abrir la cámara o el micrófono. Revisá los permisos del navegador (o probá en modo Audio).'
      : 'No pude abrir el micrófono. Revisá los permisos del navegador.', 5000);
    return;
  }
  if (wantVideo && !eng.hasVideo()) toast('No encontré cámara: esta voz va solo con audio');
  const n = eng.voces.length + 1;
  setTab('playlist');
  stage.setLive(eng.stream, wantVideo && eng.hasVideo(), `Voz ${n}`);
  eng.armRecording({ video: wantVideo });
  ui.mode = 'count';
  stage.wake();
  updButtons();
  const cd = $('#countdown');
  for (let i = ui.countdown; i > 0; i--) {
    cd.textContent = i;
    cd.classList.add('on');
    cd.classList.remove('pop'); void cd.offsetWidth; cd.classList.add('pop');
    await sleep(1000);
    if (ui.mode !== 'count') { cd.classList.remove('on'); return; }
  }
  cd.classList.remove('on');
  if (ui.mode !== 'count') return;
  eng.startRecording();
  ui.mode = 'rec';
  updButtons();
}

function cancelCount() {
  eng.cancelRecording();
  stage.setLive(null);
  $('#countdown').classList.remove('on');
  ui.mode = 'idle';
  updButtons();
}

async function finishRec() {
  if (ui.mode !== 'rec') return;
  ui.mode = 'busy';
  updButtons();
  showBusy('Guardando tu voz y acomodándola en el tiempo…');
  try {
    const d = await eng.stopRecording();
    stage.setLive(null);
    if (d.pcm.length < eng.ctx.sampleRate * 0.4) {
      toast('La grabación fue muy cortita, no la guardé');
    } else {
      await store.set('take:' + d.id, { pcm: d.pcm, sr: d.sampleRate, videoBlob: d.videoBlob || null });
      asentar();
      eng.guardarData(d.id, d.pcm, d.sampleRate, d.videoBlob);
      const v = eng.nuevaVoz();
      const t = eng.nuevoClip({ ...d, id: undefined, dataId: d.id, voz: v.id });
      pl.sel.clear(); pl.sel.add('t' + t.id);
      asentar();
      toast(`¡${v.name} lista! Volvé a tocar ● para sumar otra encima`);
    }
  } catch (e) {
    console.error(e);
    toast('Algo falló al guardar la voz: ' + e.message, 5000);
    stage.setLive(null);
  }
  hideBusy();
  ui.mode = 'idle';
  refresh();
}

// ---------- tono ----------
let semisT;
function changeSemis(d) {
  ui.semisTarget = Math.max(-12, Math.min(12, ui.semisTarget + d));
  renderSemis();
  clearTimeout(semisT);
  semisT = setTimeout(() => applySemis(ui.semisTarget), 380);
}
async function applySemis(s, quiet) {
  if (!eng.track) { eng.semis = s; cambio(false); return; }
  if (s === eng.semis && eng.current && eng.track.cache.get(s) === eng.current) return;
  const wasPlaying = ui.mode === 'play';
  const at = eng.time();
  if (wasPlaying) eng.stop();
  const prev = ui.mode;
  ui.mode = 'busy';
  updButtons();
  const label = s > 0 ? `+${s}` : String(s);
  if (!eng.track.cache.get(s)) showBusy(`Cambiando el tono a ${label}…`, 0);
  try {
    await eng.setSemitones(s, setBusyProgress);
  } catch (e) {
    if (e.message === 'cancelado') return; // llegó otro pedido; ese se encarga
    console.error(e);
    toast('No pude cambiar el tono');
  }
  hideBusy();
  ui.mode = prev === 'busy' ? 'idle' : prev;
  if (ui.mode === 'play') ui.mode = 'idle';
  updButtons();
  if (wasPlaying) { eng.pos = at; startPlay(); }
  if (!quiet) toast(s === 0 ? 'Tono original' : `Canción en ${label} semitono${Math.abs(s) === 1 ? '' : 's'}`);
  cambio(false);
}

// ---------- canción ----------
async function loadTrackFile(file) {
  if (!file) return;
  if (ui.mode === 'play') stopPlay(false);
  eng.patMode = false;
  ui.mode = 'busy';
  updButtons();
  showBusy(`Cargando "${file.name}"…`);
  try {
    eng.semis = ui.semisTarget;
    await eng.loadTrack(file, file.name.replace(/\.[^.]+$/, ''));
    if (eng.semis) await eng.setSemitones(eng.semis, setBusyProgress);
    await store.set('track', file);
    showBusy('Buscando el tempo…');
    await sleep(30);
    const r = detectar(false);
    pl.encuadrar();
    toast(r ? `¡Canción lista a ${r.bpm} BPM! Tocá ● para grabar la primera voz` : '¡Canción lista! Tocá ● para grabar la primera voz', 4500);
  } catch (e) {
    console.error(e);
    toast('No pude leer ese archivo. Probá con un mp3, wav, m4a u ogg.', 5000);
  }
  hideBusy();
  ui.mode = 'idle';
  historiaNueva();
  refresh();
}

// ---------- ajustes y calibración ----------
const calActor = new BroteActor();
function renderLatency() {
  const ms = Math.round(eng.L * 1000);
  $('#latMs').textContent = `${ms} ms`;
  const src = { auto: 'medido con parlantes', clap: 'medido aplaudiendo', manual: 'ajustado a mano' }[eng.latencySource];
  $('#latFuente').textContent = eng.latency == null ? 'estimado por el navegador (conviene medirlo)' : src;
  $('#latSlider').value = ms;
  const stale = eng.takes.some((t) => t.latUsed != null && Math.abs(t.latUsed - eng.L) > 0.002);
  $('#latAplicar').hidden = !stale;
}

async function calibrate(kind) {
  if (ui.mode !== 'idle') { toast('Pará la reproducción primero'); return; }
  await eng.resume();
  try { await ensureInput(eng.hasVideo()); } catch { toast('No pude abrir el micrófono'); return; }
  ui.mode = 'busy';
  updButtons();
  $('#calAuto').disabled = $('#calClap').disabled = true;
  $('#calEstado').textContent = kind === 'auto'
    ? 'Escuchando los clics… no hagas ruido.'
    : 'Escuchá dos pitidos graves y aplaudí en cada pitido agudo.';
  const tick = () => { calActor.set('startle'); };
  try {
    const r = kind === 'auto' ? await measureLoopback(eng, tick) : await measureClaps(eng, tick);
    if (r.ok) {
      eng.setLatency(r.latency, kind);
      calActor.set('happy');
      $('#calEstado').textContent = `¡Listo! Tu equipo tiene ${Math.round(r.latency * 1000)} ms de desfase. Las voces nuevas se van a acomodar solas.`;
    } else {
      calActor.set('idle');
      $('#calEstado').textContent = r.msg;
    }
  } catch (e) {
    console.error(e);
    $('#calEstado').textContent = 'Falló la medición: ' + e.message;
  }
  $('#calAuto').disabled = $('#calClap').disabled = false;
  ui.mode = 'idle';
  updButtons();
  renderLatency();
}

function applyLatencyToTakes() {
  const L = eng.L;
  for (const t of eng.takes) {
    if (t.latUsed == null) continue;
    t.trackStart += t.latUsed - L;
    t.latUsed = L;
  }
  cambio();
  renderLatency();
  toast('Listo: las voces ya grabadas usan el desfase nuevo');
}

// ---------- exportar ----------
function vistaExport() {
  const [W, H] = FORMATOS[stage.opts.formato], pv = $('#exportCanvas'), box = pv.parentElement;
  const k = Math.min(box.clientWidth / W, box.clientHeight / H);
  pv.width = Math.round(W * k); pv.height = Math.round(H * k);
  stage.pintar(pv.getContext('2d'), pv.width, pv.height, true);
}
function openExport() {
  if (!eng.duration()) { toast('Todavía no hay nada para exportar'); return; }
  if (ui.mode === 'play') stopPlay(false);
  document.querySelectorAll('#fmtVideo button').forEach((b) => b.classList.toggle('on', b.dataset.fmt === stage.opts.formato));
  $('#chkFirma').checked = stage.opts.firma;
  $('#exportEstado').textContent = '';
  $('#exportBar').style.width = '0';
  $('#btnCompartir').hidden = true;
  pendingFile = null;
  if (!$('#dlgExportar').open) $('#dlgExportar').showModal();
  requestAnimationFrame(vistaExport);
}

async function doExportVideo() {
  if (ui.exportJob) { ui.exportJob.cancel(); return; }
  if (typeof MediaRecorder === 'undefined') { toast('Este navegador no puede grabar video'); return; }
  await eng.resume();
  ui.mode = 'export';
  updButtons();
  $('#btnCompartir').hidden = true;
  $('#btnExpVideo').textContent = '⏹ Cancelar';
  $('#btnExpWav').disabled = true;
  $('#exportEstado').textContent = 'Grabando el video final… dejá esta pestaña a la vista.';
  try {
    ui.exportJob = exportVideo(eng, stage, stage.opts.formato, $('#exportCanvas'), (p) => { $('#exportBar').style.width = Math.round(p * 100) + '%'; });
    const { blob, ext } = await ui.exportJob.done;
    $('#exportEstado').textContent = '¡Listo! ' + deliver(blob, `${safeName()}.${ext}`);
  } catch (e) {
    $('#exportEstado').textContent = e.message === 'cancelado' ? 'Exportación cancelada.' : 'Falló la exportación: ' + e.message;
  }
  ui.exportJob = null;
  ui.mode = 'idle';
  $('#btnExpVideo').textContent = '🎬 Exportar video';
  $('#btnExpWav').disabled = false;
  updButtons();
}

async function doExportWav() {
  $('#exportEstado').textContent = 'Mezclando…';
  try {
    const buf = await eng.mezclar();
    $('#exportEstado').textContent = '¡Listo! ' + deliver(wavBlob(buf), `${safeName()}.wav`);
  } catch (e) {
    console.error(e);
    $('#exportEstado').textContent = 'No pude mezclar: ' + e.message;
  }
}

// En el celular el archivo se comparte (Fotos, WhatsApp, Archivos…); en la PC se baja.
let pendingFile = null;
function deliver(blob, name) {
  const file = new File([blob], name, { type: blob.type.split(';')[0] });
  const touch = matchMedia('(pointer: coarse)').matches;
  if (touch && navigator.canShare && navigator.canShare({ files: [file] })) {
    pendingFile = file;
    $('#btnCompartir').hidden = false;
    return 'Tocá "Compartir o guardar" para mandarlo o guardarlo en tu teléfono.';
  }
  download(blob, name);
  return `Se bajó "${name}".`;
}
async function shareFile() {
  if (!pendingFile) return;
  try { await navigator.share({ files: [pendingFile], title: pendingFile.name }); }
  catch (e) { if (e.name !== 'AbortError') { download(pendingFile, pendingFile.name); } }
}

// Que la pantalla no se apague a mitad de una canción
let wakeLock = null, wakeBusy = false;
async function keepAwake(on) {
  if (wakeBusy || !navigator.wakeLock || on === !!wakeLock) return;
  wakeBusy = true;
  try {
    if (on) {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => { wakeLock = null; });
    } else { const l = wakeLock; wakeLock = null; await l.release(); }
  } catch { wakeLock = null; }
  wakeBusy = false;
}

function safeName() {
  const base = eng.track ? eng.track.name : 'mis voces';
  return `${base} - Brote Voces`.replace(/[\\/:*?"<>|]+/g, ' ').trim();
}

// ---------- eventos ----------
function bindUI() {
  const on = (s, f, ev = 'click') => $(s).addEventListener(ev, f);
  on('#btnPlay', togglePlay); on('#btnRec', toggleRec); on('#btnInicio', toStart); on('#btnLoop', () => { if (libre()) toggleLoop(); });
  on('#fileTrack', (e) => { loadTrackFile(e.target.files[0]); e.target.value = ''; }, 'change');
  on('#tonoMenos', () => changeSemis(-1)); on('#tonoMas', () => changeSemis(1));
  on('#btnDeshacer', deshacer); on('#btnRehacer', rehacer);
  document.querySelectorAll('#modoGrab button').forEach((b) => b.addEventListener('click', () => { ui.recMode = b.dataset.modo; localStorage.setItem('modoGrabacion', ui.recMode); updButtons(); }));
  document.querySelectorAll('#modoSong button').forEach((b) => b.addEventListener('click', () => setPat(b.dataset.pat === '1')));
  document.querySelectorAll('#tabs button').forEach((b) => b.addEventListener('click', () => setTab(b.dataset.tab)));

  // tempo
  on('#bpm', (e) => setBpm(Number(e.target.value)), 'change');
  on('#btnTap', tap);
  on('#btnMetro', () => { eng.metro = !eng.metro; updButtons(); });
  on('#btnMasTempo', () => { $('#tempoExtra').hidden = !$('#tempoExtra').hidden; });
  on('#btnDetectar', () => detectar(true));
  on('#btnMitad', () => setBpm(eng.bpm / 2)); on('#btnDoble', () => setBpm(eng.bpm * 2));
  on('#btnUno', () => setBpm(eng.bpm, eng.patMode ? 0 : eng.pos));
  on('#btnMenosT', () => setBpm(eng.bpm, eng.off - 60 / eng.bpm)); on('#btnMasT', () => setBpm(eng.bpm, eng.off + 60 / eng.bpm));

  // herramientas del playlist
  const h = $('#herr');
  for (const [k, ic, n, t] of HERRAMIENTAS) { const b = el(`<button class="hb" data-h="${k}" title="${t}">${ic} <span>${n}</span></button>`); b.addEventListener('click', () => setTool(k)); h.appendChild(b); }
  const im = el('<label class="iman" title="A qué se pegan los clips al moverlos (Alt lo suelta)">🧲 <select><option value="4">Compás</option><option value="1">Tiempo</option><option value="0.5">1/2 tiempo</option><option value="0.25">Paso</option><option value="0">Libre</option></select></label>');
  im.querySelector('select').value = pl.snap;
  im.querySelector('select').addEventListener('change', (e) => { pl.snap = Number(e.target.value); });
  h.appendChild(im);
  for (const [t, tit, f] of [['−', 'Alejar', () => pl.zoom(0.7)], ['＋', 'Acercar', () => pl.zoom(1.4)], ['⤢', 'Ver todo', () => pl.encuadrar()]]) { const b = el(`<button class="hb" title="${tit}">${t}</button>`); b.addEventListener('click', f); h.appendChild(b); }

  // ajustes
  on('#btnAjustes', () => { renderLatency(); $('#selCuenta').value = String(ui.countdown); $('#dlgAjustes').showModal(); fillDevices(); });
  on('#selMic', async (e) => { ui.micId = e.target.value; localStorage.setItem('micId', ui.micId); if (eng.stream) await ensureInput(eng.hasVideo()).catch(() => toast('No pude abrir ese micrófono')); }, 'change');
  on('#selCam', async (e) => { ui.camId = e.target.value; localStorage.setItem('camId', ui.camId); if (eng.hasVideo()) await ensureInput(true).catch(() => toast('No pude abrir esa cámara')); }, 'change');
  on('#calAuto', () => calibrate('auto')); on('#calClap', () => calibrate('clap'));
  on('#latSlider', (e) => { eng.setLatency(Number(e.target.value) / 1000, 'manual'); renderLatency(); }, 'input');
  on('#latReset', () => { eng.setLatency(null); renderLatency(); });
  on('#latAplicar', applyLatencyToTakes);
  $('#chkMonitor').checked = localStorage.getItem('monitor') === '1';
  on('#chkMonitor', (e) => { localStorage.setItem('monitor', e.target.checked ? '1' : '0'); eng.setMonitor(e.target.checked); }, 'change');
  on('#selCuenta', (e) => { ui.countdown = Number(e.target.value); localStorage.setItem('cuenta', e.target.value); }, 'change');
  on('#btnNuevo', async () => {
    if (ui.mode !== 'idle') return;
    if (!confirm('¿Empezar de cero? Se borran la canción y todas las voces de este proyecto.')) return;
    await store.clear().catch(() => {});
    eng.clear();
    pl.sel.clear(); pl.pista = null; pl.encuadrar();
    ui.semisTarget = 0;
    renderSemis();
    historiaNueva();
    refresh();
    $('#dlgAjustes').close();
    toast('Proyecto nuevo');
  });

  // exportar
  on('#btnExportar', openExport);
  document.querySelectorAll('#fmtVideo button').forEach((b) => b.addEventListener('click', () => { if (ui.exportJob) return; stage.opts.formato = b.dataset.fmt; guardar(); openExport(); renderInspector(); }));
  on('#chkFirma', (e) => { stage.opts.firma = e.target.checked; guardar(); vistaExport(); }, 'change');
  on('#btnExpVideo', doExportVideo); on('#btnExpWav', doExportWav); on('#btnCompartir', shareFile);
  on('#dlgExportar', (e) => { if (ui.exportJob) e.preventDefault(); }, 'cancel');
  on('#dlgExportar', () => { if (ui.exportJob) ui.exportJob.cancel(); }, 'close');

  // teclado
  document.addEventListener('keydown', (e) => {
    if (e.target.matches('input:not([type=range]):not([type=checkbox]), select, textarea') || document.querySelector('dialog[open]')) return;
    const k = e.key.toLowerCase(), herr = HERRAMIENTAS.find((x) => x[4] === k);
    const hacer = (f) => { e.preventDefault(); f(); };
    if (e.ctrlKey || e.metaKey) {
      if (k === 'z') hacer(e.shiftKey ? rehacer : deshacer);
      else if (k === 'y') hacer(rehacer);
      else if ((k === 'b' || k === 'd') && libre()) hacer(() => pl.duplicar());
      return;
    }
    if (e.altKey) return;
    if (e.code === 'Space') hacer(togglePlay);
    else if (k === 'r') hacer(toggleRec);
    else if (k === 'home') hacer(toStart);
    else if (k === 'l' && libre()) hacer(toggleLoop);
    else if ((k === 'delete' || k === 'backspace') && libre()) hacer(() => pl.borrar());
    else if ('1234'.includes(k)) hacer(() => setTab(['playlist', 'ritmo', 'piano', 'mezcla'][Number(k) - 1]));
    else if (herr) hacer(() => { if (ui.tab !== 'playlist') setTab('playlist'); setTool(herr[0]); });
  });

  // el audio del navegador arranca recién con un toque
  document.addEventListener('pointerdown', () => eng.resume(), { capture: true });
  // soltar un archivo encima de la página
  document.addEventListener('dragover', (e) => e.preventDefault());
  document.addEventListener('drop', (e) => { e.preventDefault(); const f = e.dataTransfer.files[0]; if (f && ui.mode === 'idle') loadTrackFile(f); });
  // si se cierra enseguida de un cambio, que quede guardado igual
  document.addEventListener('visibilitychange', () => { if (document.hidden && ultimo && libre()) asentar(); });
}

// ---------- bucle principal ----------
let lastTs = performance.now();
function loop(ts) {
  requestAnimationFrame(loop);
  const dt = Math.min(0.1, (ts - lastTs) / 1000);
  lastTs = ts;
  const running = eng.playing, exp = ui.mode === 'export';
  // al exportar, los videos siguen el reloj interno (lo que se graba), no lo que se oye
  const time = exp ? eng.time() : eng.heardTime(), wall = eng.ctx.currentTime - (exp ? 0 : eng.outLatency());

  if (ui.mode === 'play' && !eng.region && eng.time() >= eng.duration() + 0.1) stopPlay(true);
  if (ui.mode === 'play' && ui.stopAt != null && eng.heardTime() >= ui.stopAt) { ui.stopAt = null; stopPlay(true); }
  if (ui.mode === 'rec' && eng.track) {
    const fin = Math.max(eng.track.buffer.duration, ...eng.pclips.map((c) => eng.tOf(c.b + c.l)));
    if (eng.time() >= fin + 0.4) finishRec();
  }

  const mic = eng.stream ? eng.micLevel() : 0;
  stage.titulo = eng.track ? eng.track.name : TITULO;
  stage.update({ time, wall, running, dt, micLevel: mic, message: eng.track ? 'Tocá ● para grabar tu primera voz. Después volvé atrás y sumá otra encima.' : 'Subí una canción con el botón Canción (o arrastrala acá) y tocá ● para cantar encima. O armá tu base en 🥁 Ritmo.' });

  const recFrom = ui.mode === 'rec' ? eng.rec?.recPos ?? null : null;
  const t = running ? time : eng.pos, spb = 60 / eng.bpm, pat = eng.patron();
  if (ui.tab === 'playlist') pl.dibujar(t, recFrom);
  // qué paso del patrón está sonando
  let paso = null;
  if (running) {
    if (eng.patMode) paso = (t / spb) * 4;
    else { const c = eng.pclips.find((x) => x.p === pat.id && !x.mute && t >= eng.tOf(x.b) && t < eng.tOf(x.b + x.l)); if (c) paso = ((eng.bOf(t) - c.b + (c.d || 0)) * 4) % pat.pasos; }
  }
  if (ui.tab === 'ritmo') rack.cuadro(paso == null ? null : Math.floor(paso));
  if (ui.tab === 'piano' && (paso != null || piano.paso != null)) piano.dibujar(paso);
  if (ui.tab === 'mezcla') mixer.cuadro();

  $('#tNow').textContent = fmt(t, true);
  $('#tDur').textContent = '/ ' + fmt(eng.patMode ? eng.patDur() : eng.duration());
  const b = eng.patMode ? t / spb : eng.bOf(t);
  $('#tCompas').textContent = `${Math.floor(b / 4 + 1e-6) + 1}.${Math.floor((((b % 4) + 4) % 4) + 1e-6) % 4 + 1}`;
  $('#vu').style.width = Math.round(mic * 100) + '%';
  if (ui.mode === 'rec' || ui.mode === 'count') updButtons();

  if ($('#busy').classList.contains('on')) {
    busyActor.tick(dt);
    const g = $('#busyBrote').getContext('2d');
    g.clearRect(0, 0, 32, 32);
    drawBrote(g, busyActor.pose());
  }
  if ($('#dlgAjustes').open) {
    if (calActor.state === 'startle' && calActor.t > 0.3) calActor.set('idle');
    if (calActor.state === 'happy' && calActor.t > 2.5) calActor.set('idle');
    calActor.tick(dt, mic);
    const g = $('#calBrote').getContext('2d');
    g.clearRect(0, 0, 32, 32);
    drawBrote(g, calActor.pose());
  }
}

async function init() {
  const elegirPista = (k) => { pl.sel.clear(); pl.pista = pl.pista === k ? null : k; renderInspector(); };
  stage = new Stage(eng, {
    root: $('#stage'), canvas: $('#pantalla'), videos: $('#videos'), centro: $('#centro'), broteCanvas: $('#stageBrote'), msg: $('#stageMsg'),
    onCelda: (u, doble) => {
      if (!libre()) return;
      if (doble) { eng.principal = u.id; cambio(false); toast(`${u.name} pasó al centro`); } else if (u.voz) { pl.sel.clear(); pl.pista = u.id; renderInspector(); }
    },
  });
  try {
    await eng.init();
  } catch (e) {
    console.error(e);
    $('#stageMsg').textContent = 'Este navegador no soporta el audio que necesita la app. Probá con Chrome o Edge actualizados.';
    return;
  }
  pl = new Playlist(eng, { canvas: $('#playlist'), cab: $('#plCab'), scroll: $('#plScroll') }, {
    seek, cambio, libre, toast,
    sel: () => { pl.pista = null; renderInspector(); },
    doble: (it) => { if (it.tipo === 'pat') { eng.patSel = it.o.p; setTab('ritmo'); } else openEditor(it.tipo === 'song' ? { kind: 'track' } : { kind: 'take', take: it.o }); },
    patron: (id) => { eng.patSel = id; setTab('ritmo'); },
    pista: elegirPista,
  });
  rack = new Rack(eng, { barra: $('#rackBarra'), lista: $('#rackLista') }, {
    cambio, suave, toast, poner: ponerPatron,
    piano: (id) => { piano.abrir(id); setTab('piano'); },
    clips: () => eng.takes.map((t) => ({ id: t.id, name: `${eng.voz(t.voz).name} (${fmt(eng.start(t))})` })),
    usarClip: (id) => { const t = eng.clip(id); hacerGolpe(t, t.edit.in, t.edit.out ?? eng.rawDuration(t)); },
  });
  piano = new PianoRoll(eng, { barra: $('#prBarra'), caja: $('#prCaja'), canvas: $('#prCanvas') }, { cambio, suave });
  mixer = new Mixer(eng, { tiras: $('#mxTiras'), fx: $('#mxFx') }, { cambio, suave });
  editor = new Editor(eng, {
    setEdit, undo: deshacer, canUndo: () => atras.length > 0, toast, golpe: hacerGolpe,
    split: (t, at) => { if (!pl.cortar(pl.items().filter((i) => i.o === t), eng.origin(t) + at)) toast('Poné el cursor adentro de la voz para dividirla'); else toast('Dividida en dos clips'); },
    playMix: (a, b) => { if (ui.mode === 'play') stopPlay(false); eng.patMode = false; eng.pos = Math.max(0, a); startPlay().then(() => { ui.stopAt = b; ui.playFrom = Math.max(0, a); }); },
    stopMix: () => { if (ui.mode === 'play') stopPlay(true); },
  });
  bindUI();
  renderSemis();
  setTool('mover');
  setTab('playlist');
  requestAnimationFrame(loop);
  if (navigator.storage?.persist) navigator.storage.persist().catch(() => {});
  if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
  await restore();
  if (!ultimo) ultimo = eng.estado();
}

init();
window.broteVoces = { eng, ui, get stage() { return stage; }, get pl() { return pl; }, loadTrackFile, asentar };
