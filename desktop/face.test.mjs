import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {MyaFace} from './face.mjs';
test('native VRM mouth moves without system boundary events and returns to rest',()=>{
  const values=new Map();
  const face=new MyaFace(new THREE.Group(),{}, {expressionManager:{getExpression:()=>true,setValue:(n,v)=>values.set(n,v)}});
  face.setTalking(true);face.update(.05);
  assert.ok(values.get('aa')>0);face.setEmotion('happy');face.update(.05);assert.equal(values.get('happy'),.5);
  face.setTalking(false);for(let i=0;i<80;i++)face.update(.05);
  assert.ok(values.get('aa')<.001);face.dispose();
});
