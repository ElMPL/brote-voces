import { Engine, COLORES, cleanEdit } from './engine.js';
import { Editor } from './editor.js';
import { Stage } from './stage.js';
import { Timeline, fmt } from './timeline.js';
import { BroteActor, drawBrote } from './brote.js';
import * as store from './store.js';
import { measureLoopback, measureClaps } from './calibrate.js';
import { renderMix, wavBlob, exportVideo, download } from './export.js';

const $ = (s) => document.querySelector(s);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const TITULO = 'Brote Voces';

const eng = new Engine();
let stage, timeline, editor;
const history = []; // ediciones para deshacer
const ui = {
  mode: 'idle', // idle | play | count | rec | busy | export
  recMode: localStorage.getItem('modoGrabacion') || 'video',
  selected: null,
  playFrom: 0,
  countdown: Number(localStorage.getItem('cuenta') ?? 3),
  micId: localStorage.getItem('micId') || '',
  camId: localStorage.getItem('camId') || '',
  semisTarget: 0,
  exportFmt: localStorage.getItem('formato') || 'vertical',
  exportJob: null,
};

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

// ---------- guardar ----------
let saveT;
function saveMeta() {
  clearTimeout(saveT);
  saveT = setTimeout(() => {
    store.set('meta', {
      track: eng.track ? { name: eng.track.name, edit: eng.track.edit } : null,
      semis: eng.semis,
      trackVolume: eng.trackGain.gain.value,
      nextId: eng.nextId,
      takes: eng.takes.map((t) => ({
        id: t.id, dataId: t.dataId, edit: t.edit, name: t.name, color: t.color, sampleRate: t.sampleRate,
        trackStart: t.trackStart, nudge: t.nudge, latUsed: t.latUsed,
        videoOffset: t.videoOffset, videoDuration: t.videoDuration,
        volume: t.volume, muted: t.muted, semis: t.semis,
      })),
    }).catch((e) => console.warn('No se pudo guardar', e));
  }, 600);
}

async function restore() {
  let meta;
  try { meta = await store.get('meta'); } catch { return; }
  if (!meta) return;
  showBusy('Abriendo tu proyecto…');
  try {
    if (meta.track) {
      const blob = await store.get('track');
      if (blob) await eng.loadTrack(blob, meta.track.name, meta.track.edit);
    }
    eng.trackGain.gain.value = meta.trackVolume ?? 1;
    $('#volPista').value = eng.trackGain.gain.value;
    const loaded = {}; // una voz dividida comparte la grabación original
    for (const tm of meta.takes || []) {
      const key = 'take:' + (tm.dataId ?? tm.id);
      if (!(key in loaded)) loaded[key] = await store.get(key);
      const data = loaded[key];
      if (!data) continue;
      eng.addTake({ ...tm, pcm: data.pcm, videoBlob: data.videoBlob });
    }
    eng.nextId = Math.max(eng.nextId, meta.nextId || 1);
    ui.semisTarget = meta.semis || 0;
    renderSemis();
    if (meta.semis) {
      if (eng.track) await applySemis(meta.semis, true);
      else eng.semis = meta.semis;
    }
  } catch (e) {
    console.error(e);
    toast('No pude abrir todo el proyecto guardado');
  }
  hideBusy();
  refresh();
}

// ---------- interfaz ----------
function refresh() {
  stage.sync(eng.takes);
  renderTakes();
  $('#trackName').textContent = eng.track ? eng.track.name : 'Sin canción todavía';
  $('#btnEditarPista').hidden = !eng.track;
  updButtons();
}

