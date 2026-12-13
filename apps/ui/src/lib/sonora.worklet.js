// Sonora processes 10 ms frames. Drain the previous frame as the next one fills.
const FRAME_SIZE = 480;

class SonoraProcessor extends AudioWorkletProcessor {
  constructor({ processorOptions: { module, denoise, gain, echo, delayMs } }) {
    super();
    const { memory, sonora_init, sonora_process } = new WebAssembly.Instance(module).exports;
    this.memory = memory;
    this.processFrame = sonora_process;
    this.bufferStart = sonora_init(denoise, gain, echo, delayMs);
    this.echo = echo;
    this.offset = 0;
    this.destroyed = false;
    this.port.onmessage = ({ data }) => {
      if (data === "destroy") this.destroyed = true;
    };
    this.refreshBuffers();
  }

  refreshBuffers() {
    this.inputFrame = new Float32Array(this.memory.buffer, this.bufferStart, FRAME_SIZE);
    const outputStart = this.bufferStart + FRAME_SIZE * Float32Array.BYTES_PER_ELEMENT;
    this.outputFrame = new Float32Array(this.memory.buffer, outputStart, FRAME_SIZE);
    if (this.echo) {
      const renderStart = outputStart + FRAME_SIZE * Float32Array.BYTES_PER_ELEMENT;
      this.renderFrame = new Float32Array(this.memory.buffer, renderStart, FRAME_SIZE);
    }
  }

  process(inputs, outputs) {
    if (this.destroyed) return false;
    const input = inputs[0][0];
    const render = inputs[1]?.[0];
    const output = outputs[0][0];
    for (let i = 0; i < output.length; i++) {
      output[i] = this.outputFrame[this.offset];
      if (this.echo) this.renderFrame[this.offset] = render?.[i] ?? 0;
      this.inputFrame[this.offset++] = input?.[i] ?? 0;
      if (this.offset === FRAME_SIZE) {
        this.processFrame();
        if (this.inputFrame.buffer !== this.memory.buffer) this.refreshBuffers();
        this.offset = 0;
      }
    }
    return true;
  }
}

registerProcessor("tiscord-sonora", SonoraProcessor);
