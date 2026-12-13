'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');
const read = local => fs.readFileSync(path.join(__dirname, local), 'utf8');

test('Mya UI exposes local AI, neural voice and microphone privacy', () => {
  const html = read('index.html');
  assert.match(html, /Mya's mind/);
  assert.match(html, /engine-status/);
  assert.match(html, /id="voice-mode"/);
  assert.match(html, /id="mic-toggle"/);
  assert.match(html, /Conversation and neural voice run on this PC/);
  assert.doesNotMatch(html, /Convai|convai/i);
  for (const oldId of [
    'choose-engine','choose-gguf','get-engine-link','get-model-link',
    'engine-start','engine-stop','engine-gpu-layers','engine-context',
    'choose-projector','clear-projector'
  ]) assert.doesNotMatch(html, new RegExp('id="' + oldId + '"'));
  assert.doesNotMatch(html, /Start Mya AI|Select an AI provider/);
});

test('renderer uses local replies and has no online character credentials', () => {
  const js = read('renderer.mjs');
  assert.match(js, /refreshEngineStatus/);
  assert.match(js, /Thinking locally/);
  assert.doesNotMatch(js, /Convai|convai/i);
  for (const obsolete of [
    'chooseEngineFile(', 'openEngineResource(', 'configureEngine(',
    'clearProjector(', 'startEngine(', 'stopEngine('
  ]) assert.equal(js.includes(obsolete), false, obsolete);
});

test('Electron IPC uses local inference and removes retired online credentials', () => {
  const main = read('main.cjs');
  const preload = read('preload.cjs');
  assert.match(main, /localModel\(null, messages/);
  assert.match(main, /fs\.unlinkSync\(userFile\('convai-credentials\.json'\)\)/);
  assert.doesNotMatch(main, /ConvaiOnline|convaiOnline|getConvaiKey/);
  assert.doesNotMatch(preload, /Convai|convai/i);
  for (const channel of [
    'mya:engine-choose','mya:engine-resource','mya:engine-options',
    'mya:engine-start','mya:engine-stop','mya:engine-clear-projector'
  ]) assert.equal(main.includes(channel) || preload.includes(channel), false, channel);
  assert.match(main, /localEngine\.start\(\)/);
  assert.match(preload, /mya:engine-status/);
});

test('custom Unity Convai cloud-connect preview is gone', () => {
  for (const old of [
    'Assets/Relay/Editor/MyaConvaiBind.cs',
    'Assets/Relay/Editor/RelayConvaiSetup.cs',
    'Assets/Relay/Scripts/RelayConvaiCompanion.cs',
    'Assets/Relay/Scenes/ConvaiPreview.unity'
  ]) assert.equal(fs.existsSync(path.join(root, old)), false, old);
});
