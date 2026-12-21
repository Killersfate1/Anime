import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { VRMLoaderPlugin, VRMUtils } from '@pixiv/three-vrm';
import { MyaKawaiiAnimation } from './kawaii.mjs';
import { MyaProceduralMotion } from './procedural-motion.mjs';
import { MyaContinuousConversation } from './continuous-conversation.mjs';
import { SpeechSync, speechEmotion } from './speech-sync.mjs';
import { MyaVoicePlayer } from './neural-voice-playback.mjs';
import { nextSpeechSegment } from './speech-segmentation.mjs';
import { autoUprightAvatar, rotateAvatarManual } from './avatar-orientation.mjs';
import { MyaFace } from './face.mjs';
import { MotionCadence, easeSeat, smoothPose } from './desktop-motion.mjs';

const ui = (id) => document.getElementById(id);
const api = window.mya;
let desktopModeActive = false;
let desktopSpeechTimer = null;
let desktopSeat = null;
let desktopGround = null;
let seatCameraPending = false;
let seatRig = null;
let seatBlend=0, previousSeatAnchor=null, seatFrameSaved=false;
const motionCadence=new MotionCadence();
let roamingActive=false;
let walkTargetYaw=null;
let viewportWidth=0,viewportHeight=0;
let walking = false;
let walkPreparing = false;
let walkDirection = 1;
let walkBaseYaw = 0;
let walkCameraPending = false;
let airiVadReady=false;
const mic = new MyaContinuousConversation(api, {
  useAiriVad:()=>airiVadReady,
  getSilenceMs:()=>currentSettings.voicePauseMs??720,
  getPlaybackText:()=>!ui('mic-barge-in').checked?'':neuralVoicePlayer.audio&&!neuralVoicePlayer.audio.paused
    ?neuralVoicePlayer.spokenText||'':speechSession.active?speechSession.utterance?.text||'':'',
  onDetector:info=>{ui('mic-detector').textContent=info.mode+(info.reason?' · '+info.reason:'');},
  isPlaybackActive: () => !ui('mic-barge-in').checked && (neuralVoicePlayer.busy || speaking || speechSession.active),
  onLevel: level => {
    const db=20*Math.log10(Math.max(0.0001,level));
    ui('mic-level').value=Math.max(0,Math.min(100,(db+60)*100/60));
  },
  onCapture: capture => {
    ui('mic-device').textContent=capture?capture.device+' · '+capture.rate+' Hz · '+capture.mode:'No active microphone';
    if(!capture)ui('mic-detector').textContent='Speech detector idle';
  },
  onStatus: (status) => {
    const labels = {
      idle: 'Microphone OFF · Click Listen to start a local continuous conversation',
      requesting: 'Requesting microphone permission…',
      listening: 'MICROPHONE ON · Listening locally for your voice · Stop releases it',
      playback: 'MICROPHONE ON · Mya is speaking · Listening resumes automatically',
      hearing: 'MICROPHONE ON · Hearing you · Mya paused…',
      transcribing: 'MICROPHONE ON · Transcribing this turn locally…'
    };
    ui('mic-status').textContent = labels[status] || status;
    const active = status !== 'idle';
    ui('mic-status').classList.toggle('mic-active', active);
    ui('mic-toggle').textContent = status === 'requesting' ? 'Cancel microphone' : active ? '■ Stop listening' : '🎙 Listen';
    ui('mic-toggle').setAttribute('aria-pressed', active ? 'true' : 'false');
    ui('mic-toggle').disabled = false;
    if (status === 'idle') {
      neuralVoicePlayer.resumeAfterInput(); speechSession.resumeAfterInput();
    }
    if (status === 'hearing') {
      playMyaGesture('Waiting');
      face?.setEmotion('curious');
    } else if (status === 'transcribing') {
      playMyaGesture('Think');
      face?.setEmotion('curious');
    } else if (status === 'idle' && !speaking) {
      face?.setEmotion('neutral');
      playMyaGesture('Idle');
    }
  },
  onText: async (transcript, stillCurrent = () => true) => {
    if(!stillCurrent())return;
    ui('mic-status').textContent = 'Heard: ' + transcript.slice(0, 110) + ' · sending to Mya…';
    await interruptMya();
    if (!stillCurrent()) return;
    await sendMessage(transcript, true);
    if (mic.state === 'listening') ui('mic-status').textContent = 'MICROPHONE ON · Listening locally for your next turn';
  },
  onSpeechStart: () => { neuralVoicePlayer.pauseForInput(); speechSession.pauseForInput(); },
  onSpeechRejected: () => { neuralVoicePlayer.resumeAfterInput(); speechSession.resumeAfterInput(); },
  onError: error => {
    const detail = 'Microphone/recognition: ' + (error?.message || String(error));
    toast(detail);
    // Keep
    // the actual failure visible after that status update, not just in a
    // four-second toast.
    queueMicrotask(() => { ui('mic-status').textContent = detail; });
  }
});
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(34, 1, 0.01, 1000);
const renderer = new THREE.WebGLRenderer({
  canvas: ui('avatar-canvas'), alpha: true, antialias: true, powerPreference: 'default'
});
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.setClearColor(0x000000, 0);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 0.78;
// Use neutral light to preserve the imported VRM's original skin and clothing.
// Do not substitute textures or destructively change the MToon materials.
scene.add(new THREE.HemisphereLight(0xffffff, 0x615d66, 0.57));
const keyLight = new THREE.DirectionalLight(0xffffff, 0.72);
keyLight.position.set(2.0, 4.5, 3.5);
scene.add(keyLight);
const fillLight = new THREE.DirectionalLight(0xece8f1, 0.18);
fillLight.position.set(-3.5, 1.4, -3.0);
scene.add(fillLight);