function updButtons() {
  const m = ui.mode;
  if (m === 'idle' || m === 'busy') keepAwake(false);
  else keepAwake(true);
  $('#btnPlay').classList.toggle('activo', m === 'play');
  $('#btnRec').classList.toggle('activo', m === 'rec' || m === 'count');
  $('#btnPlay').disabled = m === 'rec' || m === 'count' || m === 'busy' || m === 'export';
  $('#btnInicio').disabled = m === 'rec' || m === 'count' || m === 'export';
  $('#btnRec').disabled = m === 'busy' || m === 'export';
  const lock = m === 'rec' || m === 'count' || m === 'busy' || m === 'export';
  $('#tonoMenos').disabled = $('#tonoMas').disabled = lock;
  document.querySelectorAll('#modoGrab button').forEach((b) => {
    b.classList.toggle('on', b.dataset.modo === ui.recMode);
    b.disabled = lock;
  });
  $('#fileTrack').disabled = lock;
  $('#recBadge').classList.toggle('on', m === 'rec');
  $('#avisoAuris').classList.toggle('on', m === 'count' || (m === 'rec' && eng.time() - (eng.rec?.recPos ?? 0) < 4));
}

function renderSemis() {
  const s = ui.semisTarget;
  $('#tonoVal').textContent = s > 0 ? '+' + s : String(s);
}

function renderTakes() {
  const ul = $('#listaVoces');
  ul.innerHTML = '';
  $('#countVoces').textContent = eng.takes.length;
  $('#vacio').style.display = eng.takes.length ? 'none' : '';
  for (const t of eng.takes) {
    const li = document.createElement('li');
    li.className = 'voz' + (t.id === ui.selected ? ' sel' : '') + (t.muted ? ' muda' : '');
    li.style.setProperty('--c', t.color);
    li.dataset.id = t.id;
    const ms = Math.round(t.nudge * 1000);
    li.innerHTML = `
      <span class="chip"></span>
      <input class="nombre" maxlength="24" aria-label="Nombre de la voz">
      <div class="botones">
        <span title="${t.videoBlob ? 'Voz con video' : 'Solo audio'}">${t.videoBlob ? '🎥' : '🎙️'}</span>
        <button class="mini editar" title="Cortar esta voz">✂️</button>
        <button class="mini mute ${t.muted ? 'on' : ''}" title="${t.muted ? 'Activar' : 'Silenciar'}"><svg viewBox="0 0 16 16"><path d="M2 6h3l4-3v10L5 10H2z"/>${t.muted ? '<path d="M11 5l4 6M15 5l-4 6" stroke="currentColor" stroke-width="1.8"/>' : '<path d="M11 5.5a3.5 3.5 0 0 1 0 5" fill="none" stroke="currentColor" stroke-width="1.6"/>'}</svg></button>
        <button class="mini borrar" title="Borrar esta voz">✕</button>
      </div>
      <div class="fila2">
        <input type="range" class="vol" min="0" max="1.5" step="0.01" title="Volumen">
        <div class="ajuste" title="Correr la voz si quedó adelantada o atrasada">
          <button class="mini menos" title="Adelantar 5 ms">−</button>
          <span>${ms > 0 ? '+' : ''}${ms} ms</span>
          <button class="mini mas" title="Atrasar 5 ms">+</button>
        </div>
      </div>
      ${t.semis !== eng.semis && eng.track ? `<small class="aviso-tono">⚠ grabada con la canción en ${t.semis > 0 ? '+' : ''}${t.semis}</small>` : ''}`;
    const name = li.querySelector('.nombre');
    name.value = t.name;
    name.addEventListener('change', () => { t.name = name.value.trim() || t.name; stage.sync(eng.takes); saveMeta(); });
    name.addEventListener('keydown', (e) => { if (e.key === 'Enter') name.blur(); e.stopPropagation(); });
    const vol = li.querySelector('.vol');
    vol.value = t.volume;
    vol.addEventListener('input', () => { t.volume = Number(vol.value); eng.applyGain(t); saveMeta(); });
    li.querySelector('.mute').addEventListener('click', (e) => {
      e.stopPropagation();
      t.muted = !t.muted; eng.applyGain(t); renderTakes(); saveMeta();
    });
    li.querySelector('.editar').addEventListener('click', (e) => { e.stopPropagation(); openEditor({ kind: 'take', take: t }); });
    li.querySelector('.borrar').addEventListener('click', async (e) => {
      e.stopPropagation();
      if (ui.mode === 'rec' || ui.mode === 'count') return;
      if (!confirm(`¿Borrar "${t.name}"? No se puede deshacer.`)) return;
      eng.removeTake(t.id);
      if (ui.selected === t.id) ui.selected = null;
      if (!eng.takes.some((o) => o.dataId === t.dataId)) await store.del('take:' + t.dataId).catch(() => {});
      for (let i = history.length - 1; i >= 0; i--) if (history[i].id === t.id || history[i].newId === t.id) history.splice(i, 1);
      eng.restart();
      refresh(); saveMeta();
    });
    const nudge = (d) => { t.nudge = Math.round((t.nudge + d) * 1000) / 1000; eng.restart(); renderTakes(); saveMeta(); };
    li.querySelector('.menos').addEventListener('click', (e) => { e.stopPropagation(); nudge(-0.005); });
    li.querySelector('.mas').addEventListener('click', (e) => { e.stopPropagation(); nudge(0.005); });
    li.addEventListener('click', (e) => { if (e.target.tagName !== 'INPUT') selectTake(t.id); });
    ul.appendChild(li);
  }
}

