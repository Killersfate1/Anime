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

test('GLB face uses natural blink morphs and restores their baseline', () => {
  const root = new THREE.Group();
  const mesh = new THREE.Mesh();
  mesh.morphTargetDictionary = {EyeBlinkLeft: 0, EyeBlinkRight: 1};
  mesh.morphTargetInfluences = [0,0];
  root.add(mesh);
  const face = new MyaFace(root);
  face.blink.remaining = 0;
  face.update(.05);
  assert.ok(mesh.morphTargetInfluences.every(value => value > 0));
  for(let i=0;i<20;i++) face.update(.05);
  assert.ok(mesh.morphTargetInfluences.every(value => value < .001));
  face.dispose();
  assert.deepEqual(mesh.morphTargetInfluences,[0,0]);
});
test('VRM gaze uses the native lookAt controller and releases it on disable', () => {
  const root = new THREE.Group();
  const head = new THREE.Bone();
  head.name = 'head';
  root.add(head);
  const previousTarget = new THREE.Object3D();
  const lookAt = {autoUpdate:true,target:previousTarget,yaw:0,pitch:0,
    lookAt(target){assert.ok(Number.isFinite(target.y));this.yaw=30;this.pitch=5;},
    reset(){this.yaw=0;this.pitch=0;}};
  const face = new MyaFace(root,{}, {lookAt,humanoid:{getRawBoneNode:()=>head}});
  const camera = new THREE.PerspectiveCamera();
  camera.position.z=2;
  face.updateGaze(camera,.05);
  assert.equal(lookAt.autoUpdate,false);
  assert.ok(lookAt.yaw>0&&lookAt.yaw<=22);
  for(let i=0;i<30;i++) face.updateGaze(camera,.05,{walking:true});
  assert.ok(Math.abs(lookAt.yaw)<.001);
  face.updateGaze(camera,.05,{enabled:false});
  assert.equal(lookAt.autoUpdate,true);
  assert.equal(lookAt.target,previousTarget);
  assert.equal(lookAt.yaw,0);
  face.dispose();
});

test('AIRI audio vowel weights take control of the native VRM mouth and release on stop',()=>{
  const values=new Map();
  const mgr={getExpression:()=>true,setValue:(name,value)=>values.set(name,value)};
  const face=new MyaFace(new THREE.Group(),{}, {expressionManager:mgr});
  face.setTalking(true);
  face.setVowelWeights({A:0,E:0,I:0,O:.4,U:.25});
  face.update(.05);
  assert.equal(values.get('aa'),0);
  assert.equal(values.get('oh'),.4);
  assert.equal(values.get('ou'),.25);
  face.setTalking(false);
  face.update(.05);
  assert.equal(values.get('oh'),0);
  assert.equal(values.get('ou'),0);
  face.dispose();
});
