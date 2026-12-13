import * as THREE from 'three';

// Bake world-space rotation deltas into the target's original local axes.
// Work on a disposable clone: loading a gesture must never pose the live avatar.
export function retargetHumanoidClip(character, source, clip, names, fps = 30, sourceRest = null) {
  const target = character.clone(true);
  const targets = new Map();
  target.traverse(node => { if (names[node.name]) targets.set(node.name, node); });
  source.updateMatrixWorld(true);
  target.updateMatrixWorld(true);
  const sourceBones = new Map();
  source.traverse(node => { if (node.isBone) sourceBones.set(node.name, node); });
  const pairs = [...targets].map(([name, bone]) => ({
    bone, source: sourceBones.get(names[name]),
    rest: bone.getWorldQuaternion(new THREE.Quaternion()),
    values: []
  })).filter(pair => pair.source);
  for (const pair of pairs) pair.sourceRestInverse = (sourceRest?.[pair.source.name]
    ? new THREE.Quaternion().fromArray(sourceRest[pair.source.name])
    : pair.source.getWorldQuaternion(new THREE.Quaternion())).invert();
  const mixer = new THREE.AnimationMixer(source);
  mixer.clipAction(clip).play();
  const times = [], frames = Math.max(2, Math.ceil(clip.duration * fps));
  const q = new THREE.Quaternion(), parent = new THREE.Quaternion();
  // Hierarchy traversal order is required: parents are posed before children.
  const byBone = new Map(pairs.map(pair => [pair.bone, pair]));
  for (let frame = 0; frame <= frames; frame++) {
    const time = Math.min(frame / frames * clip.duration, clip.duration - 1e-6);
    times.push(frame / frames * clip.duration);
    mixer.setTime(time);
    source.updateMatrixWorld(true);
    target.traverse(bone => {
      const pair = byBone.get(bone);
      if (!pair) return;
      pair.source.getWorldQuaternion(q).multiply(pair.sourceRestInverse).multiply(pair.rest);
      bone.parent.getWorldQuaternion(parent).invert();
      bone.quaternion.copy(parent.multiply(q)).normalize();
      bone.updateMatrixWorld(true);
      pair.values.push(...bone.quaternion.toArray());
    });
  }
  mixer.stopAllAction();
  mixer.uncacheRoot(source);
  return new THREE.AnimationClip(clip.name, clip.duration, pairs.map(pair =>
    new THREE.QuaternionKeyframeTrack('.bones[' + pair.bone.name + '].quaternion', times, pair.values)));
}
