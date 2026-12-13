'use strict';
const fs=require('node:fs'),path=require('node:path');
const manifest=require('./animation-manifest.json');
function animationPath(name) {
  if(!Object.hasOwn(manifest,name)) return null;
  const entry=manifest[name];
  const folder=entry.source==='synty'?'Synty/AnimationBaseLocomotion/Animations/Polygon/Feminine':'KAWAII_ANIMATIOMS_100/Assets/Animations';
  const development=path.join(__dirname,'..','Assets',folder,entry.file);
  return fs.existsSync(development)?development:path.join(process.resourcesPath||__dirname,'runtime','animations',name+'.fbx');
}
function animationList(){return Object.keys(manifest).filter(name=>fs.existsSync(animationPath(name)));}
function readAnimation(name){
  const file=animationPath(name);if(!file||!fs.existsSync(file))return null;
  const bytes=fs.readFileSync(file);if(bytes.length>30*1024*1024)throw Error('Animation clip is too large');
  return {...manifest[name],name,bytes:Uint8Array.from(bytes)};
}
module.exports={animationPath,animationList,readAnimation};
