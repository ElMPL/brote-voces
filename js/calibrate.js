// Medición del desfase de ida y vuelta (salida → oído/mic → entrada).
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function median(a) {
  const s = [...a].sort((x, y) => x - y);
  return s.length ? s[s.length >> 1] : 0;
}

/**
 * Automática, con parlantes: la app suena clics y busca en el micrófono cuándo
 * llegan. El resultado es exactamente el desfase que hay que descontar.
 */
export async function measureLoopback(eng, onTick) {
  const ctx = eng.ctx, sr = ctx.sampleRate;
  const len = Math.round(sr * 0.006);
  const click = new Float32Array(len);
  let seed = 7;
  for (let i = 0; i < len; i++) {
    seed = (seed * 16807) % 2147483647;
    click[i] = ((seed / 2147483647) * 2 - 1) * Math.exp(-i / (len / 4));
  }
  const buf = ctx.createBuffer(1, len, sr);
  buf.copyToChannel(click, 0);

  const n = 8, gap = 0.7, maxLag = Math.round(sr * 0.62);
  const t0 = ctx.currentTime + 0.4;
  eng.beginCapture();
  for (let i = 0; i < n; i++) {
    const s = ctx.createBufferSource();
    s.buffer = buf;
    s.connect(ctx.destination);
    s.start(t0 + i * gap);
    setTimeout(() => onTick && onTick(i), (t0 + i * gap - ctx.currentTime) * 1000);
  }
  await sleep((0.4 + n * gap + 0.4) * 1000);
  const rec = await eng.endCapture(eng.frameAt(t0), eng.frameAt(t0 + n * gap + 0.05));

  const delays = [];
  for (let i = 0; i < n; i++) {
    const base = Math.round(i * gap * sr);
    let best = 0, bestLag = -1, sum = 0, cnt = 0;
    for (let lag = 0; lag < maxLag; lag++) {
      let s = 0;
      const o = base + lag;
      if (o + len >= rec.length) break;
      for (let j = 0; j < len; j++) s += rec[o + j] * click[j];
      const v = Math.abs(s);
      sum += v; cnt++;
      if (v > best) { best = v; bestLag = lag; }
    }
    const mean = cnt ? sum / cnt : 0;
    if (bestLag >= 0 && best > mean * 8) delays.push(bestLag / sr);
  }
  if (delays.length < 5) {
    return { ok: false, msg: 'No escuché bien los clics. Subí el volumen de los parlantes, acercá el micrófono y probá de nuevo (sin auriculares).' };
  }
  const m = median(delays);
  const spread = median(delays.map((d) => Math.abs(d - m)));
  if (spread > 0.004) {
    return { ok: false, msg: 'Los clics llegaron muy desparejos. Probá en un lugar más silencioso o con más volumen.' };
  }
  return { ok: true, latency: m };
}

/**
 * Con auriculares (sirve también con bluetooth): la persona aplaude junto con
 * cada pitido. Se busca el corrimiento que mejor explica los aplausos.
 */
export async function measureClaps(eng, onTick) {
  const ctx = eng.ctx, sr = ctx.sampleRate;
  const n = 12, gap = 0.6, lead = 2; // los dos primeros pitidos son para agarrar el ritmo
  const t0 = ctx.currentTime + 0.5;
  eng.beginCapture();
  for (let i = 0; i < n; i++) {
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.frequency.value = i < lead ? 660 : 990;
    const t = t0 + i * gap;
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(0.5, t + 0.004);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.09);
    o.connect(g).connect(ctx.destination);
    o.start(t); o.stop(t + 0.1);
    setTimeout(() => onTick && onTick(i), (t - ctx.currentTime) * 1000);
  }
  await sleep((0.5 + n * gap + 0.6) * 1000);
  const rec = await eng.endCapture(eng.frameAt(t0), eng.frameAt(t0 + n * gap + 0.5));

  // envolvente cada 1 ms y detección de golpes
  const hop = sr / 1000, m = Math.floor(rec.length / hop);
  const env = new Float32Array(m);
  let peak = 0;
  for (let i = 0; i < m; i++) {
    let s = 0;
    const a = Math.floor(i * hop), b = Math.floor((i + 1) * hop);
    for (let j = a; j < b; j++) s = Math.max(s, Math.abs(rec[j]));
    env[i] = s;
    if (s > peak) peak = s;
  }
  const thr = Math.max(0.02, peak * 0.25);
  const onsets = [];
  let lastOn = -1000;
  for (let i = 30; i < m; i++) {
    if (env[i] < thr || i - lastOn < 180) continue;
    let bg = 0;
    for (let j = i - 30; j < i - 10; j++) bg += env[j];
    bg /= 20;
    if (env[i] > bg * 4) { onsets.push(i / 1000); lastOn = i; }
  }

  const beats = [];
  for (let i = lead; i < n; i++) beats.push(i * gap);
  let bestL = 0, bestCount = 0;
  for (let L = -0.05; L <= 0.55; L += 0.001) {
    let c = 0;
    for (const o of onsets) if (beats.some((b) => Math.abs(o - (b + L)) < 0.035)) c++;
    if (c > bestCount) { bestCount = c; bestL = L; }
  }
  if (bestCount < 6) {
    return { ok: false, msg: `Escuché ${onsets.length} aplausos pero pocos en el tiempo. Aplaudí fuerte, justo en cada pitido agudo.` };
  }
  const res = [];
  for (const o of onsets) for (const b of beats) if (Math.abs(o - (b + bestL)) < 0.035) res.push(o - b);
  return { ok: true, latency: median(res), count: bestCount };
}
