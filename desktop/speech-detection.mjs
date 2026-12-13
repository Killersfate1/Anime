// Small, deterministic voice-activity gate. Audio never leaves the renderer;
// this only decides when a locally-held MediaStream is worth transcribing.
export class VoiceActivityGate {
  constructor({ threshold = 0.018, startMs = 90, endMs = 420, minSpeechMs = 180 } = {}) {
    this.threshold = threshold;
    this.startMs = startMs;
    this.endMs = endMs;
    this.minSpeechMs = minSpeechMs;
    this.reset();
  }

  reset() {
    this.aboveSince = null;
    this.speechSince = null;
    this.lastVoiceAt = null;
    this.speaking = false;
  }

  push(level, now) {
    const voiced = Number.isFinite(level) && level >= this.threshold;
    if (voiced) {
      this.lastVoiceAt = now;
      if (this.aboveSince === null) this.aboveSince = now;
      if (!this.speaking && now - this.aboveSince >= this.startMs) {
        this.speaking = true;
        this.speechSince = this.aboveSince;
        return 'start';
      }
      return null;
    }
    this.aboveSince = null;
    if (!this.speaking || this.lastVoiceAt === null || now - this.lastVoiceAt < this.endMs) return null;
    const duration = this.lastVoiceAt - this.speechSince;
    this.reset();
    return duration >= this.minSpeechMs ? 'end' : 'discard';
  }
}

export function rmsFromSamples(samples) {
  if (!samples?.length) return 0;
  let total = 0;
  for (const sample of samples) {
    const centered = (sample - 128) / 128;
    total += centered * centered;
  }
  return Math.sqrt(total / samples.length);
}