let character = null;
let activeVRM = null;
let vrmBaseYaw = 0;
let avatarBaseQuaternion = new THREE.Quaternion();
let manualAvatarFlip = false;
let avatarOrientationStatus = '';
let cameraReframeAt = 0;
let kawaii = null;
let procedural = null;
let preferProcedural = false;
let movementCheck = null;
const compatibilityMaterials = new Map();
let compatibilityMode = false;
function originalColorTexture(material) {
  return material?.map || material?.baseColorTexture || material?.shadeMultiplyTexture ||
    material?.uniforms?.map?.value || material?.uniforms?.mainTexture?.value ||
    material?.uniforms?.baseColorTexture?.value || material?.uniforms?.shadeMultiplyTexture?.value || null;
}
function setTextureCompatibility(enabled) {
  if (!character) return false;
  if (!enabled) {
    for (const [mesh, item] of compatibilityMaterials) {
      mesh.material = item.original;
      for (const material of item.generated) material.dispose();
    }
    compatibilityMaterials.clear();
    compatibilityMode = false;
    ui('texture-compat').textContent = 'Try texture compatibility mode';
    return true;
  }
  let replaced = 0;
  character.traverse(mesh => {
    if (!mesh.isMesh) return;
    const original = mesh.material;
    const materials = Array.isArray(original) ? original : [original];
    const generated = [];
    const replacements = materials.map(material => {
      // Reuse the original character's decoded color texture, never a
      // generated substitute. MToon uses shadeMultiplyTexture in some versions.
      const texture = originalColorTexture(material);
      if (!texture?.isTexture) return material;
      const simple = new THREE.MeshBasicMaterial({
        name: 'MyaTextureCompatibility',
        map: texture,
        color: 0xffffff,
        transparent: !!material.transparent,
        opacity: typeof material.opacity === 'number' ? material.opacity : 1,
        alphaTest: material.alphaTest || 0,
        side: material.side ?? THREE.FrontSide,
        depthWrite: material.depthWrite !== false,
        toneMapped: false
      });
      generated.push(simple);
      replaced++;
      return simple;
    });
    if (generated.length) {
      compatibilityMaterials.set(mesh, { original, generated });
      mesh.material = Array.isArray(original) ? replacements : replacements[0];
    }
  });
  if (!replaced) {
    ui('material-diagnostics').textContent +=
      ' · No decoded texture maps available for compatibility mode';
    compatibilityMode = false;
    return false;
  }
  compatibilityMode = true;
  ui('texture-compat').textContent = 'Restore original shaders';
  ui('material-diagnostics').textContent +=
    ' · Basic textured fallback ACTIVE for ' + replaced + ' materials (temporary)';
  return true;
}
function inspectAvatarMaterials(gltf) {
  const materials = new Set();
  let meshes = 0, textured = 0, whiteMaterials = 0;
  gltf.scene.traverse(obj => {
    if (!obj.isMesh) return;
    meshes++;
    const list = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (const mat of list) {
      if (!mat || materials.has(mat)) continue;
      materials.add(mat);
      if (originalColorTexture(mat) || mat.emissiveMap) textured++;
      if (mat.color?.r > 0.95 && mat.color.g > 0.95 && mat.color.b > 0.95) whiteMaterials++;
    }
  });
  const images = gltf.parser?.json?.images?.length ?? 'unknown';
  const maps = gltf.parser?.json?.textures?.length ?? 'unknown';
  ui('material-diagnostics').textContent =
    'Meshes: ' + meshes + ' · Materials: ' + materials.size +
    ' · Material texture maps: ' + textured +
    ' · Embedded images: ' + images + ' · glTF textures: ' + maps +
    ' · White base-color materials: ' + whiteMaterials +
    (textured === 0 && images !== 0 && images !== 'unknown'
      ? ' · WARNING: images exist but no active texture maps were detected'
      : '') +
    (Number(images) === 0 && Number(maps) === 0
      ? ' · No embedded textures found: re-export the VRM with its images to recover colors'
      : '');
}
function reportMotionStatus() {
  const fallback = procedural?.status;
  ui('animation-diagnostics').textContent =
    'Kawaii: ' + (kawaii?.ready ? 'loaded' : 'not ready') +
    ' · Backup motion: ' + (fallback?.animated ? 'available' : 'no compatible bones') +
    ' · Active: ' + (preferProcedural || !kawaii?.ready ? 'backup' : 'Kawaii') +
    (kawaii?.failed?.length ? ' · Retarget warnings: ' + kawaii.failed.slice(-2).join(' / ') : '');
}
// Post-process the visible humanoid leg chains, leaving Kawaii upper-body
// animation and VRM expressions active. This is a procedural seated preview.
// Reuse the same quaternions and vectors every frame; don't repeatedly
// allocate and traverse the entire leg subtree during a seated idle.
const seatScratch={
  origin:new THREE.Vector3(), direction:new THREE.Vector3(), target:new THREE.Vector3(),
  up:new THREE.Vector3(0,1,0), delta:new THREE.Quaternion(), world:new THREE.Quaternion(),
  parent:new THREE.Quaternion(), hips:new THREE.Vector3(), ground:new THREE.Vector3(),
  point:new THREE.Vector3(), cameraPoint:new THREE.Vector3(), projected:new THREE.Vector3(),
  cameraUp:new THREE.Vector3()
};
function resolveSeatRig() {
  const names = ['hips','leftUpperLeg','leftLowerLeg','leftFoot','rightUpperLeg','rightLowerLeg','rightFoot'];
  const result = Object.fromEntries(names.map(name=>[name,activeVRM?.humanoid?.getRawBoneNode?.(name)]));
  if (names.some(name=>!result[name])) return null;
  result.base = names.slice(1).map(name=>[result[name],result[name].quaternion.clone()]);
  return result;
}
function restoreSeatFrame(){
  if(seatFrameSaved&&seatRig)for(const [bone,rotation] of seatRig.base)bone.quaternion.copy(rotation);
  seatFrameSaved=false;
}
function restoreSeatRig() {
  restoreSeatFrame();seatRig=null;seatBlend=0;previousSeatAnchor=null;
}
function aimLegBone(bone, child, target, blend=1) {
  const w=seatScratch;
  // getWorldPosition/Quaternion refresh ancestors as needed; no reason
  // to update toes, meshes or the whole subtree for each correction.
  const direction=child.getWorldPosition(w.direction).sub(bone.getWorldPosition(w.origin));
  if (direction.lengthSq()<1e-8) return;
  w.delta.setFromUnitVectors(direction.normalize(),target.normalize());
  bone.getWorldQuaternion(w.world).premultiply(w.delta);
  if(bone.parent)bone.parent.getWorldQuaternion(w.parent);else w.parent.identity();
  bone.quaternion.slerp(w.parent.invert().multiply(w.world),blend);
}
function applyDesktopSeat(delta,now) {
  if(!character)return;
  if(desktopSeat)previousSeatAnchor=desktopSeat.anchor;
  const previous=seatBlend;
  seatBlend=easeSeat(seatBlend,!!desktopSeat,delta);
  if(!seatBlend){
    if(previous&&desktopGround)walkCameraPending=true;
    seatRig=null;previousSeatAnchor=null;return;
  }
  if(!seatRig)seatRig=resolveSeatRig();
  if(!seatRig){
    if(seatCameraPending){seatCameraPending=false;toast('Seated pose requires a VRM humanoid with mapped legs.');}
    return;
  }
  // Snapshot mixer-authored rotations into reusable storage, then restore
  // them before the next animation update so the seat never accumulates.
  for(const [bone,rotation] of seatRig.base)rotation.copy(bone.quaternion);
  seatFrameSaved=true;
  const blend=smoothPose(seatBlend),w=seatScratch;
  for(const side of ['left','right']){
    // Knees follow the character's heading while she turns to face us.
    w.target.set(side==='left'?0.09:-0.09,-0.08,1).applyAxisAngle(w.up,characterYaw);
    aimLegBone(seatRig[side+'UpperLeg'],seatRig[side+'LowerLeg'],w.target,blend);
    const swing=Math.sin(now/850+(side==='left'?0:Math.PI))*(desktopSeat?.roaming?0.07:0.035);
    w.target.set(0,-1,0.08+swing).applyAxisAngle(w.up,characterYaw);
    aimLegBone(seatRig[side+'LowerLeg'],seatRig[side+'Foot'],w.target,blend);
  }
  seatRig.hips.getWorldPosition(w.hips);
  w.ground.set(modelCenter.x,walkGroundY,modelCenter.z);
  w.point.copy(w.ground).lerp(w.hips,blend);
  const anchor=desktopGround?.anchor??previousSeatAnchor;
  // Ground and seated hip share one physical taskbar edge. Smoothstep
  // controls the entire descent/ascent, including the last frame.
  alignToDesktopSurface(w.point,anchor,desktopGround?1:1-Math.exp(-delta*14));
  seatCameraPending=false;
}
function alignToDesktopSurface(point,anchor,amount=1){
  if(!Number.isFinite(anchor))return;
  const w=seatScratch;
  camera.updateMatrixWorld(true);
  const depth=-w.cameraPoint.copy(point).applyMatrix4(camera.matrixWorldInverse).z;
  const projected=w.projected.copy(point).project(camera);
  if(depth>0&&Number.isFinite(projected.y)){
    const offset=(projected.y-(1-2*anchor))*depth*Math.tan(THREE.MathUtils.degToRad(camera.fov/2));
    if(Math.abs(offset)<1e-6)return;
    camera.position.addScaledVector(w.cameraUp.set(0,1,0).applyQuaternion(camera.quaternion),offset*amount);
    camera.updateMatrixWorld(true);
  }
}
export function playMyaGesture(name) {
  if ((walking || walkPreparing) && !kawaii?.layered) return true;
  if (!preferProcedural && kawaii?.ready) {
    if((roamingActive||desktopSeat)&&!kawaii.actions.has(name==='Idle'?kawaii.idleState:name))return false;
    if(kawaii.play(name))return true;
  }
  return procedural?.play(name) || false;
}
let face = null;
let nextIdleMoment = 0;
let previousAnimationTime = 0;
let head = null;
let eyeBones = [];
let chest = null;
let baseHead = null;
let baseEyes = [];
let baseChest = null;
let modelCenter = new THREE.Vector3();
let walkGroundY = 0;
let viewportDistance = 3;
let characterYaw = 0;
let speaking = false;
let nextTalkMoment = 0;
let selectedTab = 'chat';
let observing = false;
let observationTimer = null;
let observationBusy = false;
let currentSettings = {};
let animationFrame = 0;
let viewportPixelRatio=0;
const loader = new GLTFLoader();
// Mya animates the original (raw) humanoid skeleton with Kawaii FBX and
// procedural gestures. three-vrm normally copies normalized rest poses onto
// raw bones on vrm.update(), undoing that animation and leaving an A-pose.
// Disable that copy while retaining VRM expressions, physics and constraints.
loader.register(parser => new VRMLoaderPlugin(parser, { autoUpdateHumanBones: false }));
let emotionGestureTimeout = null;

const speechSession = new SpeechSync({
  onStart: ({ emotion }) => {
    speaking = true;
    ui('stop-answer').disabled = false;
    ui('state').textContent = 'Speaking';
    face?.setTalking(true);
    face?.setEmotion(emotion);
    if (emotionGestureTimeout) clearTimeout(emotionGestureTimeout);
    const gesture = {
      happy: 'Cheer', surprised: 'Surprised', concerned: 'Concerned',
      playful: 'Laugh', curious: 'Think', shy: 'Shy'
    }[emotion];
    if (gesture && playMyaGesture(gesture)) {
      emotionGestureTimeout = setTimeout(() => {
        emotionGestureTimeout = null;
        if (speaking) playMyaGesture('Talk');
      }, 850);
    } else playMyaGesture('Talk');
    nextIdleMoment = performance.now() + 16000;
    nextTalkMoment = performance.now() + 6500;
  },
  onBoundary: ({ viseme, strength }) => face?.setViseme(viseme, strength),
  onEnd: () => {
    if (emotionGestureTimeout) clearTimeout(emotionGestureTimeout);
    emotionGestureTimeout = null;
    speaking = false;
    nextTalkMoment = 0;
    ui('stop-answer').disabled = !activeChatRequest;
    face?.setTalking(false);
    face?.setEmotion('neutral');
    playMyaGesture('Idle');
    ui('state').textContent = 'Ready';
  },
  onError: error => toast(error)
});
const neuralVoicePlayer = new MyaVoicePlayer(api, {
  onStart: () => speechSession.onStart({emotion: speechEmotion(neuralVoicePlayer.spokenText), text:neuralVoicePlayer.spokenText}),
  onEnd: () => { speechSession.onEnd(); void refreshNeuralVoice(); },
  onError: error => {
    ui('neural-voice-status').textContent = 'Neural voice playback failed: ' + error;
    toast('Neural voice: ' + error);
  },
  onLevel: level => face?.setViseme('open', level),
  onVowels: weights => face?.setVowelWeights(weights)
});
function faceSettings() {
  return {
    enabled: !!currentSettings.mouthEnabled,
    faceBack: !!currentSettings.mouthFaceBack,
    x: currentSettings.mouthX,
    y: currentSettings.mouthY,
    z: currentSettings.mouthZ,
    width: currentSettings.mouthWidth,
    height: currentSettings.mouthHeight
  };
}
function faceDiagnostics() {
  const info = face?.getDiagnostics();
  ui('face-diagnostics').textContent = !info ? 'Import Mya\'s GLB to inspect facial controls.' :
    (info.vrmVersion !== null ? 'VRM v' + info.vrmVersion + ' · Native expressions: ' +
      info.vrmExpressions.length : 'GLB facial morphs: ' + Object.keys(info.morphChannels).length) +
    ' · Jaw: ' + (info.hasJaw ? 'yes' : 'no') +
    ' · Head: ' + (info.hasHead ? 'yes' : 'no') +
    ' · Blink: ' + (info.naturalBlink ? 'supported' : 'unavailable') +
    ' · Eye gaze: ' + (info.nativeGaze ? (currentSettings.naturalEyeMovement !== false ? 'ON' : 'OFF') : 'unavailable') +
    ' · AIRI lips: ' + (info.airiLipSyncSupported ? (currentSettings.airiLipSync !== false ? 'enabled for neural voice' : 'OFF') : 'unavailable') +
    ' · Overlay: ' + (info.fallbackEnabled ? 'ON (approximate)' : 'OFF');
}


