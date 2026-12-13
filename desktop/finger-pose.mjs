import * as THREE from 'three';

const JOINTS = ['Proximal', 'Intermediate', 'Distal'];
const FINGERS = ['Index', 'Middle', 'Ring', 'Little'];
const BEND = [0.31, 0.45, 0.24];
const FINGER_WEIGHT = { Index: 0.8, Middle: 0.92, Ring: 1, Little: 1.08 };

// Find the palm side from the thumb, then bend each finger toward it in
// Mya's own rest axes. The source gestures still supply the changing pose.
export function createFingerCurlOffsets(humanoid, root) {
  const offsets = new Map();
  if (!humanoid?.getRawBoneNode || !root) return offsets;
  root.updateMatrixWorld(true);
  const position = bone => bone.getWorldPosition(new THREE.Vector3());
  for (const side of ['left', 'right']) {
    const hand = humanoid.getRawBoneNode(side + 'Hand');
    const thumb = humanoid.getRawBoneNode(side + 'ThumbProximal');
    const index = humanoid.getRawBoneNode(side + 'IndexProximal');
    const little = humanoid.getRawBoneNode(side + 'LittleProximal');
    const middle = humanoid.getRawBoneNode(side + 'MiddleProximal');
    if (!hand || !thumb || !index || !little || !middle) continue;
    const outward = position(middle).sub(position(hand)).normalize();
    const across = position(little).sub(position(index)).normalize();
    const towardThumb = position(thumb).sub(position(hand));
    const palm = new THREE.Vector3().crossVectors(outward, across).normalize();
    if (palm.dot(towardThumb) < 0) palm.negate();
    for (const finger of FINGERS) {
      const bones = JOINTS.map(joint => humanoid.getRawBoneNode(side + finger + joint));
      if (bones.some(bone => !bone)) continue;
      for (let i = 0; i < bones.length; i++) {
        const bone = bones[i];
        const next = bones[i + 1];
        const direction = next
          ? position(next).sub(position(bone)).normalize()
          : position(bone).sub(position(bones[i - 1])).normalize();
        const axis = new THREE.Vector3().crossVectors(direction, palm).normalize();
        if (axis.lengthSq() < 0.5) continue;
        axis.applyQuaternion(bone.getWorldQuaternion(new THREE.Quaternion()).invert());
        offsets.set(bone.name, new THREE.Quaternion().setFromAxisAngle(axis, BEND[i] * FINGER_WEIGHT[finger]));
      }
    }
  }
  return offsets;
}

export function curlFingerTracks(clip, offsets, strength = 1) {
  if (!offsets?.size || strength <= 0) return clip;
  const q = new THREE.Quaternion();
  const offset = new THREE.Quaternion();
  for (const track of clip.tracks) {
    const name = track.name.match(/^\.bones\[([^\]]+)\]\.quaternion$/)?.[1];
    const bend = offsets.get(name);
    if (!bend) continue;
    offset.identity().slerp(bend, Math.min(1, strength));
    for (let i = 0; i < track.values.length; i += 4) {
      q.fromArray(track.values, i).multiply(offset).normalize().toArray(track.values, i);
    }
  }
  return clip;
}
