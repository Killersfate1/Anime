import test from 'node:test';
import assert from 'node:assert/strict';
import {speechChunks,MyaVoicePlayer} from './neural-voice-playback.mjs';
test('speech chunks remove markdown code and links before local synthesis',()=>{
  const out=speechChunks('Hello Mya! Visit https://example.com and ```const secret=1``` just smile.');
  assert.equal(out.length,1);
  assert.equal(out[0].includes('secret'),false);
  assert.equal(out[0].includes('example.com'),false);
});
test('spoken chunks respect size limits and preserve complete speech',()=>{
  const original='Hello there. '.repeat(140);
  const chunks=speechChunks(original,400,9);
  assert.ok(chunks.length>=3);
  assert.ok(chunks.every(x=>x.length<=400));
  assert.equal(chunks.join(' ').replace(/\s+/g,' ').trim(),original.trim());
});
test('empty and excessive conversations do not generate unbounded voice calls',()=>{
  assert.deepEqual(speechChunks(''),[]);
  const chunks=speechChunks('A '.repeat(5000),400,9);
  assert.ok(chunks.length<=9);
});
test('a new voice stream drains while cancelled synthesis is still completing',async()=>{
  let finishOld; const heard=[],calls=[];
  const player=new MyaVoicePlayer({stopNeuralVoice(){},synthesizeNeuralVoice:text=>{
    calls.push(text);return text==='old'?new Promise(r=>finishOld=r):Promise.resolve({bytes:new Uint8Array(48)});
  }});
  player._playBytes=async(_,generation)=>{heard.push(generation);};
  player.beginStream();player.append('old');
  const generation=player.beginStream();player.append('new');await player.endStream();
  finishOld({bytes:new Uint8Array(48)});await new Promise(r=>setImmediate(r));
  assert.deepEqual(calls,['old','new']);assert.deepEqual(heard,[generation]);
});

test('Qwen plays the first streamed WAV before synthesis finishes',async()=>{
  let emitChunk,finish;
  const heard=[];
  const player=new MyaVoicePlayer({stopNeuralVoice(){},synthesizeNeuralVoiceStream:(_text,onChunk)=>
    new Promise(resolve=>{emitChunk=onChunk;finish=resolve;})});
  player.useStreamingSynthesis=true;
  player._playBytes=async bytes=>{heard.push(bytes.length);};
  player.beginStream();player.append('Hello Mya.');
  await new Promise(resolve=>setImmediate(resolve));
  emitChunk(new Uint8Array(48));
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(heard,[48]);
  emitChunk(new Uint8Array(52));finish();
  await player.endStream();
  assert.deepEqual(heard,[48,52]);
});

test('Qwen prepares the next phrase while the current audio is playing',async()=>{
  const requests=[],heard=[];
  let finishFirstPlayback;
  const player=new MyaVoicePlayer({stopNeuralVoice(){},synthesizeNeuralVoiceStream:(text,onChunk)=>{
    requests.push(text);
    onChunk(new Uint8Array(48));
    return Promise.resolve();
  }});
  player.useStreamingSynthesis=true;
  player._playBytes=async()=>{
    heard.push(player.spokenText);
    if(heard.length===1)await new Promise(resolve=>{finishFirstPlayback=resolve;});
  };
  player.beginStream();
  player.append('First phrase.');
  player.append('Second phrase.');
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(requests,['First phrase.','Second phrase.']);
  assert.deepEqual(heard,['First phrase.']);
  finishFirstPlayback();
  await player.endStream();
  assert.deepEqual(heard,['First phrase.','Second phrase.']);
});

