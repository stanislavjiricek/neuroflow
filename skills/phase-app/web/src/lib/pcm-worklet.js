// The capture worklet of neuroflow live (lib/recorder.ts): mixes its input to mono and posts 100 ms blocks at the
// audio context's own rate; lib/audio.ts brings them to 16 kHz and cuts them at pauses. Plain JavaScript, served as
// a same-origin file: the app's Content-Security-Policy allows no blob: script.
//
// Time never slips (#313: a browser that stopped handing the microphone over lost 3.5 minutes of a meeting, and every
// line after it was stamped minutes early). A render quantum with no input (a muted or stalled track) and a jump of the
// audio clock (quanta the browser never rendered) both become silence of the same length, so a block's place in the
// recording is always the clock's; and every second the worklet says how much it filled in (`{lost, empty}`, in
// seconds), so the window can warn while it records.

class PcmBlocks extends AudioWorkletProcessor {
  constructor() {
    super()
    this.size = Math.round(sampleRate / 10)
    this.block = new Float32Array(this.size)
    this.at = 0
    this.next = -1
    this.lost = 0
    this.empty = 0
    this.reported = 0
  }

  push(value) {
    this.block[this.at++] = value
    if (this.at === this.size) {
      this.port.postMessage(this.block, [this.block.buffer])
      this.block = new Float32Array(this.size)
      this.at = 0
    }
  }

  process(inputs) {
    const input = inputs[0]
    const frames = input && input.length ? input[0].length : 128
    if (this.next >= 0 && currentFrame > this.next) {
      const gap = Math.min(currentFrame - this.next, sampleRate * 60) // quanta never rendered: their time, as silence
      for (let i = 0; i < gap; i++) this.push(0)
      this.lost += gap
    }
    this.next = currentFrame + frames
    if (!input || !input.length) {
      for (let i = 0; i < frames; i++) this.push(0) // no sound handed over: silence, so the clock goes on
      this.empty += frames
    } else {
      const channels = input.length
      for (let i = 0; i < frames; i++) {
        let sum = 0
        for (let c = 0; c < channels; c++) sum += input[c][i]
        this.push(sum / channels)
      }
    }
    if (currentFrame - this.reported >= sampleRate) {
      this.reported = currentFrame
      if (this.lost || this.empty) this.port.postMessage({ lost: this.lost / sampleRate, empty: this.empty / sampleRate })
    }
    return true
  }
}

registerProcessor('nf-pcm-blocks', PcmBlocks)
