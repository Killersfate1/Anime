// Adapted from Project AIRI (MIT), moeru-ai/airi, a3f112a2990fb16828fb1c333023d026e995e61e.
// Source: packages/stage-ui-three/src/composables/vrm/animation.ts and utils/eye-motions.ts.
// See third-party/airi-LICENSE.txt. This implementation is independent of Vue.
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const elapsed = value => clamp(Number.isFinite(value) ? value : 0, 0, 0.1);
const EYE_SACCADE_INT_STEP = 400;
const EYE_SACCADE_INT_P = [
  [0.075, 800], [0.110, 0], [0.125, 0], [0.140, 0], [0.125, 0],
  [0.050, 0], [0.040, 0], [0.030, 0], [0.020, 0], [1.000, 0]
];
for (let i = 1; i < EYE_SACCADE_INT_P.length; i++) {
  EYE_SACCADE_INT_P[i][0] += EYE_SACCADE_INT_P[i - 1][0];
  EYE_SACCADE_INT_P[i][1] = EYE_SACCADE_INT_P[i - 1][1] + EYE_SACCADE_INT_STEP;
}
export function randomSaccadeInterval(random = Math.random) {
  const r = random();
  for (const [probability, interval] of EYE_SACCADE_INT_P) {
    if (r <= probability) return interval + random() * EYE_SACCADE_INT_STEP;
  }
  return EYE_SACCADE_INT_P.at(-1)[1] + random() * EYE_SACCADE_INT_STEP;
}

// AIRI's sine-shaped blink with randomized 1–6 second intervals and
// suppression across the entire blink. It also works for GLB morphs.
export class AiriBlink {
  constructor(random = Math.random) {
    this.random = random;
    this.remaining = this.interval();
    this.progress = null;
    this.suppressed = false;
  }
  interval() { return 1 + this.random() * 5; }
  update(delta, suppress = false) {
    const dt = elapsed(delta);
    if (this.progress === null) {
      this.remaining -= dt;
      if (this.remaining > 1e-9) return 0;
      this.progress = 0;
      this.suppressed = !!suppress;
    }
    this.progress += dt / 0.2;
    this.suppressed ||= !!suppress;
    if (this.progress >= 1) {
      this.progress = null;
      this.suppressed = false;
      this.remaining = this.interval();
      return 0;
    }
    return this.suppressed ? 0 : Math.sin(Math.PI * this.progress);
  }
}

// Adapt AIRI's idle fixation changes to VRM's native yaw/pitch controls.
// Smooth, bounded eye movements follow the viewer while preserving body
// animation. While walking or facing away the gaze relaxes to the front.
export class AiriEyeMotion {
  constructor(random = Math.random) {
    this.random = random;
    this.remaining = 0;
    this.offsetYaw = 0;
    this.offsetPitch = 0;
    this.yaw = 0;
    this.pitch = 0;
  }
  update(delta, { yaw = 0, pitch = 0, focused = false, active = true } = {}) {
    const dt = elapsed(delta);
    if (!Number.isFinite(yaw) || !Number.isFinite(pitch)) active = false;
    if (Math.abs(yaw) > 55) active = false;
    this.remaining -= dt;
    if (this.remaining <= 0) {
      this.remaining = randomSaccadeInterval(this.random) / 1000;
      this.offsetYaw = (this.random() * 2 - 1) * 6;
      this.offsetPitch = (this.random() * 2 - 1) * 4;
    }
    const scale = focused ? 0.3 : 1;
    const wantedYaw = active ? clamp(yaw + this.offsetYaw * scale, -22, 22) : 0;
    const wantedPitch = active ? clamp(pitch + this.offsetPitch * scale, -14, 14) : 0;
    const alpha = 1 - Math.exp(-18 * dt);
    this.yaw += (wantedYaw - this.yaw) * alpha;
    this.pitch += (wantedPitch - this.pitch) * alpha;
    return { yaw: this.yaw, pitch: this.pitch };
  }
}
