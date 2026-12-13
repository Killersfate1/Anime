import test from 'node:test';
import assert from 'node:assert/strict';
import {speechChunks,MyaVoicePlayer,pcmChunkInfo,takePcmBatch} from './neural-voice-playback.mjs';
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

function pcmWav(seconds,value=0) {
  const rate=24000,n=Math.round(rate*seconds),bytes=new Uint8Array(44+n*2),v=new DataView(bytes.buffer);
  v.setUint32(0,0x52494646);v.setUint32(4,bytes.length-8,true);v.setUint32(8,0x57415645);
  v.setUint32(12,0x666d7420);v.setUint32(16,16,true);v.setUint16(20,1,true);v.setUint16(22,1,true);
  v.setUint32(24,rate,true);v.setUint32(28,rate*2,true);v.setUint16(32,2,true);v.setUint16(34,16,true);
  v.setUint32(36,0x64617461);v.setUint32(40,n*2,true);
  for(let i=44;i<bytes.length;i+=2)v.setInt16(i,value,true);
  return bytes;
}
test('PCM batching preserves every sample and WAV length',()=>{
  const a=pcmWav(0.5,123),b=pcmWav(0.75,-456),c=pcmWav(0.5,789),queue=[a,b,c];
  const out=takePcmBatch(queue,1.25);
  assert.equal(pcmChunkInfo(out).seconds,1.25);assert.equal(queue.length,1);
  assert.deepEqual(out.subarray(44,44+a.length-44),a.subarray(44));
  assert.deepEqual(out.subarray(a.length),b.subarray(44));
  assert.equal(new DataView(out.buffer).getUint32(4,true),out.length-8);
});
test('Qwen waits for a small reserve, plays before synthesis ends and flushes short tail',async()=>{
  let emit,finish;const heard=[];
  const player=new MyaVoicePlayer({stopNeuralVoice(){},synthesizeNeuralVoiceStream:(_text,cb)=>new Promise(r=>{emit=cb;finish=r;})});
  player.useStreamingSynthesis=true;
  player._playBytes=async bytes=>{heard.push(pcmChunkInfo(bytes).seconds);};
  player.beginStream();player.append('Hello Mya.');
  await new Promise(r=>setImmediate(r));
  emit(pcmWav(0.5));await new Promise(r=>setImmediate(r));assert.deepEqual(heard,[]);
  emit(pcmWav(0.75));await new Promise(r=>setImmediate(r));assert.deepEqual(heard,[1.25]);
  emit(pcmWav(0.25));finish();await player.endStream();assert.deepEqual(heard,[1.25,0.25]);
});
test('cancel while building the reserve releases the old playback drain',async()=>{
  let emit;const heard=[];
  const player=new MyaVoicePlayer({stopNeuralVoice(){},synthesizeNeuralVoiceStream:(_text,cb)=>new Promise(()=>{emit=cb;})});
  player.useStreamingSynthesis=true;player._playBytes=async()=>heard.push(true);
  player.beginStream();player.append('Old reply.');
  await new Promise(r=>setImmediate(r));emit(pcmWav(0.5));
  const done=player.endStream();player.cancel();await done;assert.deepEqual(heard,[]);
});
