import test from 'node:test';
import assert from 'node:assert/strict';
import { VoiceActivityGate, rmsFromSamples } from './speech-detection.mjs';

test('voice gate waits for sustained speech then ends after silence', () => {
  const gate = new VoiceActivityGate({ threshold: 0.02, startMs: 100, endMs: 500, minSpeechMs: 160 });
  assert.equal(gate.push(0.03, 0), null);
  assert.equal(gate.push(0.03, 99), null);
  assert.equal(gate.push(0.03, 100), 'start');
  assert.equal(gate.push(0.03, 200), null);
  assert.equal(gate.push(0, 699), null);
  assert.equal(gate.push(0, 700), 'end');
});

test('default voice gate releases a completed turn after a short pause', () => {
  const gate = new VoiceActivityGate();
  assert.equal(gate.push(0.03, 0), null);
  assert.equal(gate.push(0.03, 100), 'start');
  assert.equal(gate.push(0.03, 300), null);
  assert.equal(gate.push(0, 719), null);
  assert.equal(gate.push(0, 720), 'end');
});

test('voice gate rejects a short noise burst and can start cleanly again', () => {
  const gate = new VoiceActivityGate({ threshold: 0.02, startMs: 50, endMs: 100, minSpeechMs: 180 });
  assert.equal(gate.push(0.04, 0), null);
  assert.equal(gate.push(0.04, 50), 'start');
  assert.equal(gate.push(0, 149), null);
  assert.equal(gate.push(0, 150), 'discard');
  assert.equal(gate.push(0.04, 300), null);
  assert.equal(gate.push(0.04, 350), 'start');
});

test('RMS reports silence and a non-zero waveform level', () => {
  assert.equal(rmsFromSamples(new Uint8Array([128, 128])), 0);
  assert.ok(rmsFromSamples(new Uint8Array([0, 255])) > 0.9);
});
