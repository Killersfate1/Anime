import * as THREE from 'three';
import { AiriBlink, AiriEyeMotion } from './airi-eye-motion.mjs';

// An adapter for Mya's *existing* face. It never modifies the uploaded GLB.
// 1) Prefer supported morphs or jaw bones.
// 2) If the GLB has neither, allow a manually positioned mouth overlay.
// The overlay is OFF by default; its position must be calibrated on Mya.
const CHANNELS = {
  mouthOpen: /^(jawopen|mouthopen|visemeaa|visemea|aa|a|moutha)$/i,
  mouthRound: /^(mouthfunnel|mouthpucker|visemeoh|visemeou|visemeo|oh|ou)$/i,
  mouthWide: /^(mouthstretch|visemeee|visemeih|ee|ih)$/i,
  blinkBoth: /^(blink|eyeblink)$/i,
  blinkLeft: /^(eyeblinkleft|blinkleft|blink_l|blinkl)$/i,
  blinkRight: /^(eyeblinkright|blinkright|blink_r|blinkr)$/i,
  smile: /^(mouthsmile|smile|happy|joy)$/i
};
const normalize = value => String(value).replace(/[^a-z0-9]/gi, '').toLowerCase();

export function findFaceChannels(avatar) {
  const found = {};
  const morphs = [];
  let jaw = null, head = null;
  avatar?.traverse?.(node => {
    const name = normalize(node.name);
    if (!head && node.isBone && /^head\d*$/.test(name)) head = node;
    if (!jaw && node.isBone && /^(jaw|chin|lowerjaw)\d*$/.test(name)) jaw = node;
    const dict = node.morphTargetDictionary;
    if (!dict || !Array.isArray(node.morphTargetInfluences)) return;
    for (const [label,index] of Object.entries(dict)) {
      const channel = Object.entries(CHANNELS).find(([, regex]) => regex.test(normalize(label)))?.[0];
      if (channel && Number.isInteger(index) && index >= 0 && index < node.morphTargetInfluences.length) {
        morphs.push({ channel, mesh: node, index, baseline: node.morphTargetInfluences[index] || 0 });
        found[channel] = (found[channel] || 0) + 1;
      }
    }
  });
  return { jaw, head, morphs, channels: found };
}
function clamp(value, min, max) { return Math.max(min, Math.min(max, value)); }
const BASE_OPTIONS = {
  enabled: false, x: 0, y: -0.10, z: 0.10, width: 0.035, height: 0.010, faceBack: false
};
export class MyaFace {
  constructor(avatar, options = {}, vrm = null) {
    this.avatar = avatar;
    this.vrm = vrm;
    this.expressionManager = vrm?.expressionManager || null;
    this.expressionNames=new Map((this.expressionManager?.expressions||[]).map(expression=>[expression.expressionName.toLowerCase(),expression.expressionName]));
    this.rig = findFaceChannels(avatar);
    // VRM humanoid mappings work even when imported bone names are arbitrary.
    const vrmHead = vrm?.humanoid?.getRawBoneNode?.('head');
    if (vrmHead) this.rig.head = vrmHead;
    this.fallback = null;
    this.options = { ...BASE_OPTIONS };
    this.talking = false;
    this.viseme = 'rest';
    this.vowelWeights = null;
    this.mouth = 0;
    this.target = 0;
    this.emotion = 'neutral';
    this.jawStart = this.rig.jaw?.quaternion.clone() || null;
    this.blink = new AiriBlink();
    this.eyeMotion = new AiriEyeMotion();
    this.gazeTarget = new THREE.Vector3();
    this.gazeOrigin = new THREE.Vector3();
    this.gazePrevious = null;
    this.setFallback(options);
    this._buildFallback();
  }
  getDiagnostics() {
    return {
      morphChannels: { ...this.rig.channels },
      hasJaw: !!this.rig.jaw,
      hasHead: !!this.rig.head,
      nativeGaze: !!this.rig.head && typeof this.vrm?.lookAt?.lookAt === 'function',
      naturalBlink: this.expressionManager ? ['blink','blinkLeft','blinkRight'].some(name => !!this.expressionManager.getExpression?.(this.expressionNames.get(name.toLowerCase())||name)) : this.rig.morphs.some(entry => entry.channel.startsWith('blink')),
      fallbackAvailable: !!this.rig.head,
      fallbackEnabled: !!this.fallback?.visible,
      vrmVersion: this.vrm?.meta?.metaVersion ?? null,
      vrmExpressions: this.expressionManager
        ? ['aa', 'ee', 'oh', 'happy', 'sad', 'blink', 'surprised']
            .filter(name => !!this.expressionManager.getExpression?.(this.expressionNames.get(name)||name)) : [],
      airiLipSyncSupported: this.supportsAiriLipSync(),
      airiLipSyncActive: this.vowelWeights !== null,
      accurateLipSync: false // acoustic estimates need model-specific acceptance testing
    };
  }
  setFallback(options = {}) {
    const accepted = {};
    if (typeof options.enabled === 'boolean') accepted.enabled = options.enabled;
    if (typeof options.faceBack === 'boolean') accepted.faceBack = options.faceBack;
    for (const [key, min, max] of [
      ['x', -0.35, 0.35], ['y', -0.40, 0.25], ['z', -0.45, 0.45],
      ['width', 0.005, 0.10], ['height', 0.002, 0.06]
    ]) if (Number.isFinite(options[key])) accepted[key] = clamp(options[key], min, max);
    Object.assign(this.options, accepted);
    if (this.fallback) this._positionFallback();
  }
  _buildFallback() {
    if (!this.rig.head) return;
    const group = new THREE.Group();
    group.name = 'MyaCalibratedMouthOverlay';
    const inner = new THREE.Mesh(
      new THREE.CircleGeometry(1, 24),
      new THREE.MeshBasicMaterial({ color: 0x321321, side: THREE.DoubleSide, transparent: true, opacity: 0.92, depthWrite: false })
    );
    const lip = new THREE.Mesh(
      new THREE.RingGeometry(0.82, 1.04, 24),
      new THREE.MeshBasicMaterial({ color: 0xe987b0, side: THREE.DoubleSide, transparent: true, opacity: 0.92, depthWrite: false })
    );
    inner.renderOrder = 8;
    lip.renderOrder = 9;
    group.add(inner, lip);
    this.rig.head.add(group);
    this.fallback = group;
    this._positionFallback();
  }
  _positionFallback() {
    if (!this.fallback) return;
    this.fallback.visible = this.options.enabled;
    this.fallback.position.set(this.options.x, this.options.y, this.options.z);
    this.fallback.rotation.y = this.options.faceBack ? Math.PI : 0;
  }
  setTalking(value) {
    this.talking = !!value;
    if (!this.talking) { this.viseme = 'rest'; this.target = 0; this.vowelWeights = null; }
  }
  supportsAiriLipSync() {
    return !!this.expressionManager && ['aa','ee','ih','oh','ou'].some(name =>
      !!this.expressionManager.getExpression?.(this.expressionNames.get(name)||name));
  }
  setVowelWeights(weights) {
    this.vowelWeights = this.talking && weights && this.supportsAiriLipSync() ? weights : null;
  }
  setEmotion(emotion) {
    this.emotion = /^(happy|curious|surprised|concerned|playful|shy)$/.test(emotion) ? emotion : 'neutral';
  }
  setViseme(viseme, strength = 0.6) {
    if (!this.talking) return;
    this.viseme = /^(rest|open|wide|round|closed)$/.test(viseme) ? viseme : 'open';
    this.target = this.viseme === 'rest' || this.viseme === 'closed'
      ? 0.02 : clamp(strength, 0, 1);
  }
  updateGaze(camera, delta, { enabled = true, walking = false, focused = false } = {}) {
    const lookAt = this.vrm?.lookAt;
    if (typeof lookAt?.lookAt !== 'function' || !this.rig.head) return;
    if (!enabled) { this.releaseGaze(); return; }
    if (!this.gazePrevious) {
      this.gazePrevious = { autoUpdate: lookAt.autoUpdate, target: lookAt.target };
      // Compute the native target angles once and apply our bounded motion
      // through VRM.update(). Keep the raw-body mixer in charge of the pose.
      lookAt.autoUpdate = false;
    }
    let yaw = 0, pitch = 0;
    if (!walking) {
      this.rig.head.updateWorldMatrix(true, false);
      this.rig.head.getWorldPosition(this.gazeOrigin);
      camera.getWorldPosition(this.gazeTarget);
      // The viewport is framed around the whole body; gaze at approximately
      // eye height instead of staring down toward the camera's body pivot.
      this.gazeTarget.y = this.gazeOrigin.y + (this.gazeTarget.y - this.gazeOrigin.y) * 0.25;
      lookAt.lookAt(this.gazeTarget);
      yaw = lookAt.yaw;
      pitch = lookAt.pitch;
    }
    const pose = this.eyeMotion.update(delta, { yaw, pitch, focused, active: !walking });
    lookAt.yaw = pose.yaw;
    lookAt.pitch = pose.pitch;
  }
  releaseGaze() {
    const lookAt = this.vrm?.lookAt;
    if (!this.gazePrevious || !lookAt) return;
    lookAt.autoUpdate = this.gazePrevious.autoUpdate;
    lookAt.target = this.gazePrevious.target;
    lookAt.reset?.();
    this.gazePrevious = null;
    this.eyeMotion = new AiriEyeMotion();
  }
  update(deltaSeconds) {
    const dt = clamp(Number(deltaSeconds) || 0.016, 0.001, 0.1);
    // Some system voices do not emit word boundary callbacks. In that case,
    // use a visibly animated approximation rather than a frozen mouth.
    // It is not waveform-driven or phoneme-accurate.
    const fallbackPulse = this.viseme === 'rest' && this.talking
      ? 0.14 + 0.18 * Math.abs(Math.sin(Date.now() * 0.011)) : 0;
    const wanted = !this.talking ? 0 :
      this.viseme === 'closed' ? 0.01 : Math.max(this.target, fallbackPulse);
    this.mouth = THREE.MathUtils.damp(this.mouth, wanted, this.talking ? 15 : 12, dt);
    this.target = Math.max(0, this.target - 2.8 * dt);
    const mouth = this.mouth;
    const emote = this.emotion === 'happy' || this.emotion === 'playful' ? 'happy' :
      this.emotion === 'concerned' ? 'sad' : this.emotion === 'surprised' ? 'surprised' : null;
    const emoteExpression = emote && this.expressionManager?.getExpression?.(this.expressionNames.get(emote)||emote);
    const blinkValue = this.blink.update(dt, emoteExpression?.overrideBlink === 'block');
    const morphValue = {
      mouthOpen: mouth,
      mouthRound: this.viseme === 'round' ? mouth * 0.8 : 0,
      mouthWide: this.viseme === 'wide' ? mouth * 0.8 : 0,
      smile: this.emotion === 'happy' || this.emotion === 'playful' ? 0.45 : 0,
      blinkBoth: blinkValue,
      blinkLeft: blinkValue,
      blinkRight: blinkValue
    };
    if (this.expressionManager) {
      const blinkName = this.expressionNames.get('blink') || 'blink';
      const names = this.expressionManager.getExpression?.(blinkName)
        ? [blinkName] : ['blinkLeft','blinkRight'].map(name => this.expressionNames.get(name.toLowerCase()) || name);
      for (const name of names)
        if (this.expressionManager.getExpression?.(name))
          this.expressionManager.setValue(name, blinkValue);
      // VRM manages its own expression morph targets. Do not overwrite them
      // directly or its update() method would fight the face controller.
      const expressionTargets = {
        aa: this.viseme === 'open' || this.viseme === 'closed' || this.viseme === 'rest' ? mouth : 0,
        ee: this.viseme === 'wide' ? mouth : 0,
        ih: 0,
        oh: this.viseme === 'round' ? mouth : 0,
        ou: 0,
        happy: this.emotion === 'happy' || this.emotion === 'playful' ? 0.5 : 0,
        sad: this.emotion === 'concerned' ? 0.3 : 0,
        surprised: this.emotion === 'surprised' ? 0.5 : 0
      };
      if (this.vowelWeights) {
        const has = name => !!this.expressionManager.getExpression?.(this.expressionNames.get(name)||name);
        for (const name of ['aa','ee','ih','oh','ou']) expressionTargets[name] = 0;
        for (const [vowel,name] of Object.entries({A:'aa',E:'ee',I:'ih',O:'oh',U:'ou'})) {
          const similar = name === 'ih' ? 'ee' : name === 'ou' ? 'oh' : 'aa';
          const targetName = has(name) ? name : has(similar) ? similar : 'aa';
          const weight = this.vowelWeights[vowel] || 0;
          expressionTargets[targetName] = Math.max(expressionTargets[targetName], weight);
        }
      }
      for (const [name, value] of Object.entries(expressionTargets)) {
        const actual=this.expressionNames.get(name.toLowerCase()) || name;
        if (this.expressionManager.getExpression?.(actual))
          this.expressionManager.setValue(actual, value);
      }
    } else for (const entry of this.rig.morphs) {
      const target = Math.max(entry.baseline, morphValue[entry.channel] || 0);
      const current = entry.mesh.morphTargetInfluences[entry.index];
      entry.mesh.morphTargetInfluences[entry.index] = THREE.MathUtils.damp(current, target, 12, dt);
    }
    if (!this.expressionManager && this.rig.jaw && this.jawStart) {
      const jaw = new THREE.Quaternion().setFromEuler(new THREE.Euler(mouth * 0.17, 0, 0));
      this.rig.jaw.quaternion.copy(this.jawStart).multiply(jaw);
    }
    if (this.fallback) {
      const w = this.options.width * (this.viseme === 'round' ? 0.72 : this.viseme === 'wide' ? 1.20 : 1);
      const h = this.options.height * (0.20 + mouth * 2.9);
      this.fallback.scale.set(w, Math.max(0.001, h), 1);
    }
  }
  dispose() {
    this.releaseGaze();
    if (this.expressionManager) {
      for (const name of ['aa', 'ee', 'ih', 'oh', 'ou', 'happy', 'sad', 'surprised', 'blink', 'blinkLeft', 'blinkRight']) {
        const actual=this.expressionNames.get(name.toLowerCase()) || name;
        if (this.expressionManager.getExpression?.(actual))
          this.expressionManager.setValue(actual, 0);
      }
    } else for (const entry of this.rig.morphs)
      entry.mesh.morphTargetInfluences[entry.index] = entry.baseline;
    if (!this.expressionManager && this.rig.jaw && this.jawStart)
      this.rig.jaw.quaternion.copy(this.jawStart);
    if (this.fallback) {
      this.rig.head?.remove(this.fallback);
      this.fallback.traverse(obj => {
        obj.geometry?.dispose?.();
        obj.material?.dispose?.();
      });
      this.fallback = null;
    }
  }
}
