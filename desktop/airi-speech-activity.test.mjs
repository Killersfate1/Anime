import test from 'node:test';
import assert from 'node:assert/strict';
import {AiriPcmWindows,AiriSpeechGate,AiriVadQueue,isPlaybackEcho} from './airi-speech-activity.mjs';
const tick=()=>new Promise(resolve=>setImmediate(resolve));
test('fixed VAD windows preserve counts across irregular hardware packets',()=>{
  for(const rate of [16000,44100,48000]){
    const input=new Float32Array(Math.round(rate*3.2)).fill(.125);
    const windows=new AiriPcmWindows(rate),frames=[];
    for(let i=0;i<input.length;i+=1379)
      frames.push(...windows.push(input.subarray(i,i+1379),{blocked:true,playback:'test'}));
    assert.equal(frames.length,100);
    assert.ok(frames.every(frame=>frame.samples.length===512&&frame.samples.every(v=>Math.abs(v-.125)<1e-6)));
    assert.ok(frames.every(frame=>frame.blocked&&frame.playback==='test'));
  }
});
test('noise, brief clicks, and natural mid-sentence pauses do not become turns',()=>{
  const gate=new AiriSpeechGate();
  for(let i=0;i<40;i++)assert.equal(gate.push(.15),null);
  assert.equal(gate.push(.8),null);assert.equal(gate.push(.8), 'start');
  for(let i=0;i<22;i++)assert.equal(gate.push(0),null);
  assert.equal(gate.push(0),'discard');
  assert.equal(gate.push(.8),null);assert.equal(gate.push(.8),'start');
  for(let i=0;i<6;i++)assert.equal(gate.push(.2),null);
  for(let i=0;i<18;i++)assert.equal(gate.push(0),null);
  assert.equal(gate.push(.22),null);
  for(let i=0;i<22;i++)assert.equal(gate.push(0),null);
  assert.equal(gate.push(0),'end');
});
test('pause setting and half-duplex block are enforced',()=>{
  const gate=new AiriSpeechGate({silenceMs:450});
  for(let i=0;i<10;i++)assert.equal(gate.push(.95,32,{blocked:true}),null);
  assert.equal(gate.push(.95),null);assert.equal(gate.push(.95),'start');
  for(let i=0;i<5;i++)gate.push(.6);
  for(let i=0;i<14;i++)assert.equal(gate.push(0),null);
  assert.equal(gate.push(0),'end');
});
const frame=(id,level=.1)=>({id,samples:new Float32Array(512).fill(level)});
test('model windows run serially and first frame resets recurrence',async()=>{
  const seen=[],calls=[];
  const queue=new AiriVadQueue({score:async(samples,reset)=>{calls.push(reset);return .75;},onFrame:(f,s)=>seen.push([f.id,s])});
  for(let i=0;i<5;i++)queue.push(frame(i));
  await tick();assert.deepEqual(seen,[[0,.75],[1,.75],[2,.75],[3,.75],[4,.75]]);
  assert.deepEqual(calls,[true,false,false,false,false]);queue.close();
});
test('overload or failed model falls back once without losing or replaying windows',async()=>{
  let finish;const seen=[],errors=[];
  const queue=new AiriVadQueue({maxPending:2,score:()=>new Promise(r=>finish=r),onFrame:(f,s)=>seen.push([f.id,s]),onFallback:e=>errors.push(e)});
  queue.push(frame(0));queue.push(frame(1,0));queue.push(frame(2));queue.push(frame(3));
  finish(.8);await tick();
  assert.deepEqual(seen,[[0,1],[1,0],[2,1],[3,1]]);assert.equal(errors.length,1);
  queue.close();
  const seen2=[];const failed=new AiriVadQueue({score:async()=>{throw Error('offline');},onFrame:(f,s)=>seen2.push([f.id,s])});
  failed.push(frame(0));await tick();failed.push(frame(1,0));assert.deepEqual(seen2,[[0,1],[1,0]]);failed.close();
});
test('closing a listening session suppresses a stale model result',async()=>{
  let finish;const received=[];const queue=new AiriVadQueue({score:()=>new Promise(r=>finish=r),onFrame:f=>received.push(f)});
  queue.push(frame(0));queue.close();finish(.99);await tick();assert.deepEqual(received,[]);
});
test('echo rejection only removes significant exact phrases from current playback',()=>{
  assert.ok(isPlaybackEcho('It is a beautiful day today','Well, it is a beautiful day today, David.'));
  assert.equal(isPlaybackEcho('Yes, thanks','Yes, thanks, David.'),false);
  assert.equal(isPlaybackEcho('It is not a beautiful day today','It is a beautiful day today.'),false);
  assert.equal(isPlaybackEcho('It is a beautiful day today',''),false);
});
