import { createWLipSyncVowelDriver } from './airi-vowel-driver.mjs';
import profile from './airi-viseme-profile.mjs';

// Local, analysis-only branch of the existing speech audio graph. No new
// microphone, output device, or audio service is opened. Voice never waits
// for this optional worklet to initialize.
export class AiriVoiceVisemes {
  constructor(bridge) {
    this.bridge = bridge;
    this.driver = createWLipSyncVowelDriver();
    this.enabled = true;
    this.context = null;
    this.source = null;
    this.node = null;
    this.connectedSource = null;
    this.initializing = null;
    this.failed = false;
    this.lastFrameAt = -Infinity;
  }
  setEnabled(enabled) {
    this.enabled = !!enabled;
    if (!this.enabled) this.detach();
    else if (this.source && this.context) this.connect(this.context, this.source);
  }
  connect(context, source) {
    if (this.context !== context) {
      this.detach();
      this.node?.disconnect();
      this.node?.port?.close();
      this.context = context;
      this.node = null;
      this.failed = false;
      this.initializing = null;
    }
    if (this.source !== source) {
      this.detach();
      this.source = source;
    }
    if (!this.enabled || this.failed) return;
    if (this.node) { this.attach(); return; }
    if (!this.initializing) {
      const job = this.initialize(context);
      this.initializing = job;
      void job.finally(() => { if (this.initializing === job) this.initializing = null; });
    }
  }
  async initialize(context) {
    try {
      const [lib, bytes] = await Promise.all([
        import('./node_modules/wlipsync/dist/wlipsync.js'),
        this.bridge.lipSyncWasm()
      ]);
      if (this.context !== context) return;
      const module = await WebAssembly.compile(bytes);
      lib.configuration.wasmModule = module;
      // The non-inlined package provides local worklet and WASM assets;
      // no permissive data-script CSP is needed.
      await context.audioWorklet.addModule(new URL('./node_modules/wlipsync/dist/audio-processor.js', import.meta.url));
      const node = await lib.createWLipSyncNode(context, profile);
      if (this.context !== context) { node.disconnect(); node.port.close(); return; }
      this.node = node;
      node.port.addEventListener('message', () => {
        if (this.node === node && this.connectedSource) this.lastFrameAt = performance.now();
      });
      node.addEventListener('processorerror', () => {
        if (this.node !== node) return;
        this.failed = true;
        this.detach();
      });
      this.attach();
    } catch (error) {
      if (this.context === context) {
        this.failed = true;
        this.detach();
        console.warn('AIRI lip sync is unavailable; using waveform animation.', error);
      }
    }
  }
  attach() {
    if (!this.enabled || this.failed || !this.node || !this.source || this.connectedSource === this.source) return;
    try {
      this.source.connect(this.node);
      this.connectedSource = this.source;
      this.lastFrameAt = -Infinity;
    } catch {
      this.failed = true;
      this.detach();
    }
  }
  detach() {
    if (this.connectedSource && this.node) {
      try { this.connectedSource.disconnect(this.node); } catch {}
    }
    this.connectedSource = null;
    this.lastFrameAt = -Infinity;
    this.driver.reset();
  }
  clear(source) {
    if (source !== this.source) return;
    this.detach();
    this.source = null;
  }
  read(delta) {
    if (!this.enabled || !this.connectedSource || !this.node || performance.now() - this.lastFrameAt > 250) {
      this.driver.reset();
      return null;
    }
    return this.driver.update(this.node, delta);
  }
  dispose() {
    this.detach();
    this.source = null;
    this.context = null;
    this.node?.disconnect();
    this.node?.port?.close();
    this.node = null;
  }
}
