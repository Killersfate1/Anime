const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {animationList,readAnimation}=require('./animation-assets.cjs');
test('existing Kawaii and Synty clips resolve through the allowlist and package completely',()=>{
 const names=animationList();assert.equal(names.length,22);
 for(const name of ['Idle','Wave','Talk','TalkAlt','LookAtHands','LeanForward','HandOnHip','BaseIdle','Walk','WalkIdle','Run','WalkStart','WalkStop']){
  const entry=readAnimation(name);assert.ok(entry.bytes.length>64);assert.equal(entry.source==='synty',/^(BaseIdle|Walk|Run)/.test(name));
 }
 assert.equal(readAnimation('../../settings.json'),null);
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'mya-animation-package-'));
 try{assert.equal(require('./prepare-runtime.cjs').prepareAnimationAssets(dir).length,22);assert.equal(fs.readdirSync(path.join(dir,'animations')).length,22);}
 finally{fs.rmSync(dir,{recursive:true,force:true});}
});
