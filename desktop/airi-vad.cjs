'use strict';
const fs=require('node:fs'),path=require('node:path');
const {ModelProcessWorker}=require('./model-process-worker.cjs');
const MODEL='onnx-community/silero-vad';
class MyaAiriVad {
  constructor({dataDir,WorkerType=ModelProcessWorker}={}){
    if(!dataDir)throw Error('AIRI speech detector requires local storage');
    Object.assign(this,{dataDir,WorkerType});
    this.worker=null;this.ready=false;this.loading=null;this.pending=new Map();this.nextId=0;this.error='';
  }
  status(){
    let installed=false;try{installed=fs.statSync(path.join(this.dataDir,'silero-vad.onnx')).size===2243022;}catch{}
    return {ready:this.ready,installed,loading:!!this.loading,error:this.error,model:MODEL};
  }
  startWorker(){
    if(this.worker)return;
    const worker=new this.WorkerType(path.join(__dirname,'airi-vad-worker.mjs'),{workerData:{dataDir:this.dataDir}});
    this.worker=worker;
    worker.on('message',result=>{
      if(this.worker!==worker)return;
      const job=this.pending.get(result.id);if(!job)return;
      this.pending.delete(result.id);clearTimeout(job.timer);
      if(result.ok)job.resolve(result);else job.reject(Error(result.error||'Speech detector failed'));
    });
    const fail=error=>{
      if(this.worker!==worker)return;
      this.close(String(error?.message||error));
    };
    worker.on('error',fail);
    worker.on('exit',code=>fail(Error('Speech detector stopped ('+code+')')));
  }
  request(type,params={},timeout=1500){
    this.startWorker();
    const id=++this.nextId;
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{this.close('Local speech detector timed out');},timeout);
      this.pending.set(id,{timer,resolve,reject});
      try{this.worker.postMessage({id,type,...params});}
      catch(error){this.close(error.message);}
    });
  }
  async init({allowDownload=false}={}){
    if(this.ready)return this.status();
    if(!allowDownload&&!this.status().installed)return this.status();
    if(this.loading){await this.loading;return this.status();}
    const loading=this.request('init',{allowDownload},110000).then(()=>{
      this.ready=true;this.error='';
    }).catch(error=>{this.ready=false;this.error=error.message;})
      .finally(()=>{if(this.loading===loading)this.loading=null;});
    this.loading=loading;await loading;return this.status();
  }
  async score(samples,reset=false){
    if(!this.ready)throw Error('Speech detector is not ready');
    if(!(samples instanceof Float32Array)||samples.length!==512||!samples.every(v=>Number.isFinite(v)&&Math.abs(v)<=1))
      throw Error('Invalid local speech detector window');
    // Only one stateful inference at a time. The renderer serializes windows.
    if(this.pending.size>=2)throw Error('Speech detector busy');
    const result=await this.request('score',{samples,reset:reset===true});
    if(!Number.isFinite(result.score)||result.score<0||result.score>1)throw Error('Invalid speech probability');
    return result.score;
  }
  close(reason='Speech detection stopped'){
    const worker=this.worker;this.worker=null;this.ready=false;this.error=reason;
    for(const job of this.pending.values()){clearTimeout(job.timer);job.reject(Error(reason));}
    this.pending.clear();
    if(worker)void worker.terminate().catch(()=>{});
  }
}
module.exports={MyaAiriVad,MODEL};
