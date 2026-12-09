// The capture worklet of neuroflow live (lib/recorder.ts): mixes its input to mono and posts 100 ms blocks at the
// audio context's own rate; lib/audio.ts brings them to 16 kHz and cuts them at pauses. Plain JavaScript, served as
// a same-origin file: the app's Content-Security-Policy allows no blob: script.

class PcmBlocks extends AudioWorkletProcessor {
  constructor() {
    super()
    this.size = Math.round(sampleRate / 10)
    this.block = new Float32Array(this.size)
    this.at = 0
  }

  process(inputs) {
    const input = inputs[0]
    if (!input || !input.length) return true
    const channels = input.length
    const frames = input[0].length
    for (let i = 0; i < frames; i++) {
      let sum = 0
      for (let c = 0; c < channels; c++) sum += input[c][i]
      this.block[this.at++] = sum / channels
      if (this.at === this.size) {
        this.port.postMessage(this.block, [this.block.buffer])
        this.block = new Float32Array(this.size)
        this.at = 0
      }
    }
    return true
  }
}

registerProcessor('nf-pcm-blocks', PcmBlocks)