function selectTake(id) {
  ui.selected = ui.selected === id ? null : id;
  timeline.selected = ui.selected;
  renderTakes();
}

// ---------- editor de audio ----------
function openEditor(target) {
  if (ui.mode !== 'idle' && ui.mode !== 'play') return;
  if (ui.mode === 'play') stopPlay(false);
  editor.open(target);
}

function afterEdit() {
  eng.restart();
  stage.sync(eng.takes);
  renderTakes();
  saveMeta();
}

/** Cambia la edición de una voz o de la canción (guardando cómo estaba para deshacer). */
async function setEdit(target, edit) {
  if (target.kind === 'take') {
    const t = target.take;
    history.push({ type: 'take', id: t.id, prev: cleanEdit(t.edit) });
    t.edit = edit;
    eng.rebuildTake(t);
    afterEdit();
    return;
  }
  const tr = eng.track;
  const shift = edit.in - tr.edit.in;
  history.push({ type: 'track', prev: cleanEdit(tr.edit), shift });
  await applyTrackEdit(edit, shift);
}

/** La canción cambia de comienzo: las voces se corren igual para seguir en el tiempo. */
async function applyTrackEdit(edit, shift) {
  const tr = eng.track;
  tr.edit = edit;
  for (const t of eng.takes) t.trackStart -= shift;
  eng.pos = Math.max(0, eng.pos - shift);
  eng.rebuildTrack();
  if (eng.semis) await applySemis(eng.semis, true);
  afterEdit();
}

function splitTake(t, at) {
  const e = t.edit;
  const out = e.out ?? eng.rawDuration(t);
  if (at <= e.in + 0.05 || at >= out - 0.05) { toast('Poné el cursor dentro de la voz para dividirla'); return; }
  const prev = cleanEdit(e);
  const n = eng.takes.length;
  const second = eng.addTake({
    id: eng.nextId, dataId: t.dataId, name: `${t.name} (b)`, color: COLORES[n % COLORES.length],
    sampleRate: t.sampleRate, pcm: t.raw, trackStart: t.trackStart, nudge: t.nudge, latUsed: t.latUsed,
    videoBlob: t.videoBlob, videoOffset: t.videoOffset, videoDuration: t.videoDuration,
    volume: t.volume, muted: t.muted, semis: t.semis,
    edit: { in: at, out: e.out, sil: e.sil.filter(([, b]) => b > at) },
  });
  // que quede justo debajo de la original
  eng.takes.splice(eng.takes.indexOf(second), 1);
  eng.takes.splice(eng.takes.indexOf(t) + 1, 0, second);
  t.edit = { in: e.in, out: at, sil: e.sil.filter(([a]) => a < at) };
  eng.rebuildTake(t);
  history.push({ type: 'split', id: t.id, newId: second.id, prev });
  afterEdit();
  toast(`Listo: ahora hay "${t.name}" y "${second.name}"`);
}

async function undoEdit() {
  const h = history.pop();
  if (!h) return;
  if (h.type === 'track') {
    if (!eng.track) return;
    await applyTrackEdit(h.prev, -h.shift);
    return;
  }
  const t = eng.takes.find((o) => o.id === h.id);
  if (!t) return;
  if (h.type === 'split') { eng.removeTake(h.newId); stage.sync(eng.takes); }
  t.edit = h.prev;
  eng.rebuildTake(t);
  afterEdit();
}

