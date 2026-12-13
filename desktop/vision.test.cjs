'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {parseScene,visionInterval,files}=require('./vision.cjs');
test('vision file hashes and revisions are pinned',()=>{for(const f of files){assert.match(f.url,/resolve\/[a-f0-9]{40}\//);assert.match(f.sha256,/^[a-f0-9]{64}$/);}});
test('vision cadence bounded',()=>{assert.equal(visionInterval('responsive'),3000);assert.equal(visionInterval('economy'),30000);assert.equal(visionInterval('invalid'),8000);});
test('plain text does not trigger events',()=>{assert.equal(parseScene('A menu').event,'none');assert.equal(parseScene('A menu').proposedComment,'');});
test('confidence clamped and events allowlisted',()=>{const r=parseScene('{"summary":"Menu","confidence":4,"event":"unknown"}');assert.equal(r.confidence,1);assert.equal(r.event,'none');});
