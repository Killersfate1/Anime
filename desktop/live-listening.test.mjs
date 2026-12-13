import test from 'node:test';
import assert from 'node:assert/strict';
import { UtteranceBuffer } from './live-listening.mjs';
const frame=(v)=>new Float32Array(160).fill(v);
test('silence never creates a transcription and pre-roll is bounded',()=>{
  const vad=new UtteranceBuffer(16000);
  for(let i=0;i<3000;i++)assert.equal(vad.push(frame(0.001)).samples,undefined);
  assert.ok(vad.preSize<=5600);
});
test('speech is emitted once after a natural pause with pre-roll',()=>{
  const vad=new UtteranceBuffer(16000);
  for(let i=0;i<35;i++)vad.push(frame(0));
  for(let i=0;i<40;i++)assert.equal(vad.push(frame(0.05)).active,true);
  let samples;
  for(let i=0;i<100;i++){const result=vad.push(frame(0));if(result.samples){assert.equal(samples,undefined);samples=result.samples;}}
  assert.ok(samples.length>=16000);
  assert.equal(samples[0],0);
  assert.equal(vad.started,false);
});
test('short impulses are ignored and a continuous utterance is capped',()=>{
  const vad=new UtteranceBuffer(16000);
  vad.push(frame(0.1));
  for(let i=0;i<90;i++)assert.ok(!vad.push(frame(0)).samples);
  let samples;
  for(let i=0;i<1600;i++){const result=vad.push(frame(0.1));if(result.samples){samples=result.samples;break;}}
  assert.ok(samples&&samples.length<=16000*14.6);
});