function toast(message) {
  ui('toast').textContent = String(message).slice(0, 260);
  ui('toast').classList.remove('hidden');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => ui('toast').classList.add('hidden'), 4500);
}
function showTab(tab) {
  selectedTab = tab;
  for (const button of document.querySelectorAll('[data-tab]'))
    button.classList.toggle('active', button.dataset.tab === tab);
  for (const name of ['chat', 'screen', 'settings'])
    ui('tab-' + name).classList.toggle('hidden', name !== tab);
}
function message(text, kind = 'mya') {
  const item = document.createElement('p');
  item.className = kind === 'user' ? 'user-message' : 'mya-message';
  item.textContent = text;
  ui('conversation').appendChild(item);
  ui('conversation').scrollTop = ui('conversation').scrollHeight;
  return item;
}
function moveToRest() {
  if (!character) return;
  rotateAvatarManual(character,avatarBaseQuaternion,manualAvatarFlip,characterYaw);
  character.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(character, true);
  const size = box.getSize(new THREE.Vector3());
  modelCenter = box.getCenter(new THREE.Vector3());
  if (!walking && !desktopSeat && !desktopGround && seatBlend===0) walkGroundY=box.min.y;
  const fov = THREE.MathUtils.degToRad(camera.fov);
  viewportDistance = Math.max(0.5, 1.20 * Math.max(size.y, size.x / camera.aspect) / (2 * Math.tan(fov / 2)) + size.z / 2);
  camera.position.set(modelCenter.x, modelCenter.y + size.y * 0.04, modelCenter.z + viewportDistance);
  camera.lookAt(modelCenter);
  camera.near = Math.max(0.01, viewportDistance / 100);
  camera.far = viewportDistance * 15;
  camera.updateProjectionMatrix();
}
// Read-only diagnostics used by the real-renderer regression harness.
export function avatarSnapshot({preciseBounds = false} = {}) {
  if (!character) return null;
  character.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(character,preciseBounds);
  const bones = {};
  let morphPeak=0,activeMorphs=0;
  character.traverse(node=>{for(const value of node.morphTargetInfluences||[]){morphPeak=Math.max(morphPeak,value);if(value>0.01)activeMorphs++;}});
  for (const name of ['hips','head','leftHand','rightHand','leftFoot','rightFoot']) {
    const bone = activeVRM?.humanoid.getRawBoneNode(name);
    if (bone) bones[name]={position:bone.getWorldPosition(new THREE.Vector3()).toArray(),rotation:bone.quaternion.toArray()};
  }
  return {bounds:[box.min.toArray(),box.max.toArray()],camera:camera.position.toArray(),center:modelCenter.toArray(),bones,
    animation:kawaii?.state,animationTime:kawaii?.activeAction?.time,baseAnimation:kawaii?.baseState,baseTime:kawaii?.baseAction?.time,failures:kawaii?.failed,morphPeak,activeMorphs,
    audioPlaying:!!neuralVoicePlayer.audio && !neuralVoicePlayer.audio.paused,micState:mic.state,
    liveMicrophoneTracks:mic.stream?.getAudioTracks().filter(track=>track.readyState==='live').length||0,
    expressions:activeVRM?.expressionManager?.expressions.map(e=>[e.expressionName,e.weight])};
}
function applyAvatar(gltf) {
  restoreSeatRig();
  seatCameraPending=!!desktopSeat;
  speechSession.cancel();
  if (compatibilityMode) setTextureCompatibility(false);
  if (face) { face.dispose(); face = null; }
  if (kawaii) { kawaii.dispose(); kawaii = null; }
  if (procedural) { procedural.dispose(); procedural = null; }
  if (character) {
    scene.remove(character);
    character.traverse(object => {
      object.geometry?.dispose?.();
      const materials = Array.isArray(object.material) ? object.material :
        object.material ? [object.material] : [];
      for (const material of materials) material.dispose?.();
    });
  }
  if (walking || walkPreparing || roamingActive) void api.stopDesktopWalk();
  walking=false;
  walkPreparing=false;
  activeVRM = gltf.userData?.vrm || null;
  // The mixer and procedural fallback own RAW humanoid bones. Prevent the
  // normalized humanoid updater from resetting them every frame.
  if (activeVRM?.humanoid) activeVRM.humanoid.autoUpdateHumanBones=false;
  if (activeVRM?.meta?.metaVersion === '0') VRMUtils.rotateVRM0(activeVRM);
  character = activeVRM?.scene || gltf.scene;
  scene.add(character);
  const orientation = autoUprightAvatar(character,activeVRM);
  // VRMUtils already applies the VRM0 forward-axis convention. A head's
  // local axis is not a reliable facing direction for arbitrary rigs.
  avatarOrientationStatus=orientation.corrected
    ? 'Auto-corrected imported avatar orientation'
    : orientation.available?'Upright humanoid pose detected':'Orientation not measurable · use Flip 180° if needed';
  manualAvatarFlip=false;
  avatarBaseQuaternion.copy(character.quaternion);
  vrmBaseYaw = 0;
  face = new MyaFace(character, faceSettings(), activeVRM);
  neuralVoicePlayer.setLipSyncEnabled(currentSettings.airiLipSync !== false && face.supportsAiriLipSync());
  faceDiagnostics();
  inspectAvatarMaterials(gltf);
  // Preserve the uploaded material assignments and mesh hierarchy.
  character.traverse((node) => {
    if (node.isMesh) { node.frustumCulled = false; }
  });
  head = null;
  chest = null;
  eyeBones = [];
  character.traverse((node) => {
    const name = node.name.toLowerCase();
    if (!head && /^head(_|$)/i.test(name)) head = node;
    if (!chest && /^chest(_|$)/i.test(name)) chest = node;
    if (/^eye\.[lr]_/i.test(name)) eyeBones.push(node);
  });
  baseHead = head?.quaternion.clone() || null;
  baseChest = chest?.quaternion.clone() || null;
  baseEyes = eyeBones.map(node => node.quaternion.clone());
  characterYaw = vrmBaseYaw;
  moveToRest();
  // Spring bones settle after loading; reframe once without rotating the rig.
  cameraReframeAt=performance.now()+1500;
  ui('avatar-flip').title = avatarOrientationStatus + ' · Flip 180° manually';
  ui('avatar-empty').classList.add('hidden');
  ui('avatar-status').textContent = activeVRM
    ? 'Mya · VRM ' + (activeVRM.meta?.metaVersion || '') + ' · Kawaii loading…'
    : head ? 'Mya · GLB · Kawaii loading…' : 'Mya · GLB loaded (rig check required)';
  procedural = new MyaProceduralMotion(character, activeVRM);
  movementCheck = null;
  kawaii = new MyaKawaiiAnimation(character, activeVRM);
  reportMotionStatus();
  nextIdleMoment = performance.now() + 12000;
  const loadingController = kawaii;
  kawaii.loadAll(api, text => {
    if (kawaii === loadingController) ui('avatar-status').textContent = text;
  }).then(ok => {
    if (kawaii !== loadingController) return;
    if (ok) { kawaii.update(0.016); moveToRest(); }
    reportMotionStatus();
    if (ok && procedural?.status.animated) {
      const joints = Object.values(procedural.bones || {});
      movementCheck = {
        began: performance.now(),
        joints,
        initial: joints.map(bone => bone.quaternion.clone()),
        maxAngle: 0
      };
    }
    if (!ok) {
      ui('avatar-status').textContent = procedural?.status.animated
        ? 'Backup idle motion active · Kawaii retarget needs calibration'
        : 'No compatible humanoid animation bones · inspect the VRM rig';
      toast('Mya is using basic fallback movement. Kawaii FBX retarget still needs fixing.');
    } else if (kawaii.failed.length) {
      console.warn('Mya Kawaii retarget warnings:', kawaii.failed);
      toast(kawaii.failed.length + ' Kawaii clips need calibration; check the Console.');
    }
  }).catch(error => {
    if (kawaii === loadingController)
      ui('avatar-status').textContent = 'Fallback movement active · ' + error.message;
  });
}
async function loadModel() {
  try {
    const data = await api.loadModel();
    if (!data) {
      ui('avatar-empty').classList.remove('hidden');
      ui('avatar-status').textContent = 'Import GLB or VRM';
      return;
    }
    // IPC sends binary bytes directly. Avoid multi-megabyte base64 strings,
    // atob() allocations and a second expensive byte-by-byte copy.
    const payload = data.bytes;
    const binary = payload instanceof ArrayBuffer ? payload :
      ArrayBuffer.isView(payload) ?
        payload.buffer.slice(payload.byteOffset, payload.byteOffset + payload.byteLength) :
        null;
    if (!binary) throw new Error('The avatar importer returned no GLB/VRM binary data');
    loader.parse(binary, '', gltf => {
      if (data.vrmVersion && !gltf.userData?.vrm) {
        toast('VRM metadata was found, but the VRM loader could not initialize this character.');
        return;
      }
      applyAvatar(gltf);
    }, error => toast('Character load failed: ' + error.message));
  } catch (error) { toast('Avatar read failed: ' + error.message); }
}
function frame(t) {
  animationFrame = requestAnimationFrame(frame);
  if (!motionCadence.due(t,currentSettings.economyMode===true)) return;
  if(character && cameraReframeAt && t>=cameraReframeAt) {
    cameraReframeAt=0;
    // Frame once after spring bones settle; never reinterpret an animated
    // pose as an upside-down import or change the character's orientation.
    if(!desktopGround&&!desktopSeat)moveToRest();
    if(desktopGround&&!desktopSeat)walkCameraPending=true;
    if(desktopSeat)seatCameraPending=true;
  }
  const motionDelta = previousAnimationTime ? Math.min((t - previousAnimationTime) / 1000, 0.1) : 0.016;
  const delta=Math.min(motionDelta,0.05);
  previousAnimationTime = t;
  // Raw-bone animation is enabled in the loader. Apply the pose before VRM
  // spring physics so hair follows this frame's head and body movements.
  restoreSeatFrame();
  if(character&&walkTargetYaw!==null){
    const diff=Math.atan2(Math.sin(walkTargetYaw-characterYaw),Math.cos(walkTargetYaw-characterYaw));
    characterYaw+=diff*(1-Math.exp(-motionDelta*12));
    if(Math.abs(diff)<0.005){characterYaw=walkTargetYaw;walkTargetYaw=null;}
    rotateAvatarManual(character,avatarBaseQuaternion,manualAvatarFlip,characterYaw,false);
  }
  // Sample the current speech waveform before updating facial expressions.
  neuralVoicePlayer.update(delta);
  face?.update(delta);
  const useKawaii = (walking || !preferProcedural) && kawaii?.ready;
  if (useKawaii) {
    kawaii.update(delta);
    if (movementCheck) {
      let moved = 0;
      movementCheck.joints.forEach((bone, index) => {
        moved = Math.max(moved, bone.quaternion.angleTo(movementCheck.initial[index]));
      });
      movementCheck.maxAngle = Math.max(movementCheck.maxAngle, moved);
      if (t - movementCheck.began > 5000) {
        if (movementCheck.maxAngle < 0.005) {
          preferProcedural = true;
          ui('force-procedural').checked = true;
          kawaii.mixer.stopAllAction();
          procedural?.play('Idle');
          ui('avatar-status').textContent = 'Mya moving with fallback · Kawaii retarget did not animate bones';
          reportMotionStatus();
        }
        movementCheck = null;
      }
    }
  } else procedural?.update(delta);
  if (speaking && t > nextTalkMoment && (walking || !preferProcedural) && kawaii?.ready) {
    const gesture=kawaii.state === 'TalkAlt' ? 'Talk' : 'TalkAlt';
    if(!(roamingActive||desktopSeat)||kawaii.actions.has(gesture))playMyaGesture(gesture);
    nextTalkMoment = t + 7000 + Math.random() * 3000;
  }
  if ((!walking || kawaii?.layered) && !walkPreparing && !speaking && t > nextIdleMoment) {
    let choices = desktopSeat?['LookAround','LookAtHands','Waiting']:['LookAround', 'LookAtHands', 'LeanForward', 'HandOnHip', 'Waiting', 'Stretch'];
    // Do not decode/retarget a new FBX in the middle of moving or sitting.
    // Cached gestures, facial animation and speech remain available.
    if((roamingActive||desktopSeat)&&useKawaii)choices=choices.filter(name=>kawaii.actions.has(name));
    if(choices.length)playMyaGesture(choices[Math.floor(Math.random() * choices.length)]);
    nextIdleMoment = t + 9000 + Math.random() * 6000;
  }
  // The fallback maintains coherent idle motion when Kawaii retarget is
  // missing. Do not apply separate GLB bone oscillations on top of it.
  applyDesktopSeat(motionDelta,t);
  if ((walking||desktopGround) && !desktopSeat && seatBlend===0 && walkCameraPending) alignWalkingFeet();
  face?.updateGaze(camera, motionDelta, {
    enabled: currentSettings.naturalEyeMovement !== false,
    walking: walking || walkPreparing,
    focused: speaking || mic.state === 'hearing' || mic.state === 'transcribing'
  });
  activeVRM?.update(delta);
  renderer.render(scene, camera);
}
function resize() {
  const rect = ui('avatar-stage').getBoundingClientRect();
  const width = Math.max(1, Math.floor(rect.width));
  const height = Math.max(1, Math.floor(rect.height));
  // A high-DPI transparent overlay is unusually expensive on Windows.
  // Desktop mode does not need a full 2x render buffer for a small avatar.
  const pixelRatio=Math.min(window.devicePixelRatio||1,desktopModeActive?1.25:2);
  if(width===viewportWidth&&height===viewportHeight&&pixelRatio===viewportPixelRatio)return false;
  const geometryChanged=width!==viewportWidth||height!==viewportHeight;
  viewportWidth=width;viewportHeight=height;
  if(pixelRatio!==viewportPixelRatio){viewportPixelRatio=pixelRatio;renderer.setPixelRatio(pixelRatio);}
  camera.aspect = width / height;
  camera.updateProjectionMatrix();
  renderer.setSize(width, height, false);
  if (geometryChanged&&character&&seatBlend===0) moveToRest();
  if (desktopSeat) seatCameraPending=true;
  if (walking||desktopGround) walkCameraPending=true;
  return geometryChanged;
}
new ResizeObserver(resize).observe(ui('avatar-stage'));
resize();
requestAnimationFrame(frame);

