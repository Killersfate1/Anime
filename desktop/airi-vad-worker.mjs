// Silero VAD recurrent scoring adapted from AIRI's isolated model worker.
// Model: onnx-community/silero-vad, MIT, pinned by published SHA-256.
// The official Silero ONNX wrapper retains 64 input samples plus recurrent
// state across contiguous 512-sample (32ms) windows. No mic data is uploaded.
import {parentPort,workerData} from 'node:worker_threads';
import {mkdir,readFile,writeFile,stat} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import path from 'node:path';
const MODEL_URL='https://huggingface.co/onnx-community/silero-vad/resolve/main/onnx/model.onnx';
const MODEL_BYTES=2243022;
const MODEL_SHA256='a4a068cd6cf1ea8355b84327595838ca748ec29a25bc91fc82e6c299ccdc5808';
const filename=path.join(workerData.dataDir,'silero-vad.onnx');
let session=null,ort=null,state=new Float32Array(256),context=new Float32Array(64);
let processing=Promise.resolve();
function verified(bytes){
  return bytes.byteLength===MODEL_BYTES&&createHash('sha256').update(bytes).digest('hex')===MODEL_SHA256;
}
async function initialize(allowDownload){
  if(session)return;
  let bytes;
  try{if((await stat(filename)).size===MODEL_BYTES)bytes=await readFile(filename);}catch{}
  if(!bytes||!verified(bytes)){
    if(!allowDownload)throw Error('Install AIRI speech detection first');
    const response=await fetch(MODEL_URL,{signal:AbortSignal.timeout(90000),redirect:'follow'});
    if(!response.ok||!response.body)throw Error('Silero download failed ('+response.status+')');
    const reader=response.body.getReader(),parts=[];let length=0;
    try{
      for(;;){
        const {done,value}=await reader.read();if(done)break;
        length+=value.byteLength;
        if(length>MODEL_BYTES)throw Error('Unexpected Silero model size');
        parts.push(Buffer.from(value));
      }
    }finally{await reader.cancel().catch(()=>{});}
    bytes=Buffer.concat(parts,length);
    if(!verified(bytes))throw Error('Silero model checksum mismatch; no file was installed');
    await mkdir(workerData.dataDir,{recursive:true,mode:0o700});
    await writeFile(filename,bytes,{mode:0o600});
  }
  ort=await import('onnxruntime-node');
  session=await ort.InferenceSession.create(new Uint8Array(bytes),{
    executionProviders:['cpu'],intraOpNumThreads:1,interOpNumThreads:1
  });
  if(!['input','state','sr'].every(name=>session.inputNames.includes(name))||
     !['output','stateN'].every(name=>session.outputNames.includes(name))){
    await session.release();session=null;throw Error('Unexpected Silero model inputs or outputs');
  }
  // Confirm a real inference before reporting ready.
  try{await score(new Float32Array(512),true);}
  catch(error){await session.release();session=null;throw error;}
  state.fill(0);context.fill(0);
}
async function score(samples,reset){
  if(!session)throw Error('Speech detector is unavailable');
  if(!(samples instanceof Float32Array)||samples.length!==512)throw Error('Expected 512 mono samples at 16 kHz');
  if(reset){state.fill(0);context.fill(0);}
  const data=new Float32Array(576);data.set(context);data.set(samples,64);
  const result=await session.run({
    input:new ort.Tensor('float32',data,[1,576]),
    sr:new ort.Tensor('int64',new BigInt64Array([16000n]),[]),
    state:new ort.Tensor('float32',state,[2,1,128])
  });
  const probability=Number(result.output?.data?.[0]),next=result.stateN?.data;
  if(!Number.isFinite(probability)||probability<0||probability>1||next?.length!==256)
    throw Error('Invalid Silero inference result');
  state=new Float32Array(next);
  context.set(samples.subarray(448));
  return probability;
}
parentPort.on('message',({id,type,allowDownload,samples,reset}={})=>{
  if(!Number.isSafeInteger(id))return;
  const job=processing.then(async()=>{
    if(type==='init'){await initialize(allowDownload===true);return {ready:true};}
    if(type==='score')return {score:await score(samples,reset===true)};
    throw Error('Unknown speech detector command');
  });
  processing=job.catch(()=>{});
  job.then(result=>parentPort.postMessage({id,ok:true,...result}),
    error=>parentPort.postMessage({id,ok:false,error:String(error?.message||error).slice(0,350)}));
});
