import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

// The capture worklet runs in the AudioWorkletGlobalScope: here its globals are stand-ins, and the file runs as is.
function load(rate = 1000) {
  const scope: { sampleRate: number; currentFrame: number; Proc?: new () => { port: { posted: unknown[] }; process: (inputs: Float32Array[][]) => boolean } } = { sampleRate: rate, currentFrame: 0 }
  class AudioWorkletProcessor { port = { posted: [] as unknown[], postMessage(m: unknown) { this.posted.push(m) } } }
  const source = readFileSync(join(process.cwd(), 'src', 'lib', 'pcm-worklet.js'), 'utf-8')
  new Function('AudioWorkletProcessor', 'registerProcessor', 'scope', `with (scope) { ${source} }`)(
    AudioWorkletProcessor, (_name: string, proc: new () => never) => { scope.Proc = proc }, scope)
  return scope
}

describe('the capture worklet keeps the clock (#313)', () => {
  it('turns a quantum with no input, and quanta never rendered, into silence of the same length', () => {
    const scope = load(2560) // a render quantum is 128 frames; a block (100 ms) is 256
    const proc = new scope.Proc!()
    const quantum = (value: number) => [[new Float32Array(128).fill(value)]]
    proc.process(quantum(0.5)); scope.currentFrame += 128
    proc.process([[]]); scope.currentFrame += 128 // a stalled track hands over nothing
    scope.currentFrame += 256 // two quanta never rendered
    proc.process(quantum(0.25)); scope.currentFrame += 128
    const blocks = proc.port.posted.filter((m): m is Float32Array => m instanceof Float32Array)
    expect(blocks.length).toBe(2)
    expect(Array.from(blocks[0]!.slice(0, 128)).every(v => v === 0.5)).toBe(true)
    expect(Array.from(blocks[0]!.slice(128)).every(v => v === 0)).toBe(true)
    expect(Array.from(blocks[1]!).every(v => v === 0)).toBe(true)
    // a second on, it says what it filled in, in seconds
    for (let i = 0; i < 20; i++) { proc.process(quantum(0.1)); scope.currentFrame += 128 }
    const stats = proc.port.posted.find(m => !(m instanceof Float32Array)) as { lost: number; empty: number }
    expect(stats).toEqual({ lost: 0.1, empty: 0.05 })
  })
})