// ---------- reproducción ----------
async function startPlay() {
  await eng.resume();
  const dur = eng.duration();
  if (!dur) { toast('Subí una canción o grabá una voz primero'); return; }
  if (eng.pos >= dur - 0.05) eng.pos = 0;
  ui.playFrom = eng.pos;
  eng.play();
  ui.mode = 'play';
  stage.wake();
  updButtons();
}
function stopPlay(back) {
  ui.stopAt = null;
  eng.stop();
  if (back) eng.pos = ui.playFrom;
  ui.mode = 'idle';
  updButtons();
}
function togglePlay() {
  if (ui.mode === 'play') stopPlay(false);
  else if (ui.mode === 'idle') startPlay();
}
function seek(t) {
  if (ui.mode === 'rec' || ui.mode === 'count' || ui.mode === 'export' || ui.mode === 'busy') return;
  stage.wake();
  if (ui.mode === 'play') { eng.stop(); eng.pos = t; ui.playFrom = t; eng.play(); }
  else eng.pos = t;
}
function toStart() { seek(0); }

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
  const n = eng.takes.length + 1;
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
      const n = eng.takes.length;
      d.name = `Voz ${eng.takes.length + 1}`;
      d.color = COLORES[n % COLORES.length];
      const take = eng.addTake(d);
      ui.selected = take.id;
      timeline.selected = take.id;
      await store.set('take:' + take.id, { pcm: d.pcm, videoBlob: d.videoBlob || null });
      saveMeta();
      toast(`¡${take.name} lista! Volvé a tocar ● para sumar otra encima`);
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
  if (!eng.track) { eng.semis = s; saveMeta(); renderTakes(); return; }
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
  saveMeta();
  renderTakes();
}

// ---------- canción ----------
async function loadTrackFile(file) {
  if (!file) return;
  if (ui.mode === 'play') stopPlay(false);
  ui.mode = 'busy';
  updButtons();
  showBusy(`Cargando "${file.name}"…`);
  try {
    eng.semis = ui.semisTarget;
    await eng.loadTrack(file, file.name.replace(/\.[^.]+$/, ''));
    history.length = 0;
    await store.set('track', file);
    saveMeta();
    toast('¡Canción lista! Tocá ● para grabar la primera voz');
  } catch (e) {
    console.error(e);
    toast('No pude leer ese archivo. Probá con un mp3, wav, m4a u ogg.', 5000);
  }
  hideBusy();
  ui.mode = 'idle';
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
  saveMeta();
  renderLatency();
  toast('Listo: las voces ya grabadas usan el desfase nuevo');
}

