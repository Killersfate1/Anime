import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { createFingerCurlOffsets, curlFingerTracks } from './finger-pose.mjs';

test('relaxed finger pose curls toward the thumb side without changing source bones', () => {
  const root = new THREE.Group();
  const hand = new THREE.Bone(); hand.name = 'hand'; root.add(hand);
  const bones = new Map([['leftHand', hand]]);
  const add = (key, parent, xyz) => {
    const bone = new THREE.Bone(); bone.name = key; bone.position.set(...xyz);
    parent.add(bone); bones.set('left' + key, bone); return bone;
  };
  add('ThumbProximal', hand, [0.2, -0.15, -0.2]);
  for (const [finger, z] of [['Index', -0.2], ['Middle', -0.05], ['Ring', 0.1], ['Little', 0.25]]) {
    const a = add(finger + 'Proximal', hand, [0.8, 0, z]);
    const b = add(finger + 'Intermediate', a, [0.3, 0, 0]);
    add(finger + 'Distal', b, [0.2, 0, 0]);
  }
  const humanoid = { getRawBoneNode: key => bones.get(key) };
  const offsets = createFingerCurlOffsets(humanoid, root);
  assert.equal(offsets.size, 12);
  assert.ok(offsets.get('RingProximal').angleTo(new THREE.Quaternion()) >
    offsets.get('IndexProximal').angleTo(new THREE.Quaternion()));
  const joint = bones.get('leftMiddleProximal');
  const track = new THREE.QuaternionKeyframeTrack(`.bones[${joint.name}].quaternion`, [0, 1], [0,0,0,1,0,0,0,1]);
  const clip = new THREE.AnimationClip('idle', 1, [track]);
  curlFingerTracks(clip, offsets);
  const curled = new THREE.Quaternion().fromArray(track.values);
  assert.ok(curled.angleTo(new THREE.Quaternion()) > 0.2);
  assert.ok(new THREE.Vector3(1, 0, 0).applyQuaternion(curled).y < 0);
  assert.deepEqual(joint.quaternion.toArray(), [0, 0, 0, 1]);
});
