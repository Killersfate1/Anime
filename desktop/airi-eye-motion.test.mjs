import test from 'node:test';
import assert from 'node:assert/strict';
import {AiriBlink, AiriEyeMotion, randomSaccadeInterval} from './airi-eye-motion.mjs';
test('AIRI intervals preserve upstream short and long ranges', () => {
  assert.equal(randomSaccadeInterval(() => 0), 800);
  const result = randomSaccadeInterval(() => 0.99);
  assert.ok(result >= 4400 && result < 4800);
});
test('blink closes and opens naturally, then remains open until the next interval', () => {
  const blink = new AiriBlink(() => 0);
  for (let i = 0; i < 19; i++) assert.equal(blink.update(.05), 0);
  assert.ok(blink.update(.05) > 0);
  assert.ok(blink.update(.05) > .99);
  assert.ok(blink.update(.05) > 0);
  assert.equal(blink.update(.05), 0);
  assert.equal(blink.update(.05), 0);
});
test('an interrupted blink cannot pop back closed mid-cycle', () => {
  const blink = new AiriBlink(() => 0);
  for (let i = 0; i < 19; i++) blink.update(.05);
  assert.ok(blink.update(.05) > 0);
  assert.equal(blink.update(.05, true), 0);
  assert.equal(blink.update(.05, false), 0);
  assert.equal(blink.update(.05, false), 0);
});
test('gaze is smooth, bounded, and relaxes while walking or facing away', () => {
  const gaze = new AiriEyeMotion(() => .99);
  let pose = gaze.update(.016, {yaw: 35, pitch: 30});
  assert.ok(pose.yaw > 0 && pose.yaw < 22);
  for (let i = 0; i < 100; i++) pose = gaze.update(.016, {yaw: 35, pitch: 30});
  assert.ok(pose.yaw > 21.9 && pose.yaw <= 22);
  assert.ok(pose.pitch > 13.9 && pose.pitch <= 14);
  for (let i = 0; i < 100; i++) pose = gaze.update(.016, {yaw: 95, pitch: 30});
  assert.ok(Math.abs(pose.yaw) < .001 && Math.abs(pose.pitch) < .001);
  for (let i = 0; i < 100; i++) pose = gaze.update(.016, {yaw: -35, pitch: -30, active: true});
  assert.ok(pose.yaw < -21.9);
  for (let i = 0; i < 100; i++) pose = gaze.update(.016, {yaw: -35, pitch: -30, active: false});
  assert.ok(Math.abs(pose.yaw) < .001);
});
test('focused gaze reduces incidental eye movement', () => {
  const idle = new AiriEyeMotion(() => 1), focused = new AiriEyeMotion(() => 1);
  const normal = idle.update(.05);
  const attentive = focused.update(.05, {focused:true});
  assert.ok(attentive.yaw > 0 && attentive.yaw < normal.yaw);
});
