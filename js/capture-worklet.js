// Captura el micrófono muestra por muestra, con el número de cuadro exacto del
// reloj de audio. Así cada voz se ubica en la pista sin depender de cuándo
// arrancó un MediaRecorder (que tiene saltos de decenas de milisegundos).
class Captura extends AudioWorkletProcessor {
  constructor() {
    super();
    this.size = 2048;
    this.buf = new Float32Array(this.size);
    this.n = 0;
    this.first = 0;
  }

  process(inputs) {
    const inp = inputs[0];
    const len = 128;
    if (this.n === 0) this.first = currentFrame;
    if (inp && inp.length) {
      const a = inp[0];
      if (inp.length > 1) {
        const b = inp[1];
        for (let i = 0; i < a.length; i++) this.buf[this.n + i] = (a[i] + b[i]) * 0.5;
      } else {
        this.buf.set(a, this.n);
      }
    }
    // sin entrada conectada el bloque queda en cero, pero el tiempo sigue corriendo
    this.n += len;
    if (this.n >= this.size) {
      this.port.postMessage({ frame: this.first, data: this.buf }, [this.buf.buffer]);
      this.buf = new Float32Array(this.size);
      this.n = 0;
    }
    return true;
  }
}

registerProcessor('captura', Captura);
