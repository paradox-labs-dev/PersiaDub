class PCMDownsamplerProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.targetSampleRate = 16000;
    this.ratio = sampleRate / this.targetSampleRate;
    this.phase = 0;
    this.prevSample = 0;
    this.chunkSize = 320; // 20ms @ 16kHz
    this.buffer = new Int16Array(this.chunkSize);
    this.offset = 0;
  }

  process(inputs) {
    const input = inputs[0];
    if (!input || input.length === 0 || !input[0]) return true;

    const ch0 = input[0];
    const ch1 = input.length > 1 ? input[1] : null;
    const len = ch0.length;

    const mono = new Float32Array(len);
    if (ch1) {
      for (let i = 0; i < len; i++) mono[i] = (ch0[i] + ch1[i]) * 0.5;
    } else {
      mono.set(ch0);
    }

    while (this.phase < len) {
      const idx = Math.floor(this.phase);
      const frac = this.phase - idx;
      const s0 = idx === 0 ? this.prevSample : mono[idx - 1];
      const s1 = mono[idx];
      let sample = s0 + (s1 - s0) * frac;

      if (sample > 1) sample = 1;
      else if (sample < -1) sample = -1;

      this.buffer[this.offset++] = sample < 0 ? sample * 0x8000 : sample * 0x7fff;

      if (this.offset >= this.chunkSize) {
        const out = this.buffer;
        this.port.postMessage(out.buffer, [out.buffer]);
        this.buffer = new Int16Array(this.chunkSize);
        this.offset = 0;
      }

      this.phase += this.ratio;
    }

    this.phase -= len;
    this.prevSample = mono[len - 1];
    return true;
  }
}

registerProcessor('pcm-downsampler-processor', PCMDownsamplerProcessor);
