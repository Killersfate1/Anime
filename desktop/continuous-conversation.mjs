import { encodeMonoWav } from './pcm-wav.mjs';
import { VoiceActivityGate } from './speech-detection.mjs';
import { AiriPcmWindows, AiriSpeechGate, AiriVadQueue, isPlaybackEcho, pcmRms } from './airi-speech-activity.mjs';

export async function createCaptureAudioContext(AudioContextType=globalThis.AudioContext) {
  // The worklet needs a render clock but microphone analysis must not open
  // the user's speakers as a second output device beside Mya's voice.
  let context;
  try { context=new AudioContextType({sampleRate:16000,sinkId:{type:'none'}}); }
  catch {
    // Preserve the silent sink if the device rejects a fixed sample rate.
    try { context=new AudioContextType({sinkId:{type:'none'}}); }
    catch { try { context=new AudioContextType({sampleRate:16000}); }
      catch { context=new AudioContextType(); } }
  }
  // A silent sink is optional: the capture graph also has a zero-gain output.
  if(context.sinkId?.type!=='none' && typeof context.setSinkId==='function') {
    try { await context.setSinkId({type:'none'}); } catch {}
  }
  return context;
}

export class MyaContinuousConversation {
  constructor(bridge, {onStatus=()=>{}, onText=()=>{}, onError=()=>{}, onSpeechStart=()=>{}, onSpeechRejected=()=>{}, onLevel=()=>{}, onCapture=()=>{}, onDetector=()=>{}, isPlaybackActive=()=>false, getPlaybackText=()=>'', getSilenceMs=()=>420, useAiriVad=()=>false}={}) {
    Object.assign(this, {bridge,onStatus,onText,onError,onSpeechStart,onSpeechRejected,onLevel,onCapture,onDetector,isPlaybackActive,getPlaybackText,getSilenceMs,useAiriVad});
    this.state='idle'; this.generation=0; this.gate=new VoiceActivityGate();
    this.queue=[]; this.preRoll=[]; this.turn=null; this.draining=null;
    this.sampleRate=16000; this.captureRate=16000; this.captureCount=0; this.sampleCount=0; this.transcripts=[];
    this.windowizer=null;this.vadQueue=null;this.airiGate=null;this.recentPlayback='';this.recentPlaybackUntil=0;
    this.turnSerial=0; this.lastFrame=0; this.levelAt=0; this.watchdog=null; this.stopping=null;
    this.playbackBlocked=false; this.playbackHoldUntil=0;
  }
  status() {
    if (this.state==='idle' || this.state==='requesting') return;
    this.state=this.turn?'hearing':this.queue.length||this.draining?'transcribing':this.playbackBlocked?'playback':'listening';
    this.onStatus(this.state);
  }
  async start() {
    if (this.state!=='idle' || this.stopping) return;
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
      await this.bridge.disarmMicrophone();
      if (generation!==this.generation) return;
      const context=await createCaptureAudioContext();
      if (generation!==this.generation) { await context.close(); return; }
      this.context=context;
      this.configureDetector(context.sampleRate,generation);
      this.source=context.createMediaStreamSource(stream);
      this.silentGain=context.createGain(); this.silentGain.gain.value=0;
      let mode='AudioWorklet';
      try {
        await context.audioWorklet.addModule(new URL('./microphone-worklet.js',import.meta.url));
        if (generation!==this.generation) return;
        this.node=new AudioWorkletNode(context,'mya-microphone');
        this.node.port.onmessage=event=>this.acceptAudio(event.data,generation);
      } catch(error) {
        if (generation!==this.generation) return;
        // Compatibility path for Electron installations where a worklet cannot load.
        mode='PCM compatibility';
        this.node=context.createScriptProcessor(1024,1,1);
        this.node.onaudioprocess=event=>this.acceptAudio(event.inputBuffer.getChannelData(0).slice(),generation);
      }
      this.source.connect(this.node); this.node.connect(this.silentGain); this.silentGain.connect(context.destination);
      await context.resume();
      if (generation!==this.generation) return;
      this.lastFrame=Date.now(); this.levelAt=0;
      this.state='listening'; this.status();
      this.onCapture({mode,rate:context.sampleRate,detector:this.vadQueue?(this.vadQueue.fallback?'volume fallback':'AIRI Silero'):'volume',device:stream.getAudioTracks()[0]?.label||'Default input'});
      this.watchdog=setInterval(()=>{
        if(generation!==this.generation)return;
        if(Date.now()-this.lastFrame>5000) {
          void this.stop().then(()=>this.onError(Error('Microphone opened but no PCM audio arrived. Check Windows input, device permissions and USB connection.')));
        }
      },1000);
    } catch(error) {
      if (generation===this.generation) { await this.stop(); this.onError(error); }
    }
  }
  configureDetector(rate,generation=this.generation) {
    this.vadQueue?.close();this.vadQueue=null;this.windowizer=null;this.airiGate=null;
    this.captureRate=rate;this.sampleRate=rate;
    if(this.useAiriVad()&&typeof this.bridge.scoreAiriVad==='function'){
      try{
        this.windowizer=new AiriPcmWindows(rate);
        this.sampleRate=16000;
        this.airiGate=new AiriSpeechGate({silenceMs:this.getSilenceMs()});
        this.vadQueue=new AiriVadQueue({
          score:async(samples,reset)=>{
            const result=await this.bridge.scoreAiriVad(samples,reset);
            if(result?.error)throw Error(result.error);
            return result?.score;
          },
          onFrame:(frame,score)=>this.acceptFrame(frame.samples,generation,score,frame),
          onFallback:reason=>this.onDetector({mode:'volume fallback',reason})
        });
        this.onDetector({mode:'AIRI Silero'});
      }catch(error){
        this.sampleRate=rate;this.windowizer=null;this.airiGate=null;
        this.onDetector({mode:'volume fallback',reason:error.message});
      }
    }else this.onDetector({mode:'volume'});
  }
  acceptAudio(samples,generation=this.generation) {
    if (generation!==this.generation || this.state==='idle' || this.state==='requesting') return;
    if(!(samples instanceof Float32Array)||!samples.length)return;
    this.lastFrame=Date.now();
    this.captureCount+=samples.length;
    const captureTime=this.captureCount/this.captureRate*1000;
    const level=pcmRms(samples);
    if(captureTime-this.levelAt>=80) { this.levelAt=captureTime; this.onLevel(level); }
    const metadata={blocked:!!this.isPlaybackActive(),playback:this.getPlaybackText()};
    if(this.vadQueue&&this.windowizer){
      const queue=this.vadQueue;
      for(const frame of this.windowizer.push(samples,metadata))queue.push(frame);
      return;
    }
    this.acceptFrame(samples,generation,null,metadata);
  }
  acceptFrame(samples,generation,score,{blocked:playbackActive=false,playback=''}={}){
    if(generation!==this.generation||this.state==='idle'||this.state==='requesting')return;
    this.sampleCount+=samples.length;
    const now=this.sampleCount/this.sampleRate*1000;
    const level=pcmRms(samples);
    if(playback){this.recentPlayback=playback;this.recentPlaybackUntil=now+400;}
    else if(now>this.recentPlaybackUntil)this.recentPlayback='';
    // Do not mistake speaker leakage for a user interrupt. Keep the
    // capture graph open and the meter live, but discard audio during
    // playback (including streaming gaps) and a short acoustic tail.
    // A user may explicitly opt into voice barge-in in the renderer.
    if(playbackActive)this.playbackHoldUntil=now+350;
    const blocked=now<this.playbackHoldUntil && !this.turn;
    if(blocked) {
      this.gate.reset();this.airiGate?.reset();this.preRoll=[];
      if(!this.playbackBlocked){this.playbackBlocked=true;this.status();}
      return;
    }
    if(this.playbackBlocked){this.playbackBlocked=false;this.status();}
    const gate=this.airiGate||this.gate;
    if(this.airiGate)this.airiGate.silenceMs=this.getSilenceMs();
    else this.gate.endMs=this.getSilenceMs();
    const event=this.airiGate ? gate.push(score,samples.length/this.sampleRate*1000) : gate.push(level,now);
    if (!this.turn) {
      this.preRoll.push(samples);
      while (this.preRoll.length>1 && this.preRoll.reduce((n,x)=>n+x.length,0)>this.sampleRate*(this.airiGate ? .36 : .3)) this.preRoll.shift();
      if (event==='start') {
        this.turnSerial++;
        this.turn={frames:this.preRoll,length:this.preRoll.reduce((n,x)=>n+x.length,0),playbackText:this.recentPlayback};
        this.preRoll=[];
        Promise.resolve(this.onSpeechStart()).catch(this.onError);
        this.status();
      }
    } else { this.turn.frames.push(samples); this.turn.length+=samples.length; }
    if (event==='discard') { this.turn=null; this.status(); if(!this.deliverTranscripts())this.resumeIfQuiet(); }
    else if (this.turn && (event==='end' || this.turn.length>=this.sampleRate*14)) {
      const turn=this.turn; this.turn=null; this.gate.reset();this.airiGate?.reset();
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
          if(result?.error && !/could not hear clear speech/i.test(result.error)) throw Error(result.error);
          if(result?.text?.trim()&&!isPlaybackEcho(result.text,turn.playbackText))this.transcripts.push(result.text.trim());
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
    if(this.stopping)return this.stopping;
    const recognizing=!!this.draining; ++this.generation; this.state='idle';
    if(this.watchdog!==null)clearInterval(this.watchdog); this.watchdog=null;
    this.gate.reset();this.airiGate?.reset();this.vadQueue?.close();
    this.airiGate=null;this.vadQueue=null;this.windowizer=null;
    this.turn=null; this.preRoll=[]; this.queue=[]; this.transcripts=[]; this.sampleCount=0;this.captureCount=0;this.recentPlayback='';this.recentPlaybackUntil=0; this.draining=null;
    this.playbackBlocked=false; this.playbackHoldUntil=0;
    if(this.node) {
      if(this.node.port)this.node.port.onmessage=null;
      else this.node.onaudioprocess=null;
      this.node.disconnect(); this.node=null;
    }
    this.source?.disconnect(); this.source=null;
    this.silentGain?.disconnect(); this.silentGain=null;
    this.stream?.getTracks().forEach(track=>{track.onended=null;track.stop();}); this.stream=null;
    const context=this.context; this.context=null;
    this.onLevel(0); this.onCapture(null); this.onStatus('idle');
    this.stopping=Promise.allSettled([context?.close(),this.bridge.disarmMicrophone(),recognizing?this.bridge.cancelTranscription?.():null]);
    try { await this.stopping; } finally { this.stopping=null; }
  }
  cancel() { return this.stop(); }
}