let saySerial=0;
async function say(text) {
  const serial=++saySerial;
  if (desktopModeActive && typeof text === 'string' && text.trim()) {
    const bubble = ui('desktop-speech');
    bubble.textContent = text.length > 240 ? text.slice(0, 237) + '…' : text;
    bubble.classList.remove('hidden');
    clearTimeout(desktopSpeechTimer);
    desktopSpeechTimer = setTimeout(() => bubble.classList.add('hidden'), 10000);
  }
  neuralVoicePlayer.cancel();
  speechSession.cancel();
  if (!currentSettings.voiceEnabled || currentSettings.quietMode) return;
  if (currentSettings.voiceMode !== 'system') {
    try {
      let status = await api.neuralVoiceStatus();
      if(serial!==saySerial||currentSettings.quietMode||!currentSettings.voiceEnabled)return;
      if (!status.ready && status.installed) {
        ui('neural-voice-status').textContent = 'Loading installed neural voice offline…';
        status = await api.loadNeuralVoice();
      }
      if(serial!==saySerial||currentSettings.quietMode||!currentSettings.voiceEnabled)return;
      if (status.ready) {
        neuralVoicePlayer.spokenText = text;
        neuralVoicePlayer.useStreamingSynthesis=currentSettings.voiceMode==='qwen';
        void neuralVoicePlayer.speak(text);
        if(mic.turn||mic.state==='transcribing')neuralVoicePlayer.pauseForInput();
        return;
      }
      if (status.error || status.lastError)
        ui('neural-voice-status').textContent = 'Voice error: ' + (status.error || status.lastError);
    } catch (error) {
      ui('neural-voice-status').textContent = 'Voice error: ' + (error?.message || error);
    }
    if(serial!==saySerial||currentSettings.quietMode||!currentSettings.voiceEnabled)return;
    toast('Using Windows speech fallback; check voice status in Settings.');
  }
  if (!speechSession.speak(text, { enabled:true })) {
    speaking = false;
    face?.setTalking(false);
    playMyaGesture('Idle');
  }else if(mic.turn||mic.state==='transcribing')speechSession.pauseForInput();
}
function showResearch(result) {
  const holder = ui('research-output');
  holder.replaceChildren();
  holder.classList.add('hidden');
  if (!result) return;
  if (!result.searched) {
    if (result.reason) {
      const info = document.createElement('p');
      info.textContent = 'Search was not completed: ' + result.reason;
      holder.append(info);
      holder.classList.remove('hidden');
    }
    return;
  }
  const title = document.createElement('strong');
  title.textContent = 'Mya searched ' + result.provider + ': ' + result.query;
  holder.append(title);
  for (const [index, source] of (result.sources || []).entries()) {
    const item = document.createElement('button');
    item.className = 'research-source';
    item.textContent = '[' + (index + 1) + '] ' + source.title;
    item.title = source.url;
    item.addEventListener('click', async () => {
      const opened = await api.openResearchSource(source.url);
      if (!opened?.ok) toast('Could not open this source');
    });
    holder.append(item);
  }
  if (!result.sources?.length) {
    const none = document.createElement('p');
    none.textContent = 'No reliable results returned from this search provider.';
    holder.append(none);
  }
  holder.classList.remove('hidden');
}
let activeChatRequest = null;
let chatSerial = 0;
api.onChatDelta(payload => {
  if (!activeChatRequest || payload?.requestId !== activeChatRequest.id ||
      typeof payload.delta !== 'string') return;
  const item = activeChatRequest.bubble;
  item.textContent = (item.textContent === '…' ? '' : item.textContent) + payload.delta;
  if (activeChatRequest.voiceStreaming) {
    activeChatRequest.voiceBuffer += payload.delta;
    let segment;
    while ((segment=nextSpeechSegment(activeChatRequest.voiceBuffer,!activeChatRequest.voiceSent))) {
      activeChatRequest.voiceSent=true;
      activeChatRequest.voiceBuffer = activeChatRequest.voiceBuffer.slice(segment.length);
      neuralVoicePlayer.append(segment);
    }
  }
  ui('conversation').scrollTop = ui('conversation').scrollHeight;
});
async function beginStreamingVoice(request) {
  if (!currentSettings.voiceEnabled || currentSettings.quietMode || currentSettings.voiceMode === 'system') return false;
  try {
    const status = await api.neuralVoiceStatus();
    if (!status.ready && !status.installed) return false;
    if (request.cancelled) return false;
    neuralVoicePlayer.useStreamingSynthesis=currentSettings.voiceMode==='qwen';
    neuralVoicePlayer.beginStream();
    if(mic.turn||mic.state==='transcribing')neuralVoicePlayer.pauseForInput();
    // The synthesis IPC loads its model if needed. Start the language model now
    // so its first words and voice warmup can happen at the same time.
    if (!status.ready) void api.loadNeuralVoice().catch(error => {
      ui('neural-voice-status').textContent = 'Voice error: ' + (error?.message || error);
    });
    return true;
  } catch { return false; }
}
async function interruptMya() {
  ++saySerial;
  neuralVoicePlayer.cancel();
  speechSession.cancel();
  const request=activeChatRequest;
  if (request) {
    request.cancelled = true;
    api.cancelLocalChat();
    await request.done.catch(() => {});
  }
  playMyaGesture('Idle');
  ui('stop-answer').disabled = !activeChatRequest;
}
async function sendMessage(textOverride = null, localOnly = false) {
  if (activeChatRequest) return false;
  const input = ui('chat-input');
  const text = typeof textOverride === 'string' ? textOverride.trim() : input.value.trim();
  if (!text) return;
  ++saySerial;
  const requestId = 'mya-' + ++chatSerial;
  if(typeof textOverride!=='string')input.value = '';
  message(text, 'user');
  showResearch(null);
  const bubble = message('…');
  let complete;
  const request = { id: requestId, bubble, done:new Promise(resolve => { complete = resolve; }), voiceStreaming:false, voiceBuffer:'' };
  activeChatRequest = request;
  ui('state').textContent = currentSettings.webEnabled && !localOnly ? 'Thinking · research allowed' : 'Thinking locally';
  playMyaGesture('Think');
  ui('send').disabled = true;
  ui('stop-answer').disabled = false;
  try {
    request.voiceStreaming = await beginStreamingVoice(request);
    if (request.cancelled) { bubble.textContent = 'Response stopped.'; return; }
    const result = await api.askLocalAI(text, requestId, localOnly);
    if (result.canceled || request.cancelled) {
      neuralVoicePlayer.cancel();
      bubble.textContent = bubble.textContent === '…' ? 'Response stopped.' :
        bubble.textContent + ' (stopped)';
    } else if (result.error) {
      neuralVoicePlayer.cancel();
      toast(result.error);
      bubble.textContent = result.error;
      if (result.error.includes('brain') || result.error.includes('model')) {
        showTab('settings');
        await refreshEngineStatus();
      }
    } else {
      bubble.textContent = result.text;
      showResearch(result.research);
      if (request.voiceStreaming) {
        if (request.voiceBuffer.trim()) neuralVoicePlayer.append(request.voiceBuffer);
        request.voiceBuffer = '';
        neuralVoicePlayer.endStream();
      } else say(result.text);
      updateMemories().catch(()=>{});
    }
  } catch(error) {
    neuralVoicePlayer.cancel();
    bubble.textContent = 'Mya AI error: ' + error.message;
    toast(error.message);
  } finally {
    complete();
    if (activeChatRequest?.id === requestId) activeChatRequest = null;
    ui('send').disabled = false;
    ui('stop-answer').disabled = !speaking && !neuralVoicePlayer.busy;
    if (!speaking) ui('state').textContent = 'Ready';
  }
}
function setWatching(value) {
  observing = value;
  ui('watch-indicator').textContent = value ? 'WATCHING' : 'OFF';
  ui('watch-indicator').classList.toggle('on', value);
  ui('start-watch').disabled=value;ui('stop-watch').disabled=!value;ui('look-now').disabled=!value;
  ui('source-picker').disabled=value;ui('vision-mode').disabled=value;ui('refresh-sources').disabled=value;
  if(!value&&observationTimer)clearInterval(observationTimer);
  if(!value)observationTimer=null;
  void refreshVisionStatus();
}
async function refreshSources() {
  try {
    const sources = await api.selectSources();
    const select = ui('source-picker');
    select.replaceChildren();
    const first = document.createElement('option');
    first.value = '';
    first.textContent = 'Choose a window or display';
    select.appendChild(first);
    for (const source of sources) {
      const option = document.createElement('option');
      option.value = source.id;
      option.textContent = source.name;
      select.appendChild(option);
    }
  } catch (error) { toast('Could not list windows: ' + error.message); }
}
async function observationSample(manual=false) {
  if (!observing || observationBusy) return;
  if(!manual&&(activeChatRequest||neuralVoicePlayer.busy||speaking||mic.state==='hearing'||mic.state==='transcribing'))return;
  observationBusy = true;
  try {
    const result=await api.observe({manual});
    if(!observing)return;
    if (result.observationEnabled === false) {
      setWatching(false);
      ui('observation').textContent = result.error || 'Screen observation stopped.';
      return;
    }
    if (result.error) {
      ui('observation').textContent = result.error;
      return;
    }
    if (result.busy || result.tooSoon) return;
    const summary = result.summary || 'No clear visual events detected.';
    ui('observation').textContent = (result.activity ? result.activity + ': ' : '') + summary;
    if(result.shouldSpeak&&result.proposedComment&&!currentSettings.quietMode&&ui('vision-commentary').checked&&!activeChatRequest&&!speaking&&!neuralVoicePlayer.busy&&mic.state!=='hearing'&&mic.state!=='transcribing'){
      message(result.proposedComment);
      const gesture = {
        victory: 'Cheer', defeat: 'Concerned', repeated_error: 'Concerned',
        funny_moment: 'Laugh', interesting_discovery: 'Think', unexpected_event: 'Surprised'
      }[result.event];
      if (gesture) playMyaGesture(gesture);
      if(currentSettings.voiceEnabled)void say(result.proposedComment);
    }
  } catch (error) {
    ui('observation').textContent = 'Vision is unavailable: ' + error.message;
  } finally { observationBusy = false; }
}
async function startWatching() {
  const selected = ui('source-picker').value;
  if (!selected) { toast('Choose a window or screen first.'); return; }
  try {
    const result=await api.startObservation(selected,ui('vision-mode').value);
    if(!result?.ok){toast(result?.error||'Screen unavailable');return;}
    setWatching(true);
    ui('observation').textContent='Starting local vision · first analysis may take longer.';
    observationTimer=setInterval(()=>observationSample(),1000);
    await observationSample(true);
    await refreshVisionStatus();
  } catch (error) { toast('Screen observation failed: ' + error.message); }
}
async function stopWatching() {
  await api.stopObservation();
  setWatching(false);
  ui('observation').textContent = 'Screen observation is disabled.';
}
async function loadSettings() {
  currentSettings = await api.settings();
  ui('chat-privacy').textContent = 'Conversation and neural voice run on this PC, except optional web search queries. Audio isn’t saved; transcripts follow your memory settings. Stop releases the microphone.';
  ui('talkativeness').value = currentSettings.talkativeness;
  ui('voice-enabled').checked = currentSettings.voiceEnabled;
  ui('voice-mode').value = currentSettings.voiceMode || 'neural';
  ui('qwen-voice-description').value = currentSettings.qwenVoiceDescription || ui('qwen-voice-description').value;
  ui('voice-name').value = currentSettings.voiceName || 'af_heart';
  ui('voice-speed').value = currentSettings.voiceSpeed || 1;
  ui('economy-mode').checked = currentSettings.economyMode;
  ui('natural-eye-movement').checked = currentSettings.naturalEyeMovement !== false;
  ui('airi-lip-sync').checked = currentSettings.airiLipSync !== false;
  ui('voice-pause-ms').value=String(currentSettings.voicePauseMs??720);
  neuralVoicePlayer.setLipSyncEnabled(currentSettings.airiLipSync !== false && !!face?.supportsAiriLipSync());
  ui('quiet-mode').checked = currentSettings.quietMode;
  ui('personality-mode').value = currentSettings.personalityMode || 'girlfriend';
  ui('affection').value = currentSettings.affection ?? 0.95;
  ui('flirtation').value = currentSettings.flirtation ?? 0.95;
  ui('mature-banter').checked = currentSettings.matureBanter !== false;
  ui('adult-mode').checked = currentSettings.adultMode === true;
  ui('web-enabled').checked = !!currentSettings.webEnabled;
  ui('auto-research').checked = currentSettings.autoResearch !== false;
  ui('memory-suggestions').checked = currentSettings.memorySuggestions !== false;
  ui('episodic-recording').checked = currentSettings.episodicRecording !== false;
  ui('cognition-enabled').checked = currentSettings.cognitionEnabled !== false;
  ui('cognitive-initiative').checked = currentSettings.cognitiveInitiative === true;
  ui('background-research').checked = currentSettings.backgroundResearch === true;
  void refreshCognition();
  ui('web-provider').value = currentSettings.webProvider || 'wikipedia';
  ui('web-key-status').textContent = currentSettings.webKeyPresent ? 'API key saved locally' : 'No key saved';
  ui('force-procedural').checked = preferProcedural;
  reportMotionStatus();
  for (const [field, key] of [
    ['mouth-x', 'mouthX'], ['mouth-y', 'mouthY'], ['mouth-z', 'mouthZ'],
    ['mouth-width', 'mouthWidth'], ['mouth-height', 'mouthHeight']
  ]) ui(field).value = currentSettings[key];
  ui('mouth-enabled').checked = !!currentSettings.mouthEnabled;
  ui('mouth-face-back').checked = !!currentSettings.mouthFaceBack;
  face?.setFallback(faceSettings());
  faceDiagnostics();
}
async function saveSettings() {
  try {
    await voiceSelectionPending;
    if (ui('adult-mode').checked && !currentSettings.adultMode &&
        !confirm('Sexual mode is for adults 18+ only. Enable consensual adult conversation on this computer?')) {
      ui('adult-mode').checked = false;
      return;
    }
    currentSettings = await api.updateSettings({
      talkativeness: Number(ui('talkativeness').value),
      voiceEnabled: ui('voice-enabled').checked,
      voiceMode: ui('voice-mode').value,
      qwenVoiceDescription: ui('qwen-voice-description').value,
      voiceName: ui('voice-name').value,
      voiceSpeed: Number(ui('voice-speed').value),
      economyMode: ui('economy-mode').checked,
      naturalEyeMovement: ui('natural-eye-movement').checked,
      airiLipSync: ui('airi-lip-sync').checked,
      voicePauseMs: Number(ui('voice-pause-ms').value),
      quietMode: ui('quiet-mode').checked,
      personalityMode: ui('personality-mode').value,
      affection: Number(ui('affection').value),
      flirtation: Number(ui('flirtation').value),
      matureBanter: ui('mature-banter').checked,
      adultMode: ui('adult-mode').checked,
      webEnabled: ui('web-enabled').checked,
      webProvider: ui('web-provider').value,
      autoResearch: ui('auto-research').checked,
      memorySuggestions: ui('memory-suggestions').checked,
      episodicRecording: ui('episodic-recording').checked,
      cognitionEnabled: ui('cognition-enabled').checked,
      cognitiveInitiative: ui('cognitive-initiative').checked,
      backgroundResearch: ui('background-research').checked,
      webApiKey: ui('web-api-key').value.trim(),
      mouthEnabled: ui('mouth-enabled').checked,
      mouthFaceBack: ui('mouth-face-back').checked,
      mouthX: Number(ui('mouth-x').value),
      mouthY: Number(ui('mouth-y').value),
      mouthZ: Number(ui('mouth-z').value),
      mouthWidth: Number(ui('mouth-width').value),
      mouthHeight: Number(ui('mouth-height').value)
    });
    if (currentSettings.quietMode) { setWatching(false); await mic.stop(); await interruptMya(); }
    ui('web-api-key').value = '';
    await loadSettings();
    toast('Settings saved.');
  } catch (error) { toast('Settings error: ' + error.message); }
}
async function refreshCognition(){
  try{
    const state=await api.cognitionStatus();if(!state)return;
    const stamp=state.lastReflection?new Date(state.lastReflection).toLocaleString():'Not yet';
    ui('cognitive-status').textContent='Turns: '+state.turns+' · Last route: '+state.lastRoute+' · Focus: '+Math.round(state.focus*100)+'% · Playfulness: '+Math.round(state.playfulness*100)+'% · Energy style: '+Math.round(state.energy*100)+'% · Last reflection: '+stamp;
    const list=ui('cognitive-goals');list.replaceChildren();
    for(const g of state.goals){
      const row=document.createElement('div');row.className='memory-entry';
      const body=document.createElement('div');body.className='memory-entry-body';
      const label=document.createElement('span');label.textContent=g.query+' · '+g.status+(g.reason?' · '+g.reason:'');body.append(label);
      for(const source of g.sources||[]){
        const result=document.createElement('p');result.className='hint';
        result.textContent=source.title+' — '+source.snippet+' — '+source.url;body.append(result);
      }
      const remove=document.createElement('button');remove.textContent='Remove';
      remove.addEventListener('click',async()=>{await api.removeResearchGoal(g.id);await refreshCognition();});
      row.append(body,remove);list.append(row);
    }
  }catch(error){ui('cognitive-status').textContent='Cognitive status unavailable: '+error.message;}
}
ui('cognitive-add').addEventListener('click',async()=>{
  try{
    const result=await api.addResearchGoal(ui('cognitive-topic').value.trim());
    if(!result.ok){toast(result.error||'Could not queue research');return;}
    ui('cognitive-topic').value='';await refreshCognition();toast('Public research topic queued. Enable both research settings to run it.');
  }catch(error){toast(error.message);}
});
ui('cognitive-reflect').addEventListener('click',async()=>{
  try{const r=await api.reflectNow();await refreshCognition();toast(r.ok?'Local reflection complete.':'Reflection requires a completed conversation and idle cognition.');}catch(error){toast(error.message);}
});
ui('cognitive-refresh').addEventListener('click',()=>void refreshCognition());
let cognitivePolling=false;
setInterval(async()=>{
  if(cognitivePolling||!currentSettings?.cognitiveInitiative||currentSettings.quietMode||!document.hasFocus()||activeChatRequest||speaking||neuralVoicePlayer.busy||mic.state!=='idle'||observationBusy)return;
  cognitivePolling=true;
  try{
    const notice=await api.cognitiveNotice();
    if(notice&&!currentSettings.quietMode&&!activeChatRequest&&!speaking&&!neuralVoicePlayer.busy&&mic.state==='idle'&&document.hasFocus()){
      message(notice);if(currentSettings.voiceEnabled)void say(notice);
    }
  }catch(error){console.warn('Cognitive notice:',error.message);}
  finally{cognitivePolling=false;}
},30000);
let editingMemoryId = null;
function resetMemoryEditor() {
  editingMemoryId = null;
  ui('memory-text').value = '';
  ui('memory-kind').value = 'note';
  ui('remember').textContent = 'Save';
  ui('cancel-memory-edit').classList.add('hidden');
}
async function updateMemories() {
  const memories = await api.getMemories();
  ui('memory-count').textContent = memories.length + ' user-approved memories saved';
  const list = ui('memory-list');
  list.replaceChildren();
  for (const entry of memories.slice().reverse()) {
    const row = document.createElement('div');
    row.className = 'memory-entry';
    const body = document.createElement('div');
    body.className = 'memory-entry-body';
    const kind = document.createElement('span');
    kind.className = 'memory-entry-kind';
    kind.textContent = (entry.kind || 'note').replace('_', ' ');
    const content = document.createElement('span');
    content.textContent = entry.content;
    body.append(kind, content);
    const edit = document.createElement('button');
    edit.textContent = 'Edit';
    edit.title = 'Edit this saved memory';
    edit.addEventListener('click', () => {
      editingMemoryId = entry.id;
      ui('memory-text').value = entry.content;
      ui('memory-kind').value = entry.kind || 'note';
      ui('remember').textContent = 'Update';
      ui('cancel-memory-edit').classList.remove('hidden');
      ui('memory-text').focus();
    });
    const remove = document.createElement('button');
    remove.textContent = '×';
    remove.title = 'Delete this saved memory';
    remove.addEventListener('click', async () => {
      const result = await api.deleteMemory(entry.id);
      if (!result.ok) { toast('Memory could not be deleted'); return; }
      if (editingMemoryId === entry.id) resetMemoryEditor();
      await updateMemories();
    });
    row.append(body, edit, remove);
    list.append(row);
  }
  await updateMemoryDetails();
}
async function updateMemoryDetails() {
  try {
    const [pending, episodes, conversations, relationship, embeddings] = await Promise.all([
      api.pendingMemories(), api.episodicMemories(), api.localConversations(),
      api.relationshipHistory(), api.embeddingStatus()
    ]);
    ui('memory-pending-count').textContent = pending.length
      ? pending.length + ' facts awaiting your approval (not yet used by Mya)'
      : 'No pending fact suggestions.';
    ui('memory-embeddings-status').textContent=embeddings.ready
      ? 'Offline semantic embeddings ready'
      : embeddings.installed ? 'Model installed; not currently loaded' :
        'Keyword search active; semantic model not installed';
    ui('memory-embeddings-install').disabled=embeddings.ready;
    const pendingList=ui('memory-pending');pendingList.replaceChildren();
    for(const entry of pending.slice(0,80)){
      const row=document.createElement('div');row.className='memory-entry';
      const body=document.createElement('div');body.className='memory-entry-body';
      const kind=document.createElement('span');kind.className='memory-entry-kind';
      kind.textContent=(entry.kind||'fact')+(entry.conflictWith?' · conflicts with an existing fact':'')+
        (entry.sensitivity==='sensitive'?' · private detail':'');
      const content=document.createElement('span');content.textContent=entry.content;
      body.append(kind,content);
      const approve=document.createElement('button');approve.textContent='Remember';
      approve.addEventListener('click',async()=>{
        if(entry.conflictWith && !confirm('This replaces a previously approved fact. Confirm the correction?'))return;
        const result=await api.approveMemory(entry.id);
        if(!result.ok){toast(result.error||'Could not approve memory');return;}
        await updateMemories();
      });
      const reject=document.createElement('button');reject.textContent='Forget';
      reject.addEventListener('click',async()=>{await api.rejectMemory(entry.id);await updateMemories();});
      row.append(body,approve,reject);pendingList.append(row);
    }
    const epi=ui('memory-episodes');epi.replaceChildren();
    for(const entry of episodes.slice(0,30)){
      const row=document.createElement('div');row.className='memory-entry';
      const body=document.createElement('div');body.className='memory-entry-body';
      const date=document.createElement('span');date.className='memory-entry-kind';
      date.textContent=entry.event_at.slice(0,10)+' · '+entry.title;
      const summary=document.createElement('span');summary.textContent=entry.summary;
      body.append(date,summary);
      const remove=document.createElement('button');remove.textContent='Delete';
      remove.addEventListener('click',async()=>{await api.deleteEpisode(entry.id);await updateMemories();});
      row.append(body,remove);epi.append(row);
    }
    const conv=ui('memory-conversations');conv.replaceChildren();
    for(const entry of conversations.slice(0,35)){
      const row=document.createElement('div');row.className='memory-entry';
      const body=document.createElement('div');body.className='memory-entry-body';
      const label=document.createElement('span');label.textContent=
        'Conversation · '+entry.started_at.slice(0,16).replace('T',' ');
      body.append(label);
      const expand=document.createElement('button');expand.textContent='Inspect';
      expand.addEventListener('click',async()=>{
        const messages=await api.readConversation(entry.id);
        body.replaceChildren(label);
        for(const message of messages){
          const text=document.createElement('span');
          text.textContent=message.role+': '+message.content;
          body.append(text);
        }
      });
      const remove=document.createElement('button');remove.textContent='Delete';
      remove.addEventListener('click',async()=>{
        if(!confirm('Delete this saved conversation?'))return;
        await api.deleteConversation(entry.id);await updateMemories();
      });
      row.append(body,expand,remove);conv.append(row);
    }
    ui('memory-relationship').textContent='Interactions: '+relationship.interaction_count+
      ' · Shared experiences: '+relationship.shared_experience_count+
      ' · Familiarity score: '+Math.round(relationship.familiarity*100)+'%'+
      ' (conversation history only; not human emotions)';
  } catch(error){toast('Memory inspection failed: '+error.message);}
}
async function importModel() {
  try {
    const info = await api.importModel();
    if (info) { await loadModel(); toast('Original GLB imported locally. SHA-256: ' + info.sha256.slice(0, 12)); }
  } catch (error) { toast(error.message); }
}
for (const button of document.querySelectorAll('[data-tab]')) button.addEventListener('click', () => showTab(button.dataset.tab));
ui('send').addEventListener('click', sendMessage);
ui('clear-chat').addEventListener('click', async () => {
  const result = await api.clearSessionChat();
  if (!result.ok) { toast(result.error || 'Could not clear session'); return; }
  ui('conversation').replaceChildren();
  message('New session. I won’t keep that conversation as context. ♡');
});
let micStarting = false;
ui('mic-toggle').addEventListener('click', async () => {
  if (mic.state !== 'idle') { await mic.stop(); return; }
  if (micStarting || mic.stopping) return;
  micStarting = true;
  ui('mic-toggle').disabled = true;
  try {
    if (mic.state !== 'idle') { await mic.stop(); return; }
    let status = await api.listeningStatus();
    if (!status?.ready && status?.installed) {
      ui('mic-status').textContent = 'Loading installed Whisper model offline…';
      status = await api.loadListening();
    }
    if (!status?.ready) {
      const detail = status?.error || 'Local listening is not installed. Open Settings → Let Mya hear you.';
      ui('mic-status').textContent = 'Microphone unavailable · ' + detail;
      showTab('settings');
      toast(detail);
      return;
    }
    // Load only an already-installed VAD model. A cold or failed load cannot
    // make microphone capture wait indefinitely; the next session can use it.
    const vadState=await api.airiVadStatus().catch(()=>null);
    airiVadReady=!!vadState?.ready;
    if(!airiVadReady&&vadState?.installed){
      const loading=api.loadAiriVad().then(result=>{airiVadReady=!!result?.ready;return result;}).catch(()=>null);
      await Promise.race([loading,new Promise(resolve=>setTimeout(resolve,2000))]);
    }
    await mic.start();
  } catch (error) {
    const detail = 'Microphone startup failed: ' + (error?.message || String(error));
    ui('mic-status').textContent = detail;
    toast(detail);
  } finally { micStarting = false; ui('mic-toggle').disabled = false; }
});
ui('chat-input').addEventListener('keydown', event => { if (event.key === 'Enter') sendMessage(); });
ui('preview-expression').addEventListener('click',()=>{
  face?.setEmotion('happy');
  setTimeout(()=>{if(!speaking)face?.setEmotion('neutral');},2000);
});
for (const [id,state] of [['motion-stand','WalkStop'],['motion-walk','WalkStart'],['motion-run','Run']]) {
  ui(id).addEventListener('click',async()=>{
    if(!await kawaii?.setLocomotion(state))toast('Locomotion clip unavailable; check local animation assets.');
  });
}
ui('import-model').addEventListener('click', importModel);
ui('change-avatar').addEventListener('click', importModel);
ui('avatar-recenter').addEventListener('click', () => {
  characterYaw = 0;
  manualAvatarFlip = false;
  moveToRest();
});
ui('avatar-flip').addEventListener('click', () => {
  if(!character)return;
  manualAvatarFlip = !manualAvatarFlip;
  moveToRest();
  ui('avatar-status').textContent = (manualAvatarFlip ? 'Manual 180° rotation active' : avatarOrientationStatus) +
    ' · Original avatar and animations preserved';
});
async function refreshVisionStatus(){
  try{
    const state=await api.visionStatus();
    ui('vision-status').textContent=state.busy?state.progress:state.error?'Vision: '+state.error:state.ready?'Local vision ready':state.installed?'Installed · starts when watching':'Local vision not installed';
    ui('install-vision').disabled=!!state.busy||observing;
    ui('cancel-vision').disabled=!state.busy;
  }catch(error){ui('vision-status').textContent=error.message;}
}
ui('install-vision').addEventListener('click',async()=>{
  if(observing||!confirm('Download about 546 MB of local Apache-2.0 vision model files? No screen data is sent to the download host.'))return;
  ui('install-vision').disabled=true;const poll=setInterval(refreshVisionStatus,1000);
  try{const result=await api.installVision();if(!result.ok)toast(result.error||'Vision installation failed');}
  catch(error){toast(error.message);}finally{clearInterval(poll);await refreshVisionStatus();}
});
ui('cancel-vision').addEventListener('click',()=>api.cancelVision());
ui('look-now').addEventListener('click',()=>observationSample(true));
ui('refresh-sources').addEventListener('click', refreshSources);
ui('start-watch').addEventListener('click', startWatching);
ui('stop-watch').addEventListener('click', stopWatching);
ui('save-settings').addEventListener('click', saveSettings);
let voiceRefreshTimer=null;
let voiceSelectionPending=Promise.resolve();
function saveVoiceSelection() {
  // Capture only the voice controls. Changing a voice must not save
  // unrelated settings or reload the entire settings form.
  const selection={
    voiceMode:ui('voice-mode').value,
    voiceName:ui('voice-name').value,
    voiceSpeed:Number(ui('voice-speed').value),
    qwenVoiceDescription:ui('qwen-voice-description').value
  };
  const task=voiceSelectionPending.then(async()=>{
    const changed=Object.keys(selection).some(key=>selection[key]!==currentSettings[key]);
    if(changed){
      await interruptMya();
      currentSettings=await api.updateSettings(selection);
    }
    await refreshNeuralVoice();
    return currentSettings;
  });
  // One failed write must not block subsequent selections.
  voiceSelectionPending=task.catch(()=>{});
  return task;
}
function showNeuralVoiceStatus(status) {
  const mode=currentSettings.voiceMode;
  const qwen=mode==='qwen',system=mode==='system';
  const voiceLabel=ui('voice-name').selectedOptions[0]?.textContent||currentSettings.voiceName;
  clearTimeout(voiceRefreshTimer);
  ui('qwen-voice-description').closest('label').hidden=!qwen;
  ui('voice-name').closest('label').hidden=qwen||system;
  ui('voice-speed').closest('label').hidden=qwen||system;
  ui('install-voice').hidden=system;
  ui('install-voice').textContent=qwen?'Load Qwen voice':'Install neural voice';
  ui('neural-voice-status').textContent = system ? 'Windows system voice selected' : status.ready
    ? (qwen?'Qwen VoiceDesign ready locally':'Kokoro ready · '+voiceLabel+' · '+currentSettings.voiceSpeed+'×')
    : status.loading || status.state === 'installing' || status.state === 'loading'
      ? (status.message || (qwen?'Preparing Qwen VoiceDesign on the GPU…':'Preparing Mya voice…'))
      : status.error || status.lastError
        ? 'Voice error: ' + (status.error || status.lastError)
        : status.installed ? 'Voice installed · loads when used' : qwen?'Qwen VoiceDesign runtime/model not installed yet':'Neural voice not installed yet';
  ui('install-voice').disabled = status.ready || (qwen && !status.installed) || status.state === 'installing' || status.state === 'loading' || status.loading;
  // A missing Kokoro model must not disable testing the built-in Windows
  // speech fallback. Both paths are testable without a chat response.
  ui('preview-neural-voice').disabled = false;
  ui('preview-neural-voice').textContent = system ? 'Test Windows voice' : 'Preview selected voice';
  if(!status.ready && (status.loading || status.state==='installing' || status.state==='loading'))
    voiceRefreshTimer=setTimeout(refreshNeuralVoice,1200);
}
async function refreshNeuralVoice() {
  try {
    const mode=currentSettings.voiceMode;
    const status=await api.neuralVoiceStatus();
    if(currentSettings.voiceMode===mode)showNeuralVoiceStatus(status);
  }
  catch(error) { ui('neural-voice-status').textContent = 'Voice status error: ' + error.message; }
}
async function refreshAiriVadStatus() {
  try{
    const state=await api.airiVadStatus();airiVadReady=!!state.ready;
    ui('airi-vad-status').textContent=state.ready?'Ready · speech-based detection':state.loading?'Loading locally…':state.error?'Detector: '+state.error:state.installed?'Installed · loads when you listen':'Not installed · optional';
    ui('install-airi-vad').disabled=!!(state.ready||state.loading);
  }catch(error){ui('airi-vad-status').textContent='Detector unavailable · '+error.message;}
}
ui('install-airi-vad').addEventListener('click',async()=>{
  if(!confirm('Install the MIT-licensed AIRI Silero speech detector? The one-time download is about 2.2 MB. Microphone analysis stays on this PC.'))return;
  ui('install-airi-vad').disabled=true;ui('airi-vad-status').textContent='Installing local speech detection…';
  try{
    const state=await api.installAiriVad();airiVadReady=!!state.ready;
    toast(state.ready?'AIRI speech detection is ready; start a new listening session.':state.error||'Speech detection setup could not finish');
  }catch(error){toast('Speech detection setup: '+error.message);}
  await refreshAiriVadStatus();
});
async function refreshListeningStatus() {
  void refreshAiriVadStatus();
  try {
    const state=await api.listeningStatus();
    ui('listening-status').textContent=state.ready?'Ready · local-only listening':
      state.installed?'Installed · loads when you click the microphone':
      state.error?'Listening error: '+state.error:'Not installed';
    ui('install-listening').disabled=state.ready;
    if(state.ready && mic.state==='idle')
      ui('mic-status').textContent='Microphone OFF · Click 🎙 to talk to Mya';
  } catch(error) {
    ui('listening-status').textContent='Listening status error: '+error.message;
  }
}
ui('install-listening').addEventListener('click',async()=>{
  if(!confirm('Install Mya’s local Whisper Tiny speech recognition model? This downloads Apache-2.0 model files once, then your recorded microphone audio stays on this computer.'))return;
  ui('install-listening').disabled=true;
  ui('listening-status').textContent='Installing Whisper locally…';
  try{
    const state=await api.installListening();
    if(!state.ready)toast('Listening setup: '+(state.error||'model not ready'));
    else toast('Mya can hear your microphone now! ♡');
  }catch(error){toast('Listening setup: '+error.message);}
  await refreshListeningStatus();
});
ui('install-voice').addEventListener('click', async () => {
  ui('install-voice').disabled = true;
  ui('neural-voice-status').textContent = currentSettings.voiceMode==='qwen'
    ? 'Loading installed Qwen VoiceDesign locally…'
    : 'Downloading Mya voice assets locally. First install requires internet…';
  const poll = setInterval(refreshNeuralVoice, 1200);
  try {
    const result = await api.installNeuralVoice();
    showNeuralVoiceStatus(result);
    if (result.ready) toast('Mya has her neural voice! ♡');
    else toast('Voice installation failed: ' + (result.error || result.lastError || 'unknown'));
  } catch(error) { toast('Voice installation failed: ' + error.message); }
  finally { clearInterval(poll); await refreshNeuralVoice(); }
});
for(const id of ['voice-mode','voice-name','voice-speed','qwen-voice-description']){
  ui(id).addEventListener('change',()=>{
    saveVoiceSelection().catch(error=>toast('Voice selection failed: '+error.message));
  });
}
ui('preview-neural-voice').addEventListener('click', async () => {
  try {
    await saveVoiceSelection();
    if (!currentSettings.voiceEnabled) {
      const detail = 'Enable “Speak Mya’s replies aloud” to test the voice.';
      ui('neural-voice-status').textContent = detail;
      toast(detail);
      return;
    }
    if (currentSettings.quietMode) {
      const detail = 'Quiet mode is on. Turn it off to test the voice.';
      ui('neural-voice-status').textContent = detail;
      toast(detail);
      return;
    }
    const text='Hey! It’s Mya. How does my voice sound? I’m excited to talk with you!';
    await interruptMya();
    const selectedMode=currentSettings.voiceMode;
    const selectedVoice=currentSettings.voiceName;
    if(selectedMode==='system'){
      ui('neural-voice-status').textContent='Testing Windows system voice…';
      if(!speechSession.speak(text,{enabled:true}))throw Error('Windows voice unavailable');
      return;
    }
    let status=await api.neuralVoiceStatus();
    if(!status.ready && status.installed){
      ui('neural-voice-status').textContent='Loading selected voice locally…';
      status=await api.loadNeuralVoice();
    }
    if(currentSettings.voiceMode!==selectedMode||currentSettings.voiceName!==selectedVoice)return;
    if(!status.ready)throw Error(status.error||status.lastError||'Selected voice is not installed. Use Install neural voice / Load Qwen voice first.');
    ui('neural-voice-status').textContent=selectedMode==='qwen'
      ? 'Previewing Qwen VoiceDesign…' : 'Previewing Kokoro · '+selectedVoice+'…';
    neuralVoicePlayer.useStreamingSynthesis=selectedMode==='qwen';
    // Do not fall back to Windows for a neural voice preview: the user
    // must hear the selected model or get a meaningful error.
    await neuralVoicePlayer.speak(text);
  } catch (error) {
    const detail = 'Voice preview failed: ' + (error?.message || String(error));
    ui('neural-voice-status').textContent = detail;
    toast(detail);
  }
});
ui('stop-neural-voice').addEventListener('click', () => {
  neuralVoicePlayer.cancel(); speechSession.cancel();
  void refreshNeuralVoice();
});
function renderEngineStatus(info) {
  if (!info) return;
  let status, detail;
  if (info.ready) {
    status = 'Mya is awake ♡';
    detail = 'Her local intelligence is running privately on this computer.';
  } else if (info.state === 'starting') {
    status = 'Mya is waking up…';
    detail = 'Loading her local memory and language model.';
  } else if (!info.engineSelected || !info.modelSelected) {
    status = 'Mya’s brain has not been installed in this development copy.';
    detail = 'A complete Mya build needs its own licensed language model and inference files. No external AI account or connection is required.';
  } else {
    status = 'Mya’s brain couldn’t start.';
    detail = info.lastError || 'The local model could not initialize. Check the application logs.';
  }
  ui('engine-status').textContent = status + '\n' + detail;
  ui('local-ai-status').textContent = status;
  ui('open-brain-setup').classList.toggle('hidden',info.ready||info.state==='starting');
  ui('brain-install-controls').classList.toggle('hidden',info.ready);
  if(!info.ready && info.state!=='starting')ui('state').textContent='Brain not ready';
  else if(info.ready && !activeChatRequest && !speaking && !neuralVoicePlayer.busy)ui('state').textContent='Ready to talk';
}
async function refreshEngineStatus() {
  try { renderEngineStatus(await api.engineStatus()); }
  catch (error) { ui('engine-status').textContent = 'Mya’s brain status is unavailable: ' + error.message; }
}
function showBrainProgress(progress) {
  if(!progress)return;
  const percent=progress.total>0 ? ' · '+Math.floor(progress.current/progress.total*100)+'%' : '';
  ui('brain-download-progress').textContent=(progress.message||'')+percent;
  ui('install-brain').disabled=!!progress.busy || progress.stage==='ready';
  ui('cancel-brain-install').disabled=!progress.busy;
  if(progress.stage==='ready'){
    ui('brain-download-progress').textContent='Mya is ready for private offline conversations. ♡';
    refreshEngineStatus();
  }
  if(progress.stage==='error'){
    toast('Mya installation: '+progress.message);
    ui('install-brain').disabled=false;
  }
}
api.onBrainInstallProgress(showBrainProgress);
ui('open-brain-setup').addEventListener('click',()=>showTab('settings'));
ui('install-brain').addEventListener('click',async()=>{
  const tier=ui('brain-model-tier').value==='lite'?'lite':'standard';
  const size=tier==='lite'?'1.28 GB':'2.5 GB';
  if(!confirm('Install Mya’s private local '+(tier==='lite'?'Lite':'Standard')+' AI? This downloads approximately '+size+' of Apache-2.0 Qwen model weights and an MIT-licensed llama.cpp Windows CPU engine from their official hosts. Both downloads are verified by SHA-256. After installation, inference stays on your computer. Allow this download?'))return;
  ui('install-brain').disabled=true;
  ui('cancel-brain-install').disabled=false;
  ui('brain-download-progress').textContent='Preparing Mya’s local brain download…';
  try{
    const result=await api.installBrain(tier);
    if(!result.ok)toast('Brain installation failed: '+result.error);
    else toast('Mya is ready to have conversations! ♡');
  }catch(error){toast('Brain installation error: '+error.message);}
  finally{
    await refreshEngineStatus();
    showBrainProgress(await api.brainInstallStatus());
  }
});
ui('cancel-brain-install').addEventListener('click',async()=>{
  await api.cancelBrainInstall();
  ui('brain-download-progress').textContent='Canceling installation…';
});
ui('stop-answer').addEventListener('click', () => interruptMya());
ui('clear-web-key').addEventListener('click', async () => {
  await api.updateSettings({clearWebKey: true});
  ui('web-api-key').value = '';
  await loadSettings();
  toast('Saved search key cleared');
});
ui('texture-compat').addEventListener('click', () => {
  const next = !compatibilityMode;
  if (!setTextureCompatibility(next)) toast('No usable material textures found; check avatar diagnostics.');
  else toast(next ? 'Using existing color textures with simpler shaders.' : 'Original VRM/GLB shaders restored.');
});
ui('force-procedural').addEventListener('change', () => {
  preferProcedural = ui('force-procedural').checked;
  movementCheck = null;
  if (preferProcedural) {
    kawaii?.mixer?.stopAllAction();
    procedural?.play('Idle');
  } else playMyaGesture('Idle');
  reportMotionStatus();
});
function previewMouthSettings() {
  face?.setFallback({
    enabled: ui('mouth-enabled').checked,
    faceBack: ui('mouth-face-back').checked,
    x: Number(ui('mouth-x').value),
    y: Number(ui('mouth-y').value),
    z: Number(ui('mouth-z').value),
    width: Number(ui('mouth-width').value),
    height: Number(ui('mouth-height').value)
  });
  faceDiagnostics();
}
for (const field of ['mouth-enabled', 'mouth-face-back', 'mouth-x', 'mouth-y', 'mouth-z', 'mouth-width', 'mouth-height'])
  ui(field).addEventListener('input', previewMouthSettings);
