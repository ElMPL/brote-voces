// Compresor y limitador sin retardo. El compresor del navegador atrasa el
// sonido 6 ms: acá las voces tienen que quedar en su lugar, así que va uno propio.
class Compresor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      { name: 'umbral', defaultValue: -1, minValue: -80, maxValue: 0, automationRate: 'k-rate' },
      { name: 'razon', defaultValue: 100, minValue: 1, maxValue: 1000, automationRate: 'k-rate' },
      { name: 'ataque', defaultValue: 0, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
      { name: 'suelta', defaultValue: 0.09, minValue: 0.001, maxValue: 2, automationRate: 'k-rate' },
      { name: 'extra', defaultValue: 0, minValue: -24, maxValue: 36, automationRate: 'k-rate' },
    ];
  }
  constructor() { super(); this.gr = 0; }
  process(inputs, outputs, p) {
    const inp = inputs[0], out = outputs[0];
    if (!inp.length) { for (const c of out) c.fill(0); return true; }
    const n = out[0].length, thr = p.umbral[0], pend = 1 - 1 / p.razon[0], mk = p.extra[0];
    const lin = 10 ** (thr / 20);
    const at = p.ataque[0] > 0 ? Math.exp(-1 / (p.ataque[0] * sampleRate)) : 0;
    const re = Math.exp(-1 / (p.suelta[0] * sampleRate));
    const a = inp[0], b = inp[1] || inp[0], oa = out[0], ob = out[1];
    let gr = this.gr;
    for (let i = 0; i < n; i++) {
      const v = Math.max(Math.abs(a[i]), Math.abs(b[i]));
      const meta = v > lin ? (20 * Math.log10(v) - thr) * pend : 0;
      const k = meta > gr ? at : re;
      gr = meta + (gr - meta) * k;
      if (gr < 1e-5) gr = 0;
      const g = gr === 0 && mk === 0 ? 1 : 10 ** ((mk - gr) / 20);
      oa[i] = a[i] * g;
      if (ob) ob[i] = b[i] * g;
    }
    this.gr = gr;
    return true;
  }
}
registerProcessor('compresor', Compresor);
