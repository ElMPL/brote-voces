// Exportar: audio final (WAV, al instante) y video final (se graba en tiempo real).
import { AnimLayout } from './layout.js';
import { pickMime } from './engine.js';

const VIDEO_MIMES = [
  'video/mp4;codecs=avc1.640028,mp4a.40.2', 'video/mp4;codecs=avc1,mp4a.40.2', 'video/mp4',
  'video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm',
];
export const FORMATOS = { vertical: [1080, 1920], cuadrado: [1080, 1080], horizontal: [1920, 1080] };

export function download(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}

/** Mezcla todo con un OfflineAudioContext (exacto y más rápido que tiempo real). */
export async function renderMix(eng) {
  const sr = eng.ctx.sampleRate;
  const len = Math.ceil(eng.duration() * sr + sr / 4);
  const oc = new OfflineAudioContext(2, Math.max(len, sr), sr);
  if (eng.track) {
    const s = oc.createBufferSource();
    s.buffer = eng.current || eng.track.buffer;
    const g = oc.createGain();
    g.gain.value = eng.trackGain.gain.value;
    s.connect(g).connect(oc.destination);
    s.start(0);
  }
  for (const t of eng.takes) {
    if (t.muted) continue;
    const s = oc.createBufferSource();
    s.buffer = t.buffer;
    const g = oc.createGain();
    g.gain.value = t.volume;
    s.connect(g).connect(oc.destination);
    const st = eng.start(t);
    if (st >= 0) s.start(st); else s.start(0, -st);
  }
  return oc.startRendering();
}

export function wavBlob(buf) {
  const ch = buf.numberOfChannels, len = buf.length, sr = buf.sampleRate;
  const data = new DataView(new ArrayBuffer(44 + len * ch * 2));
  const w = (o, s) => { for (let i = 0; i < s.length; i++) data.setUint8(o + i, s.charCodeAt(i)); };
  w(0, 'RIFF'); data.setUint32(4, 36 + len * ch * 2, true); w(8, 'WAVE');
  w(12, 'fmt '); data.setUint32(16, 16, true); data.setUint16(20, 1, true); data.setUint16(22, ch, true);
  data.setUint32(24, sr, true); data.setUint32(28, sr * ch * 2, true); data.setUint16(32, ch * 2, true); data.setUint16(34, 16, true);
  w(36, 'data'); data.setUint32(40, len * ch * 2, true);
  const chans = [];
  for (let c = 0; c < ch; c++) chans.push(buf.getChannelData(c));
  let peak = 0;
  for (const d of chans) for (let i = 0; i < len; i++) peak = Math.max(peak, Math.abs(d[i]));
  const gain = peak > 0.98 ? 0.98 / peak : 1; // evita que sature si hay muchas voces
  let o = 44;
  for (let i = 0; i < len; i++) {
    for (let c = 0; c < ch; c++) {
      const v = Math.max(-1, Math.min(1, chans[c][i] * gain));
      data.setInt16(o, v < 0 ? v * 0x8000 : v * 0x7fff, true);
      o += 2;
    }
  }
  return new Blob([data], { type: 'audio/wav' });
}

/**
 * Graba el video final: reproduce la canción desde el principio y va dibujando
 * el escenario en un canvas, mientras el MediaRecorder junta imagen y sonido.
 */
export function exportVideo(eng, stage, fmt, preview, title, onProgress) {
  const [W, H] = FORMATOS[fmt];
  const canvas = document.createElement('canvas');
  canvas.width = W; canvas.height = H;
  const g = canvas.getContext('2d');
  const pg = preview.getContext('2d');
  const scale = Math.min(preview.parentElement.clientWidth / W, preview.parentElement.clientHeight / H);
  preview.width = Math.round(W * scale); preview.height = Math.round(H * scale);

  const dest = eng.ctx.createMediaStreamDestination();
  eng.master.connect(dest);
  const stream = new MediaStream([...canvas.captureStream(30).getVideoTracks(), ...dest.stream.getAudioTracks()]);
  const mime = pickMime(VIDEO_MIMES);
  const rec = new MediaRecorder(stream, { mimeType: mime || undefined, videoBitsPerSecond: 8_000_000, audioBitsPerSecond: 192_000 });
  const chunks = [];
  rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
  const layout = new AnimLayout();
  const dur = eng.duration();
  let stopFlag = false, last = performance.now();

  const done = new Promise((resolve, reject) => {
    rec.onstop = () => {
      eng.master.disconnect(dest);
      stream.getTracks().forEach((t) => t.stop());
      if (stopFlag === 'cancel') return reject(new Error('cancelado'));
      resolve({ blob: new Blob(chunks, { type: rec.mimeType || mime || 'video/webm' }), ext: (rec.mimeType || mime).includes('mp4') ? 'mp4' : 'webm' });
    };
    rec.onerror = (e) => reject(e.error || e);
  });

  stage.drawTo(g, W, H, layout, 0, 0.016, title);
  eng.stop();
  eng.pos = 0;
  rec.start(1000);
  eng.play(0);

  const frame = () => {
    const now = performance.now();
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    const t = eng.time();
    stage.drawTo(g, W, H, layout, t, dt, title);
    pg.drawImage(canvas, 0, 0, preview.width, preview.height);
    onProgress(Math.min(1, t / dur));
    if (stopFlag) return;
    if (t >= dur + 0.3) { finish(); return; }
    requestAnimationFrame(frame);
  };
  const finish = (why = 'ok') => {
    if (stopFlag) return;
    stopFlag = why;
    eng.stop();
    eng.pos = 0;
    setTimeout(() => rec.stop(), 150);
  };
  requestAnimationFrame(frame);
  return { done, cancel: () => finish('cancel') };
}