// ---------- exportar ----------
function openExport() {
  if (!eng.duration()) { toast('Todavía no hay nada para exportar'); return; }
  if (ui.mode === 'play') stopPlay(false);
  document.querySelectorAll('#fmtVideo button').forEach((b) => b.classList.toggle('on', b.dataset.fmt === ui.exportFmt));
  $('#exportEstado').textContent = '';
  $('#exportBar').style.width = '0';
  $('#btnCompartir').hidden = true;
  pendingFile = null;
  $('#dlgExportar').showModal();
  const pv = $('#exportCanvas');
  requestAnimationFrame(() => {
    const [W, H] = { vertical: [1080, 1920], cuadrado: [1080, 1080], horizontal: [1920, 1080] }[ui.exportFmt];
    const box = pv.parentElement;
    const k = Math.min(box.clientWidth / W, box.clientHeight / H);
    pv.width = Math.round(W * k); pv.height = Math.round(H * k);
    const g = pv.getContext('2d');
    g.fillStyle = '#1f7c6e'; g.fillRect(0, 0, pv.width, pv.height);
    const s = Math.min(pv.width, pv.height) * 0.5;
    drawBrote(g, { state: 'wave', t: 0, clock: 0 }, (pv.width - s) / 2, (pv.height - s) / 2, s);
  });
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
  const job = exportVideo(eng, stage, ui.exportFmt, $('#exportCanvas'), eng.track ? eng.track.name : TITULO,
    (p) => { $('#exportBar').style.width = Math.round(p * 100) + '%'; });
  ui.exportJob = job;
  try {
    const { blob, ext } = await job.done;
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
    const buf = await renderMix(eng);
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
  $('#btnPlay').addEventListener('click', togglePlay);
  $('#btnRec').addEventListener('click', toggleRec);
  $('#btnInicio').addEventListener('click', toStart);
  $('#fileTrack').addEventListener('change', (e) => { loadTrackFile(e.target.files[0]); e.target.value = ''; });
  $('#tonoMenos').addEventListener('click', () => changeSemis(-1));
  $('#tonoMas').addEventListener('click', () => changeSemis(1));
  $('#volPista').addEventListener('input', (e) => { eng.trackGain.gain.value = Number(e.target.value); saveMeta(); });
  document.querySelectorAll('#modoGrab button').forEach((b) => b.addEventListener('click', () => {
    ui.recMode = b.dataset.modo;
    localStorage.setItem('modoGrabacion', ui.recMode);
    updButtons();
  }));

  // ajustes
  $('#btnAjustes').addEventListener('click', () => {
    renderLatency();
    $('#selCuenta').value = String(ui.countdown);
    $('#chkTodas').checked = stage.showAll;
    $('#dlgAjustes').showModal();
    fillDevices();
  });
  $('#selMic').addEventListener('change', async (e) => {
    ui.micId = e.target.value; localStorage.setItem('micId', ui.micId);
    if (eng.stream) await ensureInput(eng.hasVideo()).catch(() => toast('No pude abrir ese micrófono'));
  });
  $('#selCam').addEventListener('change', async (e) => {
    ui.camId = e.target.value; localStorage.setItem('camId', ui.camId);
    if (eng.hasVideo()) await ensureInput(true).catch(() => toast('No pude abrir esa cámara'));
  });
  $('#calAuto').addEventListener('click', () => calibrate('auto'));
  $('#calClap').addEventListener('click', () => calibrate('clap'));
  $('#latSlider').addEventListener('input', (e) => { eng.setLatency(Number(e.target.value) / 1000, 'manual'); renderLatency(); });
  $('#latReset').addEventListener('click', () => { eng.setLatency(null); renderLatency(); });
  $('#latAplicar').addEventListener('click', applyLatencyToTakes);
  $('#chkMonitor').checked = localStorage.getItem('monitor') === '1';
  $('#chkMonitor').addEventListener('change', (e) => { localStorage.setItem('monitor', e.target.checked ? '1' : '0'); eng.setMonitor(e.target.checked); });
  $('#chkTodas').addEventListener('change', (e) => { stage.showAll = e.target.checked; localStorage.setItem('verTodas', e.target.checked ? '1' : '0'); });
  $('#selCuenta').addEventListener('change', (e) => { ui.countdown = Number(e.target.value); localStorage.setItem('cuenta', e.target.value); });
  $('#btnNuevo').addEventListener('click', async () => {
    if (ui.mode !== 'idle') return;
    if (!confirm('¿Empezar de cero? Se borran la canción y todas las voces de este proyecto.')) return;
    await store.clear().catch(() => {});
    eng.clear();
    history.length = 0;
    ui.selected = null; ui.semisTarget = 0;
    renderSemis();
    refresh();
    $('#dlgAjustes').close();
    toast('Proyecto nuevo');
  });

  // exportar
  $('#btnExportar').addEventListener('click', openExport);
  document.querySelectorAll('#fmtVideo button').forEach((b) => b.addEventListener('click', () => {
    if (ui.exportJob) return;
    ui.exportFmt = b.dataset.fmt;
    localStorage.setItem('formato', ui.exportFmt);
    openExport();
  }));
  $('#btnExpVideo').addEventListener('click', doExportVideo);
  $('#btnExpWav').addEventListener('click', doExportWav);
  $('#btnCompartir').addEventListener('click', shareFile);
  $('#btnEditarPista').addEventListener('click', () => openEditor({ kind: 'track' }));
  $('#dlgExportar').addEventListener('cancel', (e) => { if (ui.exportJob) e.preventDefault(); });
  $('#dlgExportar').addEventListener('close', () => { if (ui.exportJob) ui.exportJob.cancel(); });

  // teclado
  document.addEventListener('keydown', (e) => {
    if (e.target.matches('input, select, textarea') || document.querySelector('dialog[open]')) return;
    if (e.code === 'Space') { e.preventDefault(); togglePlay(); }
    else if (e.key === 'r' || e.key === 'R') { e.preventDefault(); toggleRec(); }
    else if (e.key === 'Home') { e.preventDefault(); toStart(); }
  });

  // el audio del navegador arranca recién con un toque
  document.addEventListener('pointerdown', () => eng.resume(), { capture: true });

  // soltar un archivo encima de la página
  document.addEventListener('dragover', (e) => e.preventDefault());
  document.addEventListener('drop', (e) => {
    e.preventDefault();
    const f = e.dataTransfer.files[0];
    if (f && ui.mode === 'idle') loadTrackFile(f);
  });
}

// ---------- bucle principal ----------
let lastTs = performance.now();
function loop(ts) {
  const dt = Math.min(0.1, (ts - lastTs) / 1000);
  lastTs = ts;
  const running = eng.playing;
  // al exportar, los videos siguen el reloj interno (lo que se graba), no lo que se oye
  const time = ui.mode === 'export' ? eng.time() : eng.heardTime();

  if (ui.mode === 'play' && eng.time() >= eng.duration() + 0.1) stopPlay(true);
  if (ui.mode === 'play' && ui.stopAt != null && eng.heardTime() >= ui.stopAt) { ui.stopAt = null; stopPlay(true); }
  if (ui.mode === 'rec' && eng.track && eng.time() >= eng.track.buffer.duration + 0.4) finishRec();

  const mic = eng.stream ? eng.micLevel() : 0;
  let msg = '';
  if (!eng.track && !eng.takes.length) msg = 'Subí una canción con el botón Canción (o arrastrala acá) y tocá ● para cantar encima.';
  else if (!eng.takes.length) msg = 'Tocá ● para grabar tu primera voz. Después volvé atrás y sumá otra encima.';
  else if (!running) msg = 'Tocá ▶ para escuchar, o ● para sumar otra voz.';
  stage.update({ time, running, recording: ui.mode === 'rec', dt, micLevel: mic, message: msg });

  const recFrom = ui.mode === 'rec' ? eng.rec?.recPos ?? null : null;
  timeline.draw(running ? time : eng.pos, recFrom);
  $('#tNow').textContent = fmt(running ? time : eng.pos, true);
  $('#tDur').textContent = '/ ' + fmt(eng.duration());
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
  requestAnimationFrame(loop);
}

async function init() {
  stage = new Stage(eng, $('#stage'), $('#tiles'), $('#centro'), $('#stageBrote'), $('#stageMsg'));
  stage.showAll = localStorage.getItem('verTodas') === '1';
  try {
    await eng.init();
  } catch (e) {
    console.error(e);
    $('#stageMsg').textContent = 'Este navegador no soporta el audio que necesita la app. Probá con Chrome o Edge actualizados.';
    return;
  }
  timeline = new Timeline($('#timeline'), eng, { onSeek: seek, onSelect: selectTake });
  editor = new Editor(eng, {
    setEdit: setEdit, split: splitTake, undo: undoEdit, canUndo: () => history.length > 0,
    playMix: (a, b) => { if (ui.mode === 'play') stopPlay(false); eng.pos = Math.max(0, a); startPlay().then(() => { ui.stopAt = b; ui.playFrom = Math.max(0, a); }); },
    stopMix: () => { if (ui.mode === 'play') stopPlay(true); },
    toast,
  });
  bindUI();
  renderSemis();
  refresh();
  requestAnimationFrame(loop);
  if (navigator.storage?.persist) navigator.storage.persist().catch(() => {});
  if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
  await restore();
}

init();
window.broteVoces = { eng, ui };
