import test from 'node:test';
import assert from 'node:assert/strict';
import {MyaContinuousConversation,createCaptureAudioContext} from './continuous-conversation.mjs';
const tick=()=>new Promise(resolve=>setImmediate(resolve));
test('microphone analysis requests a silent audio sink instead of the speakers',async()=>{
  let requested;
  class FakeAudioContext { constructor(options){requested=options;this.sinkId=options.sinkId;} }
  const context=await createCaptureAudioContext(FakeAudioContext);
  assert.equal(requested.sampleRate,16000);
  assert.deepEqual(context.sinkId,{type:'none'});
});
test('microphone capture uses setSinkId when the constructor ignores the silent sink',async()=>{
  class FakeAudioContext {
    constructor(){this.sinkId='';}
    async setSinkId(value){this.sinkId=value;}
  }
  const context=await createCaptureAudioContext(FakeAudioContext);
  assert.deepEqual(context.sinkId,{type:'none'});
});
function feed(mic,level,ms) { for(let i=0;i<ms/20;i++) mic.acceptAudio(new Float32Array(320).fill(level)); }
function setup(transcribe,onText=()=>{}) {
  const errors=[], starts=[];
  const mic=new MyaContinuousConversation({transcribeMicrophone:transcribe,disarmMicrophone(){},cancelTranscription(){}},
    {onText,onError:e=>errors.push(e.message),onSpeechStart:()=>starts.push(true)});
  mic.state='listening'; return {mic,errors,starts};
}
test('continuous audio retains onset, interrupts, and transcribes another turn during a pending reply',async()=>{
  const wavs=[],texts=[];
  const {mic,starts}=setup(async wav=>{wavs.push(wav);return {text:'turn '+wavs.length};},text=>{texts.push(text);return new Promise(()=>{});});
  feed(mic,0,300); feed(mic,0.1,400); feed(mic,0,800); await tick();
  feed(mic,0.2,400); feed(mic,0,800); await tick();
  assert.equal(starts.length,2); assert.deepEqual(texts,['turn 1','turn 2']);
  const view=new DataView(wavs[0].buffer); let voiced=0;
  for(let i=44;i<view.byteLength;i+=2) if(Math.abs(view.getInt16(i,true))>100) voiced++;
  assert.equal(voiced,6400,'all 400ms of speech survives the VAD startup delay');
  assert.equal(mic.state,'listening'); await mic.stop();
});
test('overlapping recognition serializes both turns without losing the new recording',async()=>{
  let finish; const requests=[],texts=[];
  const {mic}=setup(wav=>{requests.push(wav);return requests.length===1?new Promise(r=>finish=r):Promise.resolve({text:'second'});},text=>texts.push(text));
  feed(mic,0.1,400);feed(mic,0,800);
  feed(mic,0.1,400);feed(mic,0,800);
  assert.equal(requests.length,1); finish({text:'first'}); await tick();
  assert.equal(requests.length,2);assert.deepEqual(texts,['first second']);await mic.stop();
});
test('stop suppresses stale transcripts and releases all capture resources',async()=>{
  let finish;const texts=[],events=[];
  const {mic}=setup(()=>new Promise(r=>finish=r),text=>texts.push(text));
  mic.stream={getTracks:()=>[{stop:()=>events.push('track')}]};
  mic.context={close:async()=>events.push('context')};
  mic.node={port:{},disconnect:()=>events.push('node')};
  feed(mic,0.1,400);feed(mic,0,800); await mic.stop();finish({text:'stale'});await tick();
  assert.deepEqual(texts,[]);assert.deepEqual(events,['node','track','context']);assert.equal(mic.state,'idle');
});
test('noise is discarded and long speech is bounded to the recognizer limit',async()=>{
  const wavs=[];const {mic}=setup(async wav=>{wavs.push(wav);return {text:''};});
  feed(mic,0.1,140); feed(mic,0,800); await tick();assert.equal(wavs.length,0);
  feed(mic,0.1,30000);feed(mic,0,800);await tick();
  assert.ok(wavs.length>=2);assert.ok(wavs.every(w=>w.length<=44+16000*16*2));await mic.stop();
});

test('unrecognized sound resumes paused speech without stopping the reply',async()=>{
  const events=[];
  const mic=new MyaContinuousConversation({transcribeMicrophone:async()=>({text:''}),disarmMicrophone(){},cancelTranscription(){}},
    {onSpeechStart:()=>events.push('pause'),onSpeechRejected:()=>events.push('resume'),onText:()=>events.push('interrupt')});
  mic.state='listening';
  feed(mic,0.1,140);feed(mic,0,800);await tick();
  feed(mic,0.1,400);feed(mic,0,800);await tick();
  assert.deepEqual(events,['pause','resume','pause','resume']);
  await mic.stop();
});
test('stopping while microphone permission is pending cannot activate capture later',async()=>{
  let resolveArm;const events=[];
  const mic=new MyaContinuousConversation({armMicrophone:()=>new Promise(r=>resolveArm=r),disarmMicrophone:()=>events.push('disarm'),cancelTranscription(){}},
    {onStatus:s=>events.push(s),onError:e=>events.push(e.message)});
  const starting=mic.start();await mic.stop();resolveArm(true);await starting;
  assert.equal(mic.state,'idle');assert.equal(mic.stream,null);assert.ok(!events.includes('listening'));
});

