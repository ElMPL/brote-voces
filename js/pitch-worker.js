// Cambio de tono sin cambiar la duración: vocoder de fase con bloqueo de fase
// (Laroche–Dolson) que estira la pista, y después se remuestrea a la duración
// original. Corre en un worker para no trabar la interfaz.
const N = 4096, HALF = N / 2, HS = 1024;
const TAU = Math.PI * 2;

const win = new Float64Array(N);
for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos((TAU * i) / N);

const rev = new Uint32Array(N);
{
  const bits = Math.log2(N);
  for (let i = 0; i < N; i++) {
    let r = 0;
    for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b);
    rev[i] = r;
  }
}
const cosT = new Float64Array(HALF), sinT = new Float64Array(HALF);
for (let i = 0; i < HALF; i++) { cosT[i] = Math.cos((TAU * i) / N); sinT[i] = Math.sin((TAU * i) / N); }

function fft(re, im, inverse) {
  for (let i = 0; i < N; i++) {
    const j = rev[i];
    if (j > i) {
      let t = re[i]; re[i] = re[j]; re[j] = t;
      t = im[i]; im[i] = im[j]; im[j] = t;
    }
  }
  for (let size = 2; size <= N; size <<= 1) {
    const half = size >> 1, step = N / size;
    for (let i = 0; i < N; i += size) {
      for (let j = 0, k = 0; j < half; j++, k += step) {
        const wr = cosT[k], wi = inverse ? sinT[k] : -sinT[k];
        const a = i + j, b = a + half;
        const tr = re[b] * wr - im[b] * wi;
        const ti = re[b] * wi + im[b] * wr;
        re[b] = re[a] - tr; im[b] = im[a] - ti;
        re[a] += tr; im[a] += ti;
      }
    }
  }
}

/** Estira x en el tiempo por un factor r manteniendo la altura. */
function stretch(x, r, progress) {
  const ha = HS / r;
  const outLen = Math.round(x.length * r);
  const y = new Float32Array(outLen + N);
  const re = new Float64Array(N), im = new Float64Array(N);
  const mag = new Float64Array(HALF + 1), ph = new Float64Array(HALF + 1);
  const prevPh = new Float64Array(HALF + 1), syn = new Float64Array(HALF + 1);
  const freq = new Float64Array(HALF + 1), tmp = new Float64Array(HALF + 1);
  const peaks = new Int32Array(HALF + 1);
  const norm = 1 / (N * 1.5); // 1/N de la IFFT y suma de hann² con salto N/4
  const frames = Math.ceil((outLen + HALF) / HS) + 1;
  let prevIa = 0;

  for (let k = 0; k < frames; k++) {
    const ia = Math.round(k * ha) - HALF;
    const os = k * HS - HALF;
    for (let i = 0; i < N; i++) {
      const s = ia + i;
      re[i] = s >= 0 && s < x.length ? x[s] * win[i] : 0;
      im[i] = 0;
    }
    fft(re, im, false);
    for (let b = 0; b <= HALF; b++) {
      mag[b] = Math.hypot(re[b], im[b]);
      ph[b] = Math.atan2(im[b], re[b]);
    }

    if (k === 0) {
      syn.set(ph);
    } else {
      const da = ia - prevIa;
      for (let b = 0; b <= HALF; b++) {
        const omega = (TAU * b) / N;
        let d = ph[b] - prevPh[b] - omega * da;
        d -= TAU * Math.round(d / TAU);
        freq[b] = omega + d / da;
      }
      let np = 0;
      for (let b = 1; b < HALF; b++) if (mag[b] > mag[b - 1] && mag[b] >= mag[b + 1]) peaks[np++] = b;
      if (np === 0) {
        for (let b = 0; b <= HALF; b++) syn[b] += HS * freq[b];
      } else {
        let start = 0;
        for (let q = 0; q < np; q++) {
          const p = peaks[q];
          const end = q + 1 < np ? (p + peaks[q + 1]) >> 1 : HALF;
          const rot = syn[p] + HS * freq[p] - ph[p];
          for (let b = start; b <= end; b++) tmp[b] = ph[b] + rot;
          start = end + 1;
        }
        syn.set(tmp);
      }
    }
    prevPh.set(ph);
    prevIa = ia;
    if ((k & 63) === 0) for (let b = 0; b <= HALF; b++) syn[b] %= TAU;

    for (let b = 0; b <= HALF; b++) { re[b] = mag[b] * Math.cos(syn[b]); im[b] = mag[b] * Math.sin(syn[b]); }
    im[0] = 0; im[HALF] = 0;
    for (let b = 1; b < HALF; b++) { re[N - b] = re[b]; im[N - b] = -im[b]; }
    fft(re, im, true);
    for (let i = 0; i < N; i++) {
      const t = os + i;
      if (t >= 0 && t < y.length) y[t] += re[i] * win[i] * norm;
    }
    if ((k & 127) === 0) progress(k / frames);
  }
  return y.subarray(0, outLen);
}

function pitchShift(x, ratio, progress) {
  if (ratio === 1) return x.slice();
  const st = stretch(x, ratio, progress);
  const out = new Float32Array(x.length);
  const L = st.length;
  const at = (i) => (i < 0 ? 0 : i >= L ? 0 : st[i]);
  for (let n = 0; n < out.length; n++) {
    const pos = n * ratio;
    const i = Math.floor(pos), f = pos - i;
    const y0 = at(i - 1), y1 = at(i), y2 = at(i + 1), y3 = at(i + 2);
    out[n] = y1 + 0.5 * f * (y2 - y0 + f * (2 * y0 - 5 * y1 + 4 * y2 - y3 + f * (3 * (y1 - y2) + y3 - y0)));
  }
  return out;
}

self.onmessage = (e) => {
  const { id, ratio, channels } = e.data;
  const out = [];
  let last = 0;
  channels.forEach((ch, ci) => {
    out.push(pitchShift(ch, ratio, (p) => {
      const total = (ci + p) / channels.length;
      const now = Date.now();
      if (now - last > 120) { last = now; self.postMessage({ id, progress: total }); }
    }));
  });
  self.postMessage({ id, done: true, channels: out }, out.map((c) => c.buffer));
};
