import { AiriVoiceVisemes } from './airi-voice-visemes.mjs';

// Plays Mya's locally generated WAV chunks in the Electron renderer.
// No audio files are saved. Levels from the actual waveform provide an
// approximate speech-driven mouth opening (not phoneme-specific lip sync).
export function speechChunks(input, maxLength = 400, maxChunks = 9) {
  const clean = String(input ?? '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(/[*#_`>|]/g, ' ')
    .replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  const chunks = [];
  let remaining = clean;
  while (remaining.length && chunks.length < maxChunks) {
    if (remaining.length <= maxLength) { chunks.push(remaining); break; }
    const part = remaining.slice(0, maxLength + 1);
    const lastSentence = Math.max(part.lastIndexOf('. '),part.lastIndexOf('! '),part.lastIndexOf('? '));
    const lastSpace = part.lastIndexOf(' ');
    const cut = lastSentence > maxLength * 0.35 ? lastSentence + 1 :
      lastSpace > maxLength * 0.5 ? lastSpace : maxLength;
    const chunk = remaining.slice(0,cut).trim();
    if (chunk) chunks.push(chunk);
    remaining = remaining.slice(cut).trim();
  }
  return chunks;
}
// Qwen's worker emits canonical mono PCM16 WAVs. Combine adjacent chunks
// without decoding, resampling, or changing their samples.
export function pcmChunkInfo(bytes) {
  if(!(bytes instanceof Uint8Array)||bytes.length<44)return null;
  const v=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  const tag=(offset,value)=>v.getUint32(offset,false)===value;
  if(!tag(0,0x52494646)||!tag(8,0x57415645)||!tag(12,0x666d7420)||!tag(36,0x64617461)||
     v.getUint32(16,true)!==16||v.getUint16(20,true)!==1||v.getUint16(22,true)!==1||
     v.getUint16(34,true)!==16||v.getUint16(32,true)!==2||
     v.getUint32(40,true)!==bytes.length-44||(bytes.length-44)%2)return null;
  const rate=v.getUint32(24,true);
  if(!rate||v.getUint32(28,true)!==rate*2)return null;
  return {rate,seconds:(bytes.length-44)/(rate*2)};
}
export function takePcmBatch(chunks,targetSeconds=1.25) {
  if(!chunks.length)return null;
  const first=pcmChunkInfo(chunks[0]);
  if(!first)return chunks.shift();
  let seconds=0,count=0,length=44;
  for(const chunk of chunks){
    const info=pcmChunkInfo(chunk);
    if(!info||info.rate!==first.rate)break;
    seconds+=info.seconds;length+=chunk.length-44;count++;
    if(seconds>=targetSeconds)break;
  }
  if(count===1)return chunks.shift();
  const combined=new Uint8Array(length);
  combined.set(chunks[0].subarray(0,44));
  let offset=44;
  for(const chunk of chunks.splice(0,count)){
    combined.set(chunk.subarray(44),offset);offset+=chunk.length-44;
  }
  const v=new DataView(combined.buffer);
  v.setUint32(4,length-8,true);v.setUint32(40,length-44,true);
  return combined;
}
function bufferedSeconds(chunks) {
  if(!chunks.length)return 0;
  const first=pcmChunkInfo(chunks[0]);
  if(!first)return Infinity;
  let seconds=0;
  for(const chunk of chunks){
    const info=pcmChunkInfo(chunk);
    if(!info||info.rate!==first.rate)return Infinity;
    seconds+=info.seconds;
  }
  return seconds;
}
export class MyaVoicePlayer {
  constructor(bridge, {onStart=()=>{},onEnd=()=>{},onError=()=>{},onLevel=()=>{},onVowels=()=>{}} = {}) {
    this.bridge=bridge; this.onStart=onStart; this.onEnd=onEnd;
    this.onError=onError; this.onLevel=onLevel; this.onVowels=onVowels;
    this.visemes=new AiriVoiceVisemes(bridge);
    this.visemes.setEnabled(false);
    this.generation=0; this.audio=null; this.url=null;
    this.playDone=null; this.started=false;
    this.audioContext=null; this.analyser=null; this.samples=null;
    this.queue=[]; this.streamOpen=false; this.draining=null;
    this.inputPaused=false; this.resumeInput=null;
    this.useStreamingSynthesis=false;
    this.currentStreaming=null; this.prefetchedStreaming=null;
    this.streamBufferSeconds=1.25; this.streamUnderruns=0;
  }
  async speak(text) {
    this.cancel();
    this.beginStream();
    this.append(text);
    return this.endStream();
  }
  get busy() { return this.streamOpen || this.started || this.draining?.generation===this.generation; }
  setLipSyncEnabled(enabled) {
    this.visemes.setEnabled(enabled);
    if (!enabled) this.onVowels(null);
  }
  pauseForInput() {
    this.inputPaused=true;
    this.onLevel(0);
    this.onVowels(null);
    if(this.audio && !this.audio.paused)this.audio.pause();
  }
  resumeAfterInput() {
    if(!this.inputPaused)return;
    this.inputPaused=false;
    const wake=this.resumeInput;this.resumeInput=null;wake?.();
    if(this.audio?.paused && this.playDone)
      this.audio.play().catch(error=>this.onError(error.message||String(error)));
  }
  beginStream() {
    this.cancel();
    this.generation++;
    this.queue=[];
    this.streamOpen=true;
    this.streamUnderruns=0;
    return this.generation;
  }
  append(text) {
    if (!this.streamOpen) return false;
    const chunks=speechChunks(text);
    if (!chunks.length) return false;
    this.queue.push(...chunks);
    if(this.useStreamingSynthesis && this.currentStreaming?.done &&
        !this.prefetchedStreaming && this.draining?.generation===this.generation)
      this.prefetchedStreaming=this._startStreamingText(this.queue.shift(),this.generation);
    if(!this.useStreamingSynthesis && this.draining?.generation===this.generation)
      this._prefetch(this.draining);
    this._drain(this.generation);
    return true;
  }
  endStream() {
    this.streamOpen=false;
    return this._drain(this.generation);
  }
  _prefetch(job) {
    if(job.pending || job.generation!==this.generation || !this.queue.length)return;
    const text=this.queue.shift();
    job.pending=Promise.resolve().then(()=>this.bridge.synthesizeNeuralVoice(text))
      .then(result=>({result,text}),error=>({result:{error:error.message||String(error)},text}));
  }
  async _drain(generation) {
    if(this.useStreamingSynthesis)
      return this._drainStreaming(generation);
    if (this.draining?.generation === generation) return this.draining.promise;
    const job={generation};
    this.draining=job;
    this._prefetch(job);
    job.promise=(async()=>{
    try {
      while (this.queue.length || job.pending) {
        if (generation!==this.generation) return false;
        this._prefetch(job);
        const {result,text}=await job.pending;
        job.pending=null;
        if (generation!==this.generation) return false;
        if (result?.error) throw Error(result.error);
        const data=result?.bytes;
        if (!(data instanceof Uint8Array) && !(data instanceof ArrayBuffer))
          throw Error('Mya voice returned no audio');
        const bytes=data instanceof Uint8Array ? data : new Uint8Array(data);
        if (bytes.length<44) throw Error('Mya voice returned an empty WAV');
        this.spokenText=text;
        this._prefetch(job);
        await this._playBytes(bytes,generation);
      }
      if (generation===this.generation && !this.streamOpen && !this.queue.length) this._finish();
      return true;
    } catch(error) {
      if (generation===this.generation) { this.onError(error.message || String(error)); this._finish(); }
      return false;
    } finally { if (this.draining===job) this.draining=null; }
    })();
    return job.promise;
  }
  _startStreamingText(text,generation) {
    const job={generation,text,chunks:[],done:false,failed:null,wake:null};
    const signal=()=>{if(job.wake){const resolve=job.wake;job.wake=null;resolve();}};
    job.task=Promise.resolve().then(()=>this.bridge.synthesizeNeuralVoiceStream(text,bytes=>{
      if(generation!==this.generation)return;
      job.chunks.push(bytes);
      signal();
    })).then(()=>{
      job.done=true;signal();
      // Qwen can generate the next phrase while the last WAV chunk plays.
      if(generation===this.generation && this.queue.length && !this.prefetchedStreaming)
        this.prefetchedStreaming=this._startStreamingText(this.queue.shift(),generation);
    },error=>{job.failed=error;job.done=true;signal();});
    return job;
  }
  async _playStreamingText(job,generation) {
    this.currentStreaming=job;
    let played=false;
    while(generation===this.generation && (!job.done || job.chunks.length)) {
      // Build a small reserve of audio, then play adjacent PCM samples in
      // one WAV. Keep the known-working HTMLAudio playback path.
      const target=Math.min(2.5,this.streamBufferSeconds+this.streamUnderruns*0.35);
      if(!job.done && bufferedSeconds(job.chunks)<target){
        if(played&&!job.chunks.length){this.streamUnderruns++;played=false;}
        await new Promise(resolve=>{job.wake=resolve;});continue;
      }
      if(!job.chunks.length)break;
      const bytes=takePcmBatch(job.chunks,target);
      if(!(bytes instanceof Uint8Array) || bytes.length<44)
        throw Error('Mya voice returned an empty WAV chunk');
      this.spokenText=job.text;
      await this._playBytes(bytes,generation);
      played=true;
    }
    if(generation===this.generation)await job.task;
    if(this.currentStreaming===job)this.currentStreaming=null;
    if(job.failed && generation===this.generation)throw job.failed;
  }
  async _drainStreaming(generation) {
    if(this.draining?.generation===generation)return this.draining.promise;
    const job={generation};this.draining=job;
    job.promise=(async()=>{
      try{
        while(this.queue.length || this.prefetchedStreaming){
          if(generation!==this.generation)return false;
          const next=this.prefetchedStreaming || this._startStreamingText(this.queue.shift(),generation);
          this.prefetchedStreaming=null;
          await this._playStreamingText(next,generation);
        }
        if(generation===this.generation && !this.streamOpen)this._finish();
        return true;
      }catch(error){
        if(generation===this.generation){this.onError(error.message||String(error));this._finish();}
        return false;
      }finally{if(this.draining===job)this.draining=null;}
    })();
    return job.promise;
  }
  async _playBytes(bytes,generation) {
    if (generation!==this.generation) return;
    const url=URL.createObjectURL(new Blob([bytes],{type:'audio/wav'}));
    const audio=new Audio();
    let source=null, analyser=null, playDone=null;
    this.audio=audio; this.url=url;
    audio.preload='auto'; audio.src=url;
    try {
      if (typeof AudioContext!=='undefined') {
        this.audioContext ||= new AudioContext();
        source=this.audioContext.createMediaElementSource(audio);
        this.analyser=this.audioContext.createAnalyser();
        analyser=this.analyser;
        this.analyser.fftSize=512;
        this.samples=new Uint8Array(this.analyser.fftSize);
        source.connect(this.analyser);
        this.analyser.connect(this.audioContext.destination);
        this.visemes.connect(this.audioContext,source);
        await this.audioContext.resume();
      }
      if (generation !== this.generation) return;
      if(this.inputPaused)await new Promise(resolve=>{this.resumeInput=resolve;});
      if (generation !== this.generation) return;
      await new Promise((resolve,reject)=>{
        this.playDone=playDone=resolve;
        audio.onended=()=>resolve();
        audio.onerror=()=>reject(Error('Mya audio playback failed'));
        audio.onplay=()=>{
          if (!this.started && generation===this.generation) {
            this.started=true; this.onStart();
          }
        };
        audio.play().catch(reject);
      });
    } finally {
      audio.onended=null; audio.onerror=null; audio.onplay=null;
      if (this.audio===audio) this.audio=null;
      audio.pause(); audio.removeAttribute('src'); audio.load();
      URL.revokeObjectURL(url);
      if (this.url===url) this.url=null;
      this.visemes.clear(source);
      source?.disconnect();
      analyser?.disconnect();
      if (this.analyser===analyser) { this.analyser=null; this.samples=null; }
      if (this.playDone===playDone) this.playDone=null;
    }
  }
  update(delta = .016) {
    if (!this.audio || this.audio.paused || !this.analyser || !this.samples) {
      this.onVowels(null);
      return;
    }
    this.analyser.getByteTimeDomainData(this.samples);
    let sum=0;
    for (const sample of this.samples) {
      const x=(sample-128)/128; sum+=x*x;
    }
    const rms=Math.sqrt(sum/this.samples.length);
    this.onLevel(Math.min(1,rms*6));
    this.onVowels(this.visemes.read(delta));
  }
  _finish() {
    this.onLevel(0);
    this.onVowels(null);
    if (this.started) this.onEnd();
    this.started=false;
  }
  cancel() {
    this.generation++;
    this.inputPaused=false;
    const wake=this.resumeInput;this.resumeInput=null;wake?.();
    this.queue=[];
    for(const job of [this.currentStreaming,this.prefetchedStreaming]){
      if(job?.wake){const wake=job.wake;job.wake=null;wake();}
    }
    this.currentStreaming=null;this.prefetchedStreaming=null;
    this.streamOpen=false;
    // Cancel pending synthesis; stale completion will not be played.
    try { this.bridge.stopNeuralVoice?.(); } catch {}
    if (this.audio) { this.audio.pause(); this.audio.onended?.(); }
    if (this.playDone) this.playDone();
    this._finish();
  }
  dispose() {
    this.cancel();
    this.visemes.dispose();
    this.audioContext?.close?.().catch?.(()=>{});
    this.audioContext=null;
  }
}
