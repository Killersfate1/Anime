'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {parseScene,visionInterval,files,screenQuestionKind,recentScreenObservation,screenReply}=require('./vision.cjs');
test('vision file hashes and revisions are pinned',()=>{for(const f of files){assert.match(f.url,/resolve\/[a-f0-9]{40}\//);assert.match(f.sha256,/^[a-f0-9]{64}$/);}});
test('vision cadence bounded',()=>{assert.equal(visionInterval('responsive'),3000);assert.equal(visionInterval('economy'),30000);assert.equal(visionInterval('invalid'),8000);});
test('plain text does not trigger events',()=>{assert.equal(parseScene('A menu').event,'none');assert.equal(parseScene('A menu').proposedComment,'');});
test('confidence clamped and events allowlisted',()=>{const r=parseScene('{"summary":"Menu","confidence":4,"event":"unknown"}');assert.equal(r.confidence,1);assert.equal(r.event,'none');});

test('direct screen questions bypass fictional dialogue',()=>{
 for(const text of ['So can you see my screen now?','So you can see my screen.','What am I looking at?','What is on my screen?','Describe my screen'])assert.ok(screenQuestionKind(text),text);
 for(const text of ['How do I fix a screen flicker?','What is screen resolution?','Can you help me with Python?'])assert.equal(screenQuestionKind(text),'',text);
});
test('screen reply preserves actual visual facts rather than romantic imagery',()=>{
 const now=100000,observation={at:now-2000,sourceId:'screen:1',confidence:0.35,summary:'The image shows a coding interface. A terminal window is open. A GUI has a ch'};
 const answer=screenReply({kind:'access',watching:true,sourceId:'screen:1',observation,now});
 assert.match(answer,/Yes, I have a recent view/);assert.match(answer,/terminal window/);
 assert.doesNotMatch(answer,/water|trees|sky|GUI has a ch/);assert.match(answer,/uncertain/);
});
test('never claim access with monitoring disabled, stale evidence, or a different source',()=>{
 const now=100000,observation={at:now-1000,sourceId:'screen:1',summary:'A menu',confidence:0.8};
 assert.match(screenReply({watching:false,sourceId:'screen:1',observation,now}),/not watching/);
 assert.equal(recentScreenObservation(observation,'screen:2',now),false);
 assert.equal(recentScreenObservation(observation,'screen:1',now+31000),false);
 assert.match(screenReply({watching:true,sourceId:'screen:2',observation,now}),/couldn't get/);
});