test('capture survives denied silent sink and falls back to hardware rate',async()=>{
  class FakeAudioContext {
    constructor(options){if(options)throw Error('Unsupported sample rate');this.sampleRate=48000;this.sinkId='';}
    async setSinkId(){throw Error('Permission denied');}
  }
  const context=await createCaptureAudioContext(FakeAudioContext);
  assert.equal(context.sampleRate,48000);
});
test('empty recognition is normal and another utterance still works',async()=>{
  let attempts=0;const texts=[];
  const {mic,errors}=setup(async()=>++attempts===1?{error:'I could not hear clear speech. Try speaking again.'}:{text:'hello'},text=>texts.push(text));
  feed(mic,0.1,400);feed(mic,0,800);await tick();
  feed(mic,0.1,400);feed(mic,0,800);await tick();
  assert.deepEqual(errors,[]);assert.deepEqual(texts,['hello']);await mic.stop();
});
test('idle stop keeps an already loaded local model warm',async()=>{
  let canceled=0;
  const mic=new MyaContinuousConversation({disarmMicrophone(){},cancelTranscription(){canceled++;}});
  mic.state='listening';await mic.stop();assert.equal(canceled,0);
});
test('live meter updates from incoming PCM and resets on stop',async()=>{
  const levels=[];
  const mic=new MyaContinuousConversation({disarmMicrophone(){}},{onLevel:x=>levels.push(x)});
  mic.state='listening';feed(mic,0.02,160);
  assert.ok(levels.some(x=>x>0.019));await mic.stop();assert.equal(levels.at(-1),0);
});

test('speaker leakage and streaming gaps do not interrupt speech in stable playback mode',async()=>{
  let playing=true,transcriptions=0;const texts=[],starts=[],levels=[],states=[];
  const mic=new MyaContinuousConversation({transcribeMicrophone:async()=>{transcriptions++;return {text:'actual user'};},disarmMicrophone(){}},
    {isPlaybackActive:()=>playing,onSpeechStart:()=>starts.push(true),onText:t=>texts.push(t),onLevel:v=>levels.push(v),onStatus:s=>states.push(s)});
  mic.state='listening';
  feed(mic,0.12,500);feed(mic,0,500);feed(mic,0.12,400);feed(mic,0,800);await tick();
  assert.equal(transcriptions,0);assert.equal(starts.length,0);assert.ok(levels.some(v=>v>0.1));assert.ok(states.includes('playback'));
  playing=false;feed(mic,0.12,300);feed(mic,0,100);await tick();
  assert.equal(starts.length,0);
  feed(mic,0.1,400);feed(mic,0,800);await tick();
  assert.equal(transcriptions,1);assert.deepEqual(texts,['actual user']);assert.equal(mic.state,'listening');
  await mic.stop();
});
test('stop clears playback suppression for the next listening session',async()=>{
  const mic=new MyaContinuousConversation({disarmMicrophone(){}},{isPlaybackActive:()=>true});
  mic.state='listening';feed(mic,0.1,400);assert.equal(mic.state,'playback');
  await mic.stop();assert.equal(mic.playbackBlocked,false);assert.equal(mic.playbackHoldUntil,0);
});

test('neural speech scores ignore loud non-speech, preserve soft speech and across a natural pause',async()=>{
  const wavs=[],texts=[],resets=[],starts=[],detectors=[];
  let probability=0;
  const mic=new MyaContinuousConversation({
    scoreAiriVad:async(samples,reset)=>{resets.push(reset);return {score:probability};},
    transcribeMicrophone:async wav=>{wavs.push(wav);return {text:'a whole sentence'};},disarmMicrophone(){}
  },{useAiriVad:()=>true,getSilenceMs:()=>720,onDetector:s=>detectors.push(s.mode),onSpeechStart:()=>starts.push(true),onText:t=>texts.push(t)});
  mic.state='listening';mic.configureDetector(16000);
  const feedNeural=async(level,score,count)=>{
    probability=score;
    for(let i=0;i<count;i++){mic.acceptAudio(new Float32Array(512).fill(level));await tick();}
  };
  await feedNeural(.2,.05,40);
  assert.equal(starts.length,0);assert.equal(wavs.length,0);
  await feedNeural(.004,.93,8);
  await feedNeural(0,.05,18);assert.equal(wavs.length,0);
  await feedNeural(.005,.65,6);
  await feedNeural(0,.02,23);
  await tick();
  assert.deepEqual(detectors,['AIRI Silero']);assert.equal(starts.length,1);
  assert.deepEqual(texts,['a whole sentence']);assert.equal(wavs.length,1);
  assert.equal(resets[0],true);assert.ok(resets.slice(1).every(v=>!v));
  await mic.stop();
});
test('verified own-playback echo resumes speech instead of issuing a new message',async()=>{
  const events=[];let playback='It is a beautiful day today David',attempts=0;
  const mic=new MyaContinuousConversation({transcribeMicrophone:async()=>({text:++attempts===1?'It is a beautiful day today':'Wait, please stop'}),disarmMicrophone(){}},
    {getPlaybackText:()=>playback,onSpeechStart:()=>events.push('pause'),onSpeechRejected:()=>events.push('resume'),onText:t=>events.push(t)});
  mic.state='listening';feed(mic,.1,400);feed(mic,0,800);await tick();
  playback='';feed(mic,.1,400);feed(mic,0,800);await tick();
  assert.deepEqual(events,['pause','resume','pause','Wait, please stop']);await mic.stop();
});