test('interrupting Qwen discards a prepared phrase from the old reply',async()=>{
  const heard=[];
  let releaseFirst, rejectPrepared;
  const player=new MyaVoicePlayer({
    stopNeuralVoice(){rejectPrepared?.(Error('canceled'));},
    synthesizeNeuralVoiceStream:(text,onChunk)=>{
      if(text==='Prepared phrase.')return new Promise((_,reject)=>{rejectPrepared=reject;});
      onChunk(new Uint8Array(48));
      return Promise.resolve();
    }
  });
  player.useStreamingSynthesis=true;
  player._playBytes=async()=>{
    heard.push(player.spokenText);
    if(player.spokenText==='First phrase.')await new Promise(resolve=>{releaseFirst=resolve;});
  };
  player.beginStream();player.append('First phrase.');player.append('Prepared phrase.');
  await new Promise(resolve=>setImmediate(resolve));
  player.beginStream();player.append('New reply.');
  releaseFirst();
  await player.endStream();
  assert.deepEqual(heard,['First phrase.','New reply.']);
});

test('microphone detection pauses and resumes speech without canceling synthesis',async()=>{
  let stopped=0,paused=0,played=0;
  const player=new MyaVoicePlayer({stopNeuralVoice:()=>stopped++});
  player.audio={paused:false,pause(){this.paused=true;paused++;},play(){this.paused=false;played++;return Promise.resolve();}};
  player.playDone=()=>{};
  player.pauseForInput();
  assert.equal(player.inputPaused,true);assert.equal(paused,1);assert.equal(stopped,0);
  player.resumeAfterInput();
  assert.equal(player.inputPaused,false);assert.equal(played,1);assert.equal(stopped,0);
});

test('Qwen PCM chunks reuse one output graph and pause without suspending the device',async()=>{
  const previous=globalThis.AudioContext,contexts=[],nodes=[];
  class FakeAudioContext {
    constructor(){contexts.push(this);this.currentTime=0;this.destination={};this.resumes=0;}
    createAnalyser(){return {connect(){},disconnect(){},fftSize:512};}
    async decodeAudioData(){return {duration:1};}
    async resume(){this.resumes++;}
    createBufferSource(){const node={connect(){},disconnect(){},stop(){},start(_when,offset){this.offset=offset;}};nodes.push(node);return node;}
    async close(){this.closed=true;}
  }
  globalThis.AudioContext=FakeAudioContext;
  try {
    const player=new MyaVoicePlayer({stopNeuralVoice(){}});
    player.useStreamingSynthesis=true;
    const first=player._playBytes(new Uint8Array(48),player.generation);
    await new Promise(r=>setImmediate(r));assert.equal(nodes.length,1);
    contexts[0].currentTime=0.25;player.pauseForInput();assert.equal(player.audio.paused,true);
    player.resumeAfterInput();await new Promise(r=>setImmediate(r));assert.equal(nodes[1].offset,0.25);
    nodes[1].onended();await first;
    const second=player._playBytes(new Uint8Array(48),player.generation);
    await new Promise(r=>setImmediate(r));assert.equal(contexts.length,1);
    nodes[2].onended();await second;player.dispose();assert.equal(contexts[0].closed,true);
  }finally{if(previous===undefined)delete globalThis.AudioContext;else globalThis.AudioContext=previous;}
});
test('cancel releases Qwen PCM playback without allowing stale audio',async()=>{
  const previous=globalThis.AudioContext;let node;
  class FakeAudioContext {
    constructor(){this.currentTime=0;this.destination={};}
    createAnalyser(){return {connect(){},disconnect(){},fftSize:512};}
    async decodeAudioData(){return {duration:1};}
    async resume(){}
    createBufferSource(){return node={connect(){},disconnect(){},stop(){this.stopped=true;},start(){}};}
    async close(){}
  }
  globalThis.AudioContext=FakeAudioContext;
  try {
    const player=new MyaVoicePlayer({stopNeuralVoice(){}});player.useStreamingSynthesis=true;
    const playback=player._playBytes(new Uint8Array(48),player.generation);
    await new Promise(r=>setImmediate(r));player.cancel();await playback;
    assert.equal(node.stopped,true);assert.equal(player.audio,null);player.dispose();
  }finally{if(previous===undefined)delete globalThis.AudioContext;else globalThis.AudioContext=previous;}
});
