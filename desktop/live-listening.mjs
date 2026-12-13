import { encodeMonoWav } from './pcm-wav.mjs';

// Bounded, local energy-based utterance detector. Silence is never sent to Whisper.
export class UtteranceBuffer {
  constructor(rate) { this.rate=rate; this.noise=0.004; this.reset(); }
  reset() { this.pre=[]; this.preSize=0; this.parts=[]; this.size=0; this.voiced=0; this.silent=0; this.started=false; }
  push(input) {
    const chunk=Float32Array.from(input);
    let sum=0; for(const x of chunk) sum+=x*x;
    const rms=Math.sqrt(sum/chunk.length);
    const voice=rms>Math.max(0.009,Math.min(0.045,this.noise*3));
    if(!this.started&&!voice) {
      this.noise=this.noise*0.97+rms*0.03;
      this.pre.push(chunk); this.preSize+=chunk.length;
      while(this.preSize>this.rate*0.35&&this.pre.length>1) this.preSize-=this.pre.shift().length;
      return {rms,active:false};
    }
    if(!this.started) { this.started=true; this.parts=this.pre; this.size=this.preSize; this.pre=[]; this.preSize=0; }
    this.parts.push(chunk); this.size+=chunk.length;
    if(voice) { this.voiced+=chunk.length; this.silent=0; } else this.silent+=chunk.length;
    if(this.silent>=this.rate*0.85||this.size>=this.rate*14.5) {
      let samples=null;
      if(this.voiced>=this.rate*0.14) {
        samples=new Float32Array(this.size); let offset=0;
        for(const part of this.parts) { samples.set(part,offset); offset+=part.length; }
      }
      this.reset(); return {rms,active:false,samples};
    }
    return {rms,active:true};
  }
}

async function toWav(samples,rate) {
  if(rate===16000)return encodeMonoWav(samples);
  const context=new OfflineAudioContext(1,Math.ceil(samples.length*16000/rate),16000);
  const buffer=context.createBuffer(1,samples.length,rate);
  buffer.copyToChannel(samples,0);
  const source=context.createBufferSource(); source.buffer=buffer;
  source.connect(context.destination); source.start();
  return encodeMonoWav((await context.startRendering()).getChannelData(0));
}

// Explicit opt-in, session-only hands-free mode. Capture is muted while
// recognizing, thinking or speaking; raw PCM is bounded in RAM.
export class MyaLiveListening {
  constructor(bridge,{onStatus,onLevel,onText,onError,canCapture}) {
    Object.assign(this,{bridge,onStatus,onLevel,onText,onError,canCapture});
    this.state='off'; this.generation=0; this.pending=false;
    this.stream=null; this.context=null; this.timer=null; this.source=null; this.processor=null; this.sink=null;
    this.lastFrame=0; this.resumeAt=0;
  }
  setState(state) { if(this.state!==state){this.state=state;this.onStatus(state);} }
  async start() {
    if(this.state!=='off')return;
    const id=++this.generation;
    this.setState('starting');
    try {
      let status=await this.bridge.listeningStatus();
      if(!status.ready&&status.installed)status=await this.bridge.loadListening();
      if(id!==this.generation)return;
      if(!status.ready)throw Error(status.error||'Install local listening in Settings first.');
      if(!await this.bridge.armMicrophone())throw Error('Microphone permission denied. Check Quiet mode.');
      if(id!==this.generation)return;
      const stream=await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:true,noiseSuppression:true,autoGainControl:true,channelCount:1},video:false});
      if(id!==this.generation){stream.getTracks().forEach(t=>t.stop());return;}
      this.stream=stream;
      await this.bridge.disarmMicrophone();
      if(id!==this.generation)return;
      const context=this.context=new AudioContext();
      this.detector=new UtteranceBuffer(context.sampleRate);
      this.source=context.createMediaStreamSource(stream);
      // Electron/Chromium supports this PCM path without extra packages or
      // MediaRecorder container decoding; a future worklet can replace it.
      this.processor=context.createScriptProcessor(1024,1,1);
      this.sink=context.createGain();this.sink.gain.value=0;
      this.processor.onaudioprocess=event=>{
        if(id!==this.generation)return;
        this.lastFrame=performance.now();
        if(this.pending||!this.canCapture()||this.state==='paused'||performance.now()<this.resumeAt)return;
        const result=this.detector.push(event.inputBuffer.getChannelData(0));
        this.onLevel(result.rms);
        this.setState(result.active?'speech':'listening');
        if(result.samples)void this.submit(result.samples,context.sampleRate,id);
      };
      this.source.connect(this.processor);this.processor.connect(this.sink);this.sink.connect(context.destination);
      for(const track of stream.getAudioTracks())track.addEventListener('ended',()=>{if(id===this.generation)void this.fail(Error('Microphone disconnected'));});
      await context.resume();
      if(id!==this.generation)return;
      this.lastFrame=performance.now();
      this.setState('listening');
      this.timer=setInterval(()=>{
        if(id!==this.generation)return;
        if(!this.pending&&performance.now()-this.lastFrame>5000){void this.fail(Error('No microphone PCM frames. Check Windows microphone input.'));return;}
        this.syncCapture();
      },100);
      this.syncCapture();
    }catch(error){if(id===this.generation)await this.fail(error);}
  }
  syncCapture() {
    if(!this.stream||this.state==='stopping'||this.state==='off')return;
    const pause=this.pending||!this.canCapture();
    for(const track of this.stream.getAudioTracks())track.enabled=!pause;
    if(pause) {
      this.resumeAt=performance.now()+350; this.detector.reset();this.onLevel(0);
      if(!this.pending)this.setState('paused');
    }else if(this.state==='paused'||this.state==='processing')this.setState('listening');
  }
  async submit(samples,rate,id) {
    if(this.pending||id!==this.generation)return;
    this.pending=true;this.setState('processing');this.syncCapture();
    try {
      const wav=await toWav(samples,rate);
      if(id!==this.generation)return;
      const result=await this.bridge.transcribeMicrophone(wav);
      if(id!==this.generation)return;
      if(result?.text)await this.onText(result.text);
      else if(result?.error&&!/could not hear clear speech/i.test(result.error))throw Error(result.error);
    }catch(error){if(id===this.generation)await this.fail(error);}
    finally { if(id===this.generation){this.pending=false;this.syncCapture();} }
  }
  async fail(error) { await this.stop(); this.onError(error); }
  async stop() {
    if(this.state==='off'||this.state==='stopping')return;
    ++this.generation;
    const pending=this.pending;this.pending=false;
    this.setState('stopping');
    clearInterval(this.timer);this.timer=null;
    if(this.processor)this.processor.onaudioprocess=null;
    for(const node of [this.source,this.processor,this.sink])try{node?.disconnect();}catch{}
    this.source=this.processor=this.sink=null;
    this.stream?.getTracks().forEach(track=>track.stop());this.stream=null;
    const context=this.context;this.context=null;this.detector?.reset();this.detector=null;
    this.onLevel(0);
    try{await this.bridge.disarmMicrophone();}catch{}
    if(pending)try{await this.bridge.cancelTranscription();}catch{}
    try{await context?.close();}catch{}
    this.setState('off');
  }
}
