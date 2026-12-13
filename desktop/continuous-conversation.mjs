import { encodeMonoWav } from './pcm-wav.mjs';
import { VoiceActivityGate } from './speech-detection.mjs';

export async function createCaptureAudioContext(AudioContextType=globalThis.AudioContext) {
  // The worklet needs a render clock but microphone analysis must not open
  // the user's speakers as a second output device beside Mya's voice.
  let context;
  try { context=new AudioContextType({sampleRate:16000,sinkId:{type:'none'}}); }
  catch { context=new AudioContextType({sampleRate:16000}); }
  try {
    if(context.sinkId?.type!=='none' && typeof context.setSinkId==='function')
      await context.setSinkId({type:'none'});
    return context;
  } catch(error) {
    try { await context.close?.(); } catch {}
    throw error;
  }
}

export class MyaContinuousConversation {
  constructor(bridge, {onStatus=()=>{}, onText=()=>{}, onError=()=>{}, onSpeechStart=()=>{}, onSpeechRejected=()=>{}}={}) {
    Object.assign(this, {bridge,onStatus,onText,onError,onSpeechStart,onSpeechRejected});
    this.state='idle'; this.generation=0; this.gate=new VoiceActivityGate();
    this.queue=[]; this.preRoll=[]; this.turn=null; this.draining=null;
    this.sampleRate=16000; this.sampleCount=0; this.transcripts=[];
    this.turnSerial=0;
  }
  status() {
    if (this.state==='idle' || this.state==='requesting') return;
    this.state=this.turn?'hearing':this.queue.length||this.draining?'transcribing':'listening';
    this.onStatus(this.state);
  }
  async start() {
    if (this.state!=='idle') return;
    const generation=++this.generation;
    this.state='requesting'; this.onStatus(this.state);
    try {
      if (!await this.bridge.armMicrophone()) throw Error('Microphone access could not be enabled');
      if (generation!==this.generation) return;
      const stream=await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:true,noiseSuppression:true,autoGainControl:true,channelCount:1},video:false});
      if (generation!==this.generation) { stream.getTracks().forEach(t=>t.stop()); return; }
      this.stream=stream;
      for (const track of stream.getTracks()) track.onended=()=>{
        if (generation===this.generation) { this.stop(); this.onError(Error('Microphone disconnected')); }
      };
      const context=await createCaptureAudioContext(); this.context=context;
      await context.audioWorklet.addModule(new URL('./microphone-worklet.js',import.meta.url));
      if (generation!==this.generation) return;
      this.sampleRate=context.sampleRate;
      this.source=context.createMediaStreamSource(stream);
      this.node=new AudioWorkletNode(context,'mya-microphone');
      this.node.port.onmessage=event=>this.acceptAudio(event.data,generation);
      // The destination is silent because this context uses sinkId:none.
      this.source.connect(this.node); this.node.connect(context.destination);
      await context.resume();
      if (generation!==this.generation) return;
      this.state='listening'; this.status();
    } catch(error) {
      if (generation===this.generation) { await this.stop(); this.onError(error); }
    }
  }
  acceptAudio(samples,generation=this.generation) {
    if (generation!==this.generation || this.state==='idle' || this.state==='requesting') return;
    this.sampleCount+=samples.length;
    const now=this.sampleCount/this.sampleRate*1000;
    let energy=0; for (const x of samples) energy+=x*x;
    const event=this.gate.push(Math.sqrt(energy/samples.length),now);
    if (!this.turn) {
      this.preRoll.push(samples);
      while (this.preRoll.length>1 && this.preRoll.reduce((n,x)=>n+x.length,0)>this.sampleRate*0.3) this.preRoll.shift();
      if (event==='start') {
        this.turnSerial++;
        this.turn={frames:this.preRoll, length:this.preRoll.reduce((n,x)=>n+x.length,0)};
        this.preRoll=[];
        Promise.resolve(this.onSpeechStart()).catch(this.onError);
        this.status();
      }
    } else { this.turn.frames.push(samples); this.turn.length+=samples.length; }
    if (event==='discard') { this.turn=null; this.status(); if(!this.deliverTranscripts())this.resumeIfQuiet(); }
    else if (this.turn && (event==='end' || this.turn.length>=this.sampleRate*14)) {
      const turn=this.turn; this.turn=null; this.gate.reset();
      if (this.queue.length>=3) {
        this.stop(); this.onError(Error('Local transcription cannot keep up. Listening stopped; please try shorter turns.')); return;
      }
      this.queue.push(turn); this.drain(generation); this.status();
    }
  }
  drain(generation) {
    if (this.draining?.generation===generation) return this.draining.promise;
    const job={generation}; this.draining=job;
    job.promise=(async()=>{
      try {
        while (this.queue.length && generation===this.generation) {
          const turn=this.queue.shift();
          const pcm=new Float32Array(turn.length); let offset=0;
          for (const frame of turn.frames) { pcm.set(frame,offset); offset+=frame.length; }
          const mono=new Float32Array(Math.min(256000,Math.round(pcm.length*16000/this.sampleRate)));
          for(let i=0;i<mono.length;i++) {
            const position=i*this.sampleRate/16000, left=Math.floor(position), fraction=position-left;
            mono[i]=pcm[left]*(1-fraction)+(pcm[Math.min(left+1,pcm.length-1)]||0)*fraction;
          }
          const result=await this.bridge.transcribeMicrophone(encodeMonoWav(mono));
          if (generation!==this.generation) return;
          if(result?.error) throw Error(result.error);
          if(result?.text?.trim()) this.transcripts.push(result.text.trim());
        }
      } catch(error) { if(generation===this.generation) this.onError(error); }
      finally {
        if(this.draining===job) this.draining=null;
        if(generation===this.generation) {
          this.status();
          if(!this.deliverTranscripts())this.resumeIfQuiet();
        }
      }
    })();
    return job.promise;
  }
  deliverTranscripts() {
    if(!this.turn && !this.draining && !this.queue.length && this.transcripts.length) {
      const text=this.transcripts.join(' '); this.transcripts=[];
      const generation=this.generation,serial=this.turnSerial;
      const stillCurrent=()=>generation===this.generation && serial===this.turnSerial && this.state!=='idle';
      // Chat playback must never hold the recognition queue open.
      Promise.resolve().then(()=>{if(stillCurrent())return this.onText(text,stillCurrent);}).catch(this.onError);
      return true;
    }
    return false;
  }
  resumeIfQuiet() {
    const generation=this.generation,serial=this.turnSerial;
    if (!this.turn && !this.draining && !this.queue.length && !this.transcripts.length && this.state!=='idle')
      Promise.resolve().then(()=>{
        if(generation===this.generation && serial===this.turnSerial && !this.turn && this.state!=='idle')
          return this.onSpeechRejected();
      }).catch(this.onError);
  }
  async stop() {
    const active=this.state!=='idle'; ++this.generation; this.state='idle';
    this.gate.reset(); this.turn=null; this.preRoll=[]; this.queue=[]; this.transcripts=[]; this.sampleCount=0; this.draining=null;
    if(this.node) { this.node.port.onmessage=null; this.node.disconnect(); this.node=null; }
    this.source?.disconnect(); this.source=null;
    this.stream?.getTracks().forEach(track=>{track.onended=null;track.stop();}); this.stream=null;
    const context=this.context; this.context=null;
    this.onStatus('idle');
    await Promise.allSettled([context?.close(),this.bridge.disarmMicrophone(),active?this.bridge.cancelTranscription?.():null]);
  }
  cancel() { return this.stop(); }
}
