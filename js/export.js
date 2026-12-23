// Exportar: audio final (WAV, al instante) y video final (se graba en tiempo real).
import { pickMime } from './engine.js';
import { FORMATOS } from './stage.js';

const VIDEO_MIMES = [
  'video/mp4;codecs=avc1.640028,mp4a.40.2', 'video/mp4;codecs=avc1,mp4a.40.2', 'video/mp4',
  'video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm',
];

export function download(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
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
 * la pantalla en un canvas, mientras el MediaRecorder junta imagen y sonido.
 */
export function exportVideo(eng, stage, fmt, preview, onProgress) {
  const [W, H] = FORMATOS[fmt];
  const canvas = document.createElement('canvas');
  canvas.width = W; canvas.height = H;
  const g = canvas.getContext('2d');
  const pg = preview.getContext('2d');

  const dest = eng.ctx.createMediaStreamDestination();
  const mime = pickMime(VIDEO_MIMES);
  const stream = new MediaStream([...canvas.captureStream(30).getVideoTracks(), ...dest.stream.getAudioTracks()]);
  const rec = new MediaRecorder(stream, { mimeType: mime || undefined, videoBitsPerSecond: 8_000_000, audioBitsPerSecond: 192_000 });
  const chunks = [];
  rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
  eng.stop();
  eng.patMode = false;
  eng.pos = 0;
  eng.salida.connect(dest);
  const loop = eng.loop.on;
  eng.loop.on = false; eng.sinMetro = true;
  const dur = eng.duration();
  let fin = null;

  let fallo;
  const done = new Promise((resolve, reject) => {
    fallo = reject;
    rec.onstop = () => {
      eng.salida.disconnect(dest);
      stream.getTracks().forEach((t) => t.stop());
      if (fin === 'cancel') return reject(new Error('cancelado'));
      const type = rec.mimeType || mime || 'video/webm';
      resolve({ blob: new Blob(chunks, { type }), ext: type.includes('mp4') ? 'mp4' : 'webm' });
    };
    rec.onerror = (e) => reject(e.error || e);
  });
  const finish = (why = 'ok') => {
    if (fin) return;
    fin = why;
    eng.stop();
    eng.pos = 0;
    eng.loop.on = loop; eng.sinMetro = false;
    // si se canceló antes de empezar no hay nada que cerrar
    if (rec.state === 'inactive') rec.onstop(); else setTimeout(() => rec.stop(), 150);
  };

  const arrancar = async () => {
    // antes de grabar, cada video tiene que estar parado en su primer cuadro
    await stage.preparado();
    if (fin) return;
    stage.apagar();
    stage.pintar(g, W, H);
    rec.start(1000);
    eng.play(0);
    requestAnimationFrame(frame);
  };
  // stage.avanzar() lo llama el bucle principal con el reloj de lo que se graba
  const frame = () => {
    if (fin) return;
    const t = eng.time();
    stage.pintar(g, W, H);
    pg.drawImage(canvas, 0, 0, preview.width, preview.height);
    onProgress(Math.min(1, t / dur));
    if (t >= dur + 0.3) { finish(); return; }
    requestAnimationFrame(frame);
  };
  arrancar().catch((e) => { finish('cancel'); fallo(e); });
  return { done, cancel: () => finish('cancel') };
}
