class PcmCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this._buffer = [];
    this._targetSampleRate = 16000;
  }

  process(inputs) {
    const input = inputs[0];
    if (!input || input.length === 0) return true;
    const channelData = input[0];
    if (!channelData || channelData.length === 0) return true;

    const inputRate = sampleRate;
    const ratio = inputRate / this._targetSampleRate;

    // Simple linear resampling from AudioContext sampleRate to 16kHz mono PCM16.
    if (Math.abs(ratio - 1) < 0.001) {
      for (let i = 0; i < channelData.length; i++) {
        this._buffer.push(channelData[i]);
      }
    } else {
      const outLen = Math.floor(channelData.length / ratio);
      for (let i = 0; i < outLen; i++) {
        const srcIdx = i * ratio;
        const idx0 = Math.floor(srcIdx);
        const idx1 = Math.min(idx0 + 1, channelData.length - 1);
        const frac = srcIdx - idx0;
        const sample = channelData[idx0] * (1 - frac) + channelData[idx1] * frac;
        this._buffer.push(sample);
      }
    }

    // Emit chunks of ~100ms (1600 samples at 16kHz) for low latency.
    const CHUNK_SIZE = 1600;
    while (this._buffer.length >= CHUNK_SIZE) {
      const slice = this._buffer.splice(0, CHUNK_SIZE);
      const pcm16 = new Int16Array(CHUNK_SIZE);
      for (let i = 0; i < CHUNK_SIZE; i++) {
        const clamped = Math.max(-1, Math.min(1, slice[i]));
        pcm16[i] = clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff;
      }
      this.port.postMessage(pcm16.buffer, [pcm16.buffer]);
    }

    return true;
  }
}

registerProcessor('pcm-capture-processor', PcmCaptureProcessor);
