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
export class MyaVoicePlayer {
  constructor(bridge, {onStart=()=>{},onEnd=()=>{},onError=()=>{},onLevel=()=>{}} = {}) {
    this.bridge=bridge; this.onStart=onStart; this.onEnd=onEnd;
    this.onError=onError; this.onLevel=onLevel;
    this.generation=0; this.audio=null; this.url=null;
    this.playDone=null; this.started=false;
    this.audioContext=null; this.analyser=null; this.samples=null;
    this.queue=[]; this.streamOpen=false; this.draining=null;
    this.inputPaused=false; this.resumeInput=null;
    this.useStreamingSynthesis=false;
    this.currentStreaming=null; this.prefetchedStreaming=null;
  }
  async speak(text) {
    this.cancel();
    this.beginStream();
    this.append(text);
    return this.endStream();
  }
  get busy() { return this.streamOpen || this.started || this.draining?.generation===this.generation; }
  pauseForInput() {
    this.inputPaused=true;
    this.onLevel(0);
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
    while(generation===this.generation && (!job.done || job.chunks.length)) {
      if(!job.chunks.length){await new Promise(resolve=>{job.wake=resolve;});continue;}
      const bytes=job.chunks.shift();
      if(!(bytes instanceof Uint8Array) || bytes.length<44)
        throw Error('Mya voice returned an empty WAV chunk');
      this.spokenText=job.text;
      await this._playBytes(bytes,generation);
    }
    await job.task;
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
      source?.disconnect();
      analyser?.disconnect();
      if (this.analyser===analyser) { this.analyser=null; this.samples=null; }
      if (this.playDone===playDone) this.playDone=null;
    }
  }
  update() {
    if (!this.audio || this.audio.paused || !this.analyser || !this.samples) return;
    this.analyser.getByteTimeDomainData(this.samples);
    let sum=0;
    for (const sample of this.samples) {
      const x=(sample-128)/128; sum+=x*x;
    }
    const rms=Math.sqrt(sum/this.samples.length);
    this.onLevel(Math.min(1,rms*6));
  }
  _finish() {
    this.onLevel(0);
    if (this.started) this.onEnd();
    this.started=false;
  }
  cancel() {
    this.generation++;
    this.inputPaused=false;
    const wake=this.resumeInput;this.resumeInput=null;wake?.();
    this.queue=[];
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
    this.audioContext?.close?.().catch?.(()=>{});
    this.audioContext=null;
  }
}
