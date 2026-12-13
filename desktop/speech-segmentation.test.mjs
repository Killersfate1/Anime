import test from 'node:test';
import assert from 'node:assert/strict';
import {nextSpeechSegment} from './speech-segmentation.mjs';
test('long unpunctuated responses begin speaking before completion without losing text',()=>{
  const text='One, two, three, four, five, six, seven, eight, nine, ten, eleven, twelve, thirteen, fourteen, fifteen, sixteen, seventeen, eighteen, nineteen, twenty.';
  let buffer='',spoken='',first=true,firstAt=0;
  for(const char of text){buffer+=char;const part=nextSpeechSegment(buffer,first);if(part){if(first)firstAt=spoken.length+buffer.length;spoken+=part;buffer=buffer.slice(part.length);first=false;}}
  assert.equal(spoken+buffer,text);assert.ok(firstAt<95);
});
test('short completed sentences are immediate and incomplete words wait',()=>{
  assert.equal(nextSpeechSegment('Hello!',true),'Hello!');
  assert.equal(nextSpeechSegment('Hel',true),'');
});

test('first spoken clause starts after a brief natural phrase',()=>{
  const text='I am listening carefully to you, and I can help.';
  const part=nextSpeechSegment(text.slice(0,38),true);
  assert.equal(part,'I am listening carefully to you, ');
});
