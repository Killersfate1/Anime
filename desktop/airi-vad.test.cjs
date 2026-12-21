const test=require('node:test');
const assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const {MyaAiriVad}=require('./airi-vad.cjs');
const {mkdtempSync,rmSync}=require('node:fs');
const path=require('node:path'),os=require('node:os');
class FakeWorker extends EventEmitter {
  constructor(){super();this.messages=[];}
  postMessage(message){
    this.messages.push(message);
    if(message.type==='init')queueMicrotask(()=>this.emit('message',{id:message.id,ok:true,ready:true}));
    else if(!this.hold)queueMicrotask(()=>this.emit('message',{id:message.id,ok:true,score:.91}));
  }
  async terminate(){this.terminated=true;}
}
test('local detector never downloads without permission and concurrent initialization shares status',async()=>{
  const dir=mkdtempSync(path.join(os.tmpdir(),'airi-vad-'));
  const host=new MyaAiriVad({dataDir:dir,WorkerType:FakeWorker});
  try{
    assert.equal((await host.init()).ready,false);assert.equal(host.worker,null);
    const [a,b]=await Promise.all([host.init({allowDownload:true}),host.init({allowDownload:true})]);
    assert.equal(a.ready,true);assert.equal(b.ready,true);
    assert.equal(host.worker.messages.length,1);assert.equal(host.worker.messages[0].allowDownload,true);
    assert.equal(await host.score(new Float32Array(512),true),.91);
    assert.equal(host.worker.messages.at(-1).reset,true);
    await assert.rejects(host.score(new Float32Array(511)),/Invalid/);
    await assert.rejects(host.score(new Float32Array(512).fill(NaN)),/Invalid/);
  }finally{host.close();rmSync(dir,{recursive:true,force:true});}
});
test('isolated model loss rejects an outstanding score and allows fresh startup',async()=>{
  const dir=mkdtempSync(path.join(os.tmpdir(),'airi-vad-'));
  const host=new MyaAiriVad({dataDir:dir,WorkerType:FakeWorker});
  try{
    await host.init({allowDownload:true});const worker=host.worker;worker.hold=true;
    const score=host.score(new Float32Array(512));
    worker.emit('error',Error('Native inference crashed'));
    await assert.rejects(score,/Native inference crashed/);
    assert.equal(host.status().ready,false);assert.equal(worker.terminated,true);
    assert.equal((await host.init({allowDownload:true})).ready,true);
    assert.ok(host.worker!==worker);
  }finally{host.close();rmSync(dir,{recursive:true,force:true});}
});
