// Runs on the audio thread, including while the renderer is unfocused.
// Only PCM is sent to the owning renderer. The output stays silent.
class MyaMicrophoneProcessor extends AudioWorkletProcessor {
  constructor() { super(); this.frames = []; this.length = 0; }
  process(inputs) {
    const channel = inputs[0]?.[0];
    if (channel) {
      this.frames.push(channel.slice()); this.length += channel.length;
      if (this.length >= sampleRate * 0.02) {
        const pcm = new Float32Array(this.length);
        let offset = 0;
        for (const frame of this.frames) { pcm.set(frame, offset); offset += frame.length; }
        this.port.postMessage(pcm, [pcm.buffer]); this.frames = []; this.length = 0;
      }
    }
    return true;
  }
}
registerProcessor('mya-microphone', MyaMicrophoneProcessor);
