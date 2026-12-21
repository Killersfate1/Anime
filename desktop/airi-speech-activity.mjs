// Adapted from Project AIRI, MIT, commit a3f112a2990fb16828fb1c333023d026e995e61e.
// packages/core-agent/src/voice/policy/rules.ts and stage-ui/src/libs/voice/voice-activity-plugin.ts.
// See third-party/airi-LICENSE.txt.
export const VAD_RATE = 16000;
export const VAD_WINDOW = 512;
export const DEFAULT_SPEECH_THRESHOLD = 0.6;

// Fixed, ordered 32 ms mono windows. Weighted downsampling handles hardware
// rates (including 44.1/48 kHz) without accumulating per-packet rounding drift.
export class AiriPcmWindows {
  constructor(rate = VAD_RATE) {
    if (!Number.isFinite(rate) || rate < 8000 || rate > 192000) throw Error('Unsupported microphone sample rate');
    this.ratio = rate / VAD_RATE;
    this.remaining = this.ratio;
    this.sum = 0;
    this.window = new Float32Array(VAD_WINDOW);
    this.index = 0;
    this.blocked = false;
    this.playback = '';
  }
  push(samples, metadata = {}) {
    const frames = [];
    for (const sample of samples) {
      let input = 1;
      const value = Number.isFinite(sample) ? Math.max(-1,Math.min(1,sample)) : 0;
      while (input > 1e-9) {
        const amount = Math.min(input,this.remaining);
        this.sum += value * amount;
        this.remaining -= amount;
        input -= amount;
        this.blocked ||= !!metadata.blocked;
        if (metadata.playback) this.playback = metadata.playback;
        if (this.remaining <= 1e-9) {
          this.window[this.index++] = this.sum / this.ratio;
          this.sum = 0;
          this.remaining = this.ratio;
          if (this.index === VAD_WINDOW) {
            frames.push({samples:this.window,blocked:this.blocked,playback:this.playback});
            this.window = new Float32Array(VAD_WINDOW);
            this.index = 0;
            this.blocked = false;
            this.playback = '';
          }
        }
      }
    }
    return frames;
  }
}

// AIRI's explicit speech score, lower continuation threshold (30% of
// admission), voiced-duration accounting, seal/cancel rule and pre-roll.
// Relay adds 64ms onset confirmation and a selectable pause length.
export class AiriSpeechGate {
  constructor({ threshold=DEFAULT_SPEECH_THRESHOLD, silenceMs=720, minSpeechMs=160, startMs=64 }={}) {
    this.threshold=threshold; this.silenceMs=silenceMs;
    this.minSpeechMs=minSpeechMs; this.startMs=startMs;
    this.reset();
  }
  reset() {
    this.candidateMs=0; this.voicedMs=0; this.silentMs=0; this.speaking=false;
  }
  push(score, durationMs=32, {blocked=false}={}) {
    if (blocked && !this.speaking) { this.reset(); return null; }
    const speech=Number.isFinite(score) && score>=this.threshold*(this.speaking ? .3 : 1);
    if (!this.speaking) {
      this.candidateMs=speech?this.candidateMs+durationMs:0;
      if (this.candidateMs<this.startMs) return null;
      this.speaking=true;this.voicedMs=this.candidateMs;this.silentMs=0;
      return 'start';
    }
    this.voicedMs+=speech?durationMs:0;
    this.silentMs=speech?0:this.silentMs+durationMs;
    if(this.silentMs<this.silenceMs)return null;
    const result=this.voicedMs>=this.minSpeechMs?'end':'discard';
    this.reset();return result;
  }
}
export function pcmRms(samples) {
  let energy=0;for(const sample of samples)energy+=sample*sample;
  return samples.length?Math.sqrt(energy/samples.length):0;
}

// Ordered VAD inference with bounded latency. If the isolated model crashes
// or falls behind, preserve every queued window and fall back to RMS for the
// remainder of this listening session. An old score can never be delivered.
export class AiriVadQueue {
  constructor({score,onFrame,onFallback=()=>{},maxPending=12}){
    Object.assign(this,{score,onFrame,onFallback,maxPending});
    this.pending=[];this.running=false;this.closed=false;this.fallback=false;this.first=true;this.epoch=0;
  }
  push(frame) {
    if(this.closed)return;
    if(this.fallback){this.emitFallback(frame);return;}
    this.pending.push(frame);
    if(this.pending.length>this.maxPending){this.useFallback('Speech detector fell behind');return;}
    if(!this.running)void this.drain();
  }
  emitFallback(frame){this.onFrame(frame,pcmRms(frame.samples)>=.018?1:0);}
  useFallback(reason){
    if(this.closed||this.fallback)return;
    this.fallback=true;this.epoch++;
    this.onFallback(reason);
    while(this.pending.length&&!this.closed)this.emitFallback(this.pending.shift());
  }
  async drain(){
    this.running=true;const epoch=this.epoch;
    try{
      while(!this.closed&&!this.fallback&&this.pending.length&&epoch===this.epoch){
        const frame=this.pending[0];
        const score=await this.score(frame.samples,this.first);
        if(this.closed||this.fallback||epoch!==this.epoch)return;
        this.first=false;
        if(!Number.isFinite(score)||score<0||score>1)throw Error('Invalid speech score');
        this.pending.shift();this.onFrame(frame,score);
      }
    }catch(error){this.useFallback(error?.message||String(error));}
    finally{this.running=false;}
  }
  close(){this.closed=true;this.epoch++;this.pending=[];}
}
function words(value){return String(value||'').normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]+/gu)||[];}
// Anti-feedback guard: only reject long verbatim phrases captured during
// Mya's own playback. A user's short acknowledgement or correction remains
// a valid interruption; no fuzzy matching against unrelated conversation.
export function isPlaybackEcho(transcript,playbackText){
  const heard=words(transcript),spoken=words(playbackText);
  if(heard.length<4||heard.join(' ').length<18||spoken.length<heard.length)return false;
  return (' '+spoken.join(' ')+' ').includes(' '+heard.join(' ')+' ');
}
