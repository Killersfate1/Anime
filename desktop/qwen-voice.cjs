'use strict';
const fs=require('node:fs'),path=require('node:path'),{spawn}=require('node:child_process');
const DEFAULT_DESCRIPTION='A warm, youthful adult woman with a clear gentle voice, soft brightness, natural American English, playful warmth, and expressive but restrained emotion. Speak like a close, attentive companion, never breathy or exaggerated.';
class MyaQwenVoice {
  constructor({dataDir,pythonPath,spawnImpl=spawn}={}) {
    this.dataDir=dataDir;
    const fastPython=path.join(dataDir,'runtime-fast','Scripts','python.exe');
    this.pythonPath=pythonPath||(fs.existsSync(fastPython)?fastPython:path.join(dataDir,'runtime','Scripts','python.exe'));
    this.modelDir=path.join(dataDir,'models','Qwen3-TTS-12Hz-1.7B-VoiceDesign');
    this.spawnImpl=spawnImpl;this.child=null;this.ready=false;this.loading=null;this.pending=new Map();this.nextId=0;this.error='';this.engine='';this.device='';
  }
  installed(){return fs.existsSync(this.pythonPath)
    && fs.existsSync(path.join(this.modelDir,'config.json'))
    && fs.existsSync(path.join(this.modelDir,'model.safetensors'))
    && fs.existsSync(path.join(this.modelDir,'speech_tokenizer','model.safetensors'));}
  status(){return {installed:this.installed(),ready:this.ready,loading:!!this.loading,error:this.error,engine:this.engine,device:this.device,model:'Qwen/Qwen3-TTS-12Hz-1.7B-VoiceDesign'};}
  async load(){
    if(this.ready)return this.status();if(this.loading)return this.loading;
    if(!this.installed())throw Error('Install the Qwen voice runtime and VoiceDesign model first');
    this.loading=new Promise((resolve,reject)=>{
      const workerPath=path.join(__dirname,'qwen-voice-worker.py')
        .replace(/app\.asar(?=[\\/])/, 'app.asar.unpacked');
      const child=this.spawnImpl(this.pythonPath,['-u',workerPath,this.modelDir],{
        windowsHide:true,stdio:['pipe','pipe','pipe'],env:{...process.env,HF_HUB_OFFLINE:'1',TRANSFORMERS_OFFLINE:'1'}});
      this.child=child;let buffer='',stderr='';const timer=setTimeout(()=>fail(Error('Qwen voice load timed out')),180000);
      const fail=error=>{clearTimeout(timer);this.error=error.message;this.ready=false;this.child=null;
        for(const job of this.pending.values()){clearTimeout(job.timer);job.reject(error);}this.pending.clear();reject(error);if(!child.killed)child.kill();};
      child.stderr.on('data',data=>{stderr=(stderr+data.toString()).slice(-1000);});
      child.stdout.on('data',data=>{buffer+=data.toString();let end;while((end=buffer.indexOf('\n'))>=0){
        const line=buffer.slice(0,end);buffer=buffer.slice(end+1);let event;try{event=JSON.parse(line);}catch{continue;}
        if(event.type==='ready'){clearTimeout(timer);this.ready=true;this.error='';this.engine=event.engine||'standard';this.device=event.device||'';resolve(this.status());continue;}
        if(event.type==='fatal'){fail(Error(event.error));return;}
        const job=this.pending.get(event.id);if(!job)continue;
        if(event.type==='chunk'){
          try{job.onChunk?.(Uint8Array.from(Buffer.from(event.wav,'base64')));}
          catch(error){clearTimeout(job.timer);this.pending.delete(event.id);job.reject(error);}
          continue;
        }
        this.pending.delete(event.id);clearTimeout(job.timer);
        if(event.type==='audio')job.resolve(Uint8Array.from(Buffer.from(event.wav,'base64')));
        else if(event.type==='done')job.resolve({ok:true});
        else job.reject(Error(event.error||'Qwen voice failed'));
      }});
      child.on('error',fail);child.on('exit',code=>{if(this.child===child)fail(Error('Qwen voice stopped ('+code+'): '+stderr));});
    }).finally(()=>{this.loading=null;});
    return this.loading;
  }
  async synthesize(text,instruct=DEFAULT_DESCRIPTION){
    if(!this.ready)await this.load();
    const id=++this.nextId;
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{this.pending.delete(id);reject(Error('Qwen voice generation timed out'));},120000);
      this.pending.set(id,{resolve,reject,timer});
      this.child.stdin.write(JSON.stringify({type:'speak',id,text:String(text).slice(0,500),instruct:String(instruct).slice(0,500),stream:false})+'\n');
    });
  }
  async synthesizeStream(text,instruct=DEFAULT_DESCRIPTION,onChunk=()=>{}){
    if(!this.ready)await this.load();
    const id=++this.nextId;
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{this.pending.delete(id);reject(Error('Qwen voice generation timed out'));},120000);
      this.pending.set(id,{resolve,reject,timer,onChunk});
      this.child.stdin.write(JSON.stringify({type:'speak',id,text:String(text).slice(0,500),instruct:String(instruct).slice(0,500),stream:true})+'\n');
    });
  }
  cancelSpeech(){
    for(const [id,job] of this.pending){
      clearTimeout(job.timer);job.reject(Error('Qwen voice canceled'));
      this.pending.delete(id);
      if(this.child&&!this.child.killed)
        this.child.stdin.write(JSON.stringify({type:'cancel',id})+'\n');
    }
  }
  stop(){const child=this.child;this.child=null;this.ready=false;if(child&&!child.killed)child.kill();for(const job of this.pending.values()){clearTimeout(job.timer);job.reject(Error('Qwen voice canceled'));}this.pending.clear();}
}
module.exports={MyaQwenVoice,DEFAULT_DESCRIPTION};
