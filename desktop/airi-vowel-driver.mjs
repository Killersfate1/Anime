// Adapted from Project AIRI, MIT. See third-party/airi-LICENSE.txt.
// packages/model-driver-lipsync/src/shared/wlipsync/vowel-driver.ts
const RAW_VISEMES = ['A', 'E', 'I', 'O', 'U', 'S'];
export const WLIP_SYNC_VOWELS = ['A', 'E', 'I', 'O', 'U'];
const RAW_TO_VOWEL = { A:'A', E:'E', I:'I', O:'O', S:'I', U:'U' };
function emptyVowelWeights() { return { A:0,E:0,I:0,O:0,U:0 }; }
export function createWLipSyncVowelDriver(now = () => performance.now()) {
  const smoothWeights = emptyVowelWeights();
  let lastActiveAt = 0;
  function reset() {
    for (const vowel of WLIP_SYNC_VOWELS) smoothWeights[vowel] = 0;
    lastActiveAt = 0;
  }
  function update(frame, deltaSeconds = 0.016) {
    const dt = Math.max(0, Math.min(.1, Number.isFinite(deltaSeconds) ? deltaSeconds : .016));
    const volume = Number.isFinite(frame.volume) ? Math.max(0, frame.volume) : 0;
    const amplitude = Math.min(volume * 0.9, 1) ** 0.7;
    const projected = emptyVowelWeights();
    for (const rawViseme of RAW_VISEMES) {
      const vowel = RAW_TO_VOWEL[rawViseme];
      const rawWeight = frame.weights?.[rawViseme];
      const weight = Number.isFinite(rawWeight) ? Math.max(0, Math.min(1, rawWeight)) : 0;
      projected[vowel] = Math.max(projected[vowel], weight * amplitude);
    }
    let winner = 'I', runner = 'E', winnerWeight = -Infinity, runnerWeight = -Infinity;
    for (const vowel of WLIP_SYNC_VOWELS) {
      const weight = projected[vowel];
      if (weight > winnerWeight) {
        runnerWeight = winnerWeight; runner = winner;
        winnerWeight = weight; winner = vowel;
      } else if (weight > runnerWeight) {
        runnerWeight = weight; runner = vowel;
      }
    }
    const currentTime = now();
    let silent = amplitude < 0.04 || winnerWeight < 0.05;
    if (!silent) lastActiveAt = currentTime;
    if (currentTime - lastActiveAt > 160) silent = true;
    const targetWeights = emptyVowelWeights();
    if (!silent) {
      targetWeights[winner] = Math.min(0.7, winnerWeight);
      targetWeights[runner] = Math.min(0.35, runnerWeight * 0.6);
    }
    const result = emptyVowelWeights();
    for (const vowel of WLIP_SYNC_VOWELS) {
      const from = smoothWeights[vowel], to = targetWeights[vowel];
      const rate = 1 - Math.exp(-(to > from ? 50 : 30) * dt);
      smoothWeights[vowel] = from + (to - from) * rate;
      result[vowel] = (smoothWeights[vowel] <= 0.01 ? 0 : smoothWeights[vowel]) * 0.7;
    }
    return result;
  }
  return { reset, update };
}
