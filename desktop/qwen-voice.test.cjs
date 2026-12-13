const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{EventEmitter}=require('node:events');
const {MyaQwenVoice}=require('./qwen-voice.cjs');
test('Qwen voice uses an isolated local worker and resolves WAV without network',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'mya-qwen-test-'));
 try{
  fs.mkdirSync(path.join(root,'runtime','Scripts'),{recursive:true});fs.writeFileSync(path.join(root,'runtime','Scripts','python.exe'),'x');
  fs.mkdirSync(path.join(root,'models','Qwen3-TTS-12Hz-1.7B-VoiceDesign'),{recursive:true});
  fs.writeFileSync(path.join(root,'models','Qwen3-TTS-12Hz-1.7B-VoiceDesign','config.json'),'{}');
  fs.writeFileSync(path.join(root,'models','Qwen3-TTS-12Hz-1.7B-VoiceDesign','model.safetensors'),'weights');
  fs.mkdirSync(path.join(root,'models','Qwen3-TTS-12Hz-1.7B-VoiceDesign','speech_tokenizer'));
  fs.writeFileSync(path.join(root,'models','Qwen3-TTS-12Hz-1.7B-VoiceDesign','speech_tokenizer','model.safetensors'),'weights');
  const output=new EventEmitter(),errors=new EventEmitter(),child=new EventEmitter();child.stdout=output;child.stderr=errors;
  child.stdin={write:line=>{const request=JSON.parse(line);if(request.type==='cancel')return;assert.equal(request.type,'speak');assert.ok(request.instruct.includes('warm'));
    queueMicrotask(()=>{
      if(request.stream){
        output.emit('data',Buffer.from(JSON.stringify({type:'chunk',id:request.id,wav:Buffer.from('RIFF1234').toString('base64')})+'\n'));
        output.emit('data',Buffer.from(JSON.stringify({type:'done',id:request.id})+'\n'));
      }else output.emit('data',Buffer.from(JSON.stringify({type:'audio',id:request.id,wav:Buffer.from('RIFF1234').toString('base64')})+'\n'));
    });}};
  child.kill=()=>{child.killed=true;};
  const voice=new MyaQwenVoice({dataDir:root,spawnImpl:(_cmd,_args,options)=>{
    assert.equal(options.env.HF_HUB_OFFLINE,'1');queueMicrotask(()=>output.emit('data',Buffer.from('{"type":"ready"}\n')));return child;}});
  assert.equal(voice.installed(),true);await voice.load();assert.equal(voice.ready,true);
  const wav=await voice.synthesize('Hello Mya');assert.equal(Buffer.from(wav).toString(),'RIFF1234');
  const chunks=[];await voice.synthesizeStream('Stream Mya',undefined,chunk=>chunks.push(Buffer.from(chunk).toString()));
  assert.deepEqual(chunks,['RIFF1234']);
  const interrupted=voice.synthesize('Interrupt me');voice.cancelSpeech();
  await assert.rejects(interrupted,/canceled/);assert.equal(child.killed,undefined);
  assert.equal(voice.ready,true);
  const again=await voice.synthesize('Still warm');assert.equal(Buffer.from(again).toString(),'RIFF1234');
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