ui('preview-voice').addEventListener('click', () => {
  if (!character) { toast('Import Mya\'s GLB or VRM first'); return; }
  // Test requires no AI server or microphone permissions.
  say('Hey! I am Mya! This is my voice and mouth calibration test. How do I look?');
});
ui('check-mya').addEventListener('click', async () => {
  ui('mya-diagnostics').textContent = 'Checking Mya…';
  try {
    const status = await api.diagnostics();
    const model = status.canonicalModel
      ? 'Verified ' + (status.modelFormat || 'avatar') + ' (' + status.modelLocation + ')'
      : 'Missing / unverified';
    const kawaiiStatus = status.kawaiiClips + '/' + status.kawaiiExpected + ' files found';
    ui('mya-diagnostics').textContent =
      'Selected avatar: ' + model +
      '\nKawaii FBX: ' + kawaiiStatus +
      '\nMya’s mind: ' + (status.localAI.ready ? 'ready' : status.localAI.state) +
      '\nVoice input: ' + (status.whisper.ready ? 'available locally' : 'needs installation') +
      '\nAnimation quality: NOT verified · Accurate lip sync: NOT verified';
  } catch (error) { ui('mya-diagnostics').textContent = 'Diagnostics failed: ' + error.message; }
});
ui('preview-wave').addEventListener('click', () => {
  if (!character) { toast('Import Mya\'s GLB or VRM first'); return; }
  if (!playMyaGesture('Wave')) toast('Avatar rig unavailable; import a humanoid GLB or VRM');
});
ui('minimize').addEventListener('click', async () => {
  neuralVoicePlayer.cancel();
  speechSession.cancel();
  await mic.stop();
  api.minimize();
});
ui('quit').addEventListener('click', async () => {
  neuralVoicePlayer.cancel();
  speechSession.cancel();
  await mic.stop();
  api.quit();
});
function alignWalkingFeet() {
  walkCameraPending=false;
  if (!character) return;
  // Use the imported standing bounds for a stable ground reference, not
  // animated foot positions that would make the camera bounce on each step.
  camera.updateMatrixWorld(true);
  const ground=new THREE.Vector3(modelCenter.x,walkGroundY,modelCenter.z);
  const depth=-ground.clone().applyMatrix4(camera.matrixWorldInverse).z;
  const projected=ground.clone().project(camera);
  if (depth>0 && Number.isFinite(projected.y)) {
    const targetY=desktopGround ? 1-2*desktopGround.anchor : -0.96;
    const offset=(projected.y-targetY)*depth*Math.tan(THREE.MathUtils.degToRad(camera.fov/2));
    camera.position.addScaledVector(new THREE.Vector3(0,1,0).applyQuaternion(camera.quaternion),offset);
    camera.updateMatrixWorld(true);
  }
}
function applyWalkDirection(direction) {
  walkDirection=direction===-1?-1:1;
  if (!character) return;
  walkTargetYaw=walkBaseYaw+walkDirection*Math.PI/2;
}
let walkGeneration=0;
api.onWalkRequest(async () => {
  if (walkPreparing) { walkGeneration++; walkPreparing=false; return; }
  if (walking||roamingActive) { await api.stopDesktopWalk(); return; }
  if (!character || !kawaii?.ready || preferProcedural) {
    toast('Walking requires a loaded avatar with working FBX retargeting. Disable backup-only animation first.');
    return;
  }
  const controller=kawaii;
  const generation=++walkGeneration;
  walkPreparing=true;
  try {
    toast('Preparing Synty walking animation…');
    if (!await controller.prepare('Walk') || controller!==kawaii) {
      if (generation===walkGeneration) toast('Walking animation failed: '+(controller.failed.at(-1)||'Synty clip unavailable'));
      return;
    }
    if (generation!==walkGeneration||controller!==kawaii) return;
    // All of the roaming base clips must be resident before the overlay
    // begins moving; do not start the animation while the window is idle.
    if(controller.layered&&!await controller.prepare('BaseIdle'))return;
    if(generation!==walkGeneration||controller!==kawaii)return;
    if (!await api.startDesktopWalk()) {
      if (controller.layered) void controller.setLocomotion('BaseIdle');
      else controller.play('Idle');
      toast('Taskbar roaming could not start.');
    }
  } catch(error) { toast('Walking: '+error.message); }
  finally { if (generation===walkGeneration) walkPreparing=false; }
});
api.onWalkState(state => {
  if (state.walking) {
    if (!walking) {
      walking=true;
      walkCameraPending=true;
      if(kawaii?.layered && kawaii.baseState!=='Walk')void kawaii.setLocomotion('Walk');
      else if(!kawaii?.layered && kawaii?.state!=='Walk')kawaii?.play('Walk',0.2);
    }
    applyWalkDirection(state.direction);
  } else {
    walkGeneration++;
    walkPreparing=false;
    if (!walking) return;
    walking=false;
    walkTargetYaw=walkBaseYaw;
    if (character&&!desktopGround&&!desktopSeat) moveToRest();
    if(desktopGround&&!desktopSeat)walkCameraPending=true;
    if (kawaii?.layered) void kawaii.setLocomotion('BaseIdle');
    if (!kawaii?.play('Idle',0.2)) procedural?.play('Idle');
    nextIdleMoment=performance.now()+10000;
  }
});
api.onDesktopError(message => toast('Desktop: ' + message));
api.onDesktopState(state => {
  const priorSeat=desktopSeat;
  const priorGround=desktopGround;
  const wasDesktop=desktopModeActive;
  const wasRoaming=roamingActive;
  roamingActive=state.roaming===true;
  if(roamingActive&&!wasRoaming)walkBaseYaw=characterYaw;
  desktopModeActive = state.desktopMode === true;
  if (wasDesktop && !desktopModeActive) { walkGeneration++; walkPreparing=false; }
  desktopSeat=desktopModeActive ? state.seat || null : null;
  desktopGround=desktopModeActive ? state.ground || null : null;
  if(!desktopModeActive){restoreSeatRig();walkTargetYaw=null;}
  if(!desktopSeat&&priorSeat&&desktopGround)walkCameraPending=true;
  seatCameraPending=!!desktopSeat;
  document.body.classList.toggle('desktop-mode', desktopModeActive);
  document.body.classList.toggle('desktop-interactive', desktopModeActive && !state.ignoreMouse);
  if (!desktopModeActive) {
    clearTimeout(desktopSpeechTimer);
    ui('desktop-speech').classList.add('hidden');
  }
  if (wasDesktop!==desktopModeActive || priorSeat?.kind!==desktopSeat?.kind || priorSeat?.anchor!==desktopSeat?.anchor || priorGround?.anchor!==desktopGround?.anchor) {
    requestAnimationFrame(() => {
      const reframed=resize();
      if(!reframed&&character&&!desktopSeat&&seatBlend===0&&(wasDesktop!==desktopModeActive||(!priorGround&&desktopGround)||(!desktopGround&&!desktopSeat)))moveToRest();
      seatCameraPending=!!desktopSeat;if(walking||desktopGround)walkCameraPending=true;
    });
  }
});
ui('desktop-mode').addEventListener('click', async () => {
  if (!character) { toast('Import Mya before entering desktop mode.'); return; }
  toast('Ctrl+Shift+D restores chat; Ctrl+Shift+M enables dragging.');
  try {
    const result = await api.setDesktopMode(true);
    if (result.error) toast(result.error);
  } catch (error) { toast('Desktop mode unavailable: ' + error.message); }
});
ui('click-through').addEventListener('click', async () => {
  const value = await api.toggleClickThrough();
  if (value) toast('Click-through enabled. Ctrl+Shift+M to interact again.');
});
ui('remember').addEventListener('click', async () => {
  const content = ui('memory-text').value.trim();
  if (!content) return;
  const record = { content, kind: ui('memory-kind').value };
  const result = editingMemoryId
    ? await api.updateMemory({ id: editingMemoryId, ...record })
    : await api.addMemory(record);
  if (!result.ok) { toast(result.error || 'Could not save memory'); return; }
  resetMemoryEditor();
  await updateMemories();
  toast('Saved as an explicitly approved memory.');
});
ui('cancel-memory-edit').addEventListener('click', resetMemoryEditor);
ui('export-memories').addEventListener('click', async () => {
  try {
    const result = await api.exportMemories();
    if (result.ok) toast('Memory export completed.');
    else if (!result.canceled) toast('Memory export was not completed.');
  } catch (error) { toast('Export failed: ' + error.message); }
});
ui('memory-embeddings-install').addEventListener('click',async()=>{
  if(!confirm('Install an Apache-2.0 offline embedding model for improved private memory recall? One-time download required.'))return;
  ui('memory-embeddings-status').textContent='Installing neural memory embeddings locally…';
  ui('memory-embeddings-install').disabled=true;
  try{
    const state=await api.installEmbeddings();
    if(!state.ready)toast(state.error||'Semantic model installation was not completed');
  }catch(error){toast('Could not install semantic model: '+error.message);}
  await updateMemoryDetails();
});
ui('reset-personal-memory').addEventListener('click',async()=>{
  if(!confirm('Delete ALL saved conversations, episodes, approved facts, pending memories and relationship history?'))return;
  if(!confirm('This cannot be undone. Permanently reset all Relay personal memory?'))return;
  const response=await api.resetAllPersonalMemory();
  if(!response.ok){toast('Could not reset memory');return;}
  ui('conversation').replaceChildren();
  message('Memory reset. This is a new conversation. ♡');
  resetMemoryEditor();
  await updateMemories();
  toast('All Relay personal memory erased.');
});
ui('erase-memories').addEventListener('click', async () => {
  if (!confirm('Permanently erase all Mya memory notes?')) return;
  await api.clearMemories();
  resetMemoryEditor();
  await updateMemories();
  toast('Saved memories erased.');
});
api.onObservationStopped(() => {
  setWatching(false);
  ui('observation').textContent = 'Screen observation is disabled.';
});
ui('avatar-stage').addEventListener('wheel', event => {
  if (!character || desktopModeActive) return;
  event.preventDefault();
  const zoom = Math.sign(event.deltaY) * 0.14;
  camera.position.z = Math.max(modelCenter.z + 0.5, camera.position.z + zoom * viewportDistance);
}, { passive: false });
let pointerX = null;
ui('avatar-stage').addEventListener('pointerdown', event => { if (!desktopModeActive) pointerX = event.clientX; });
ui('avatar-stage').addEventListener('pointermove', event => {
  if (desktopModeActive || pointerX === null || !character) return;
  const diff = event.clientX - pointerX;
  pointerX = event.clientX;
  characterYaw += diff * 0.013;
  rotateAvatarManual(character,avatarBaseQuaternion,manualAvatarFlip,characterYaw);
});
window.addEventListener('pointerup', () => { pointerX = null; });
window.addEventListener('beforeunload', () => { neuralVoicePlayer.dispose(); speechSession.cancel(); mic.cancel(); });
(async () => {
  try {
    await loadSettings();
    await refreshNeuralVoice();
    await refreshListeningStatus();
    await refreshVisionStatus();
    await refreshEngineStatus();
    showBrainProgress(await api.brainInstallStatus());
    setInterval(refreshEngineStatus, 2200);
    await loadModel();
    await updateMemories();
  } catch (error) { toast('Initialization error: ' + error.message); }
})();
