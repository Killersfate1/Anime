import test from 'node:test';
import assert from 'node:assert/strict';
import {createWLipSyncVowelDriver} from './airi-vowel-driver.mjs';
test('AIRI vowel driver selects the dominant and secondary vowel',()=>{
  const driver=createWLipSyncVowelDriver(()=>100);
  const result=driver.update({volume:1,weights:{A:.8,I:.2}},.05);
  assert.ok(result.A>result.I&&result.I>0);
  assert.equal(result.O,0);
});
test('AIRI vowel driver smoothly closes the mouth on silence',()=>{
  const driver=createWLipSyncVowelDriver(()=>100);
  driver.update({volume:1,weights:{O:1}},.05);
  let weights;
  for(let i=0;i<20;i++)weights=driver.update({volume:0,weights:{O:1}},.05);
  assert.ok(Object.values(weights).every(value=>value===0));
  driver.reset();
  assert.ok(Object.values(driver.update({volume:NaN,weights:{A:NaN}},.05)).every(value=>value===0));
});
test('sibilant signal maps to the I viseme',()=>{
  const driver=createWLipSyncVowelDriver(()=>100);
  const result=driver.update({volume:1,weights:{S:1}},.05);
  assert.ok(result.I>0);assert.equal(result.A,0);
});
