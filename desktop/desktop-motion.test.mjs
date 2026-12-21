import test from 'node:test';
import assert from 'node:assert/strict';
import {MotionCadence,easeSeat,smoothPose} from './desktop-motion.mjs';
test('rounded 60 Hz timestamps do not halve the animation frame rate',()=>{
 const cadence=new MotionCadence();
 let rendered=0;
 for(let i=0;i<600;i++)if(cadence.due(Math.floor(i*1000/60*100)/100))rendered++;
 assert.equal(rendered,600);
});
test('120 Hz and 144 Hz displays retain a 60 fps target',()=>{
 for(const hz of [120,144]){
  const c=new MotionCadence();let rendered=0;
  for(let i=0;i<hz*10;i++)if(c.due(i*1000/hz))rendered++;
  assert.ok(Math.abs(rendered-600)<=1);
 }
});
test('economy remains 30 fps, changing mode and stalling do not burst frames',()=>{
 const c=new MotionCadence();let rendered=0;
 for(let i=0;i<600;i++)if(c.due(i*1000/60,true))rendered++;
 assert.equal(rendered,300);
 assert.equal(c.due(10000,false),true);
 assert.equal(c.due(10001,false),false);
 assert.equal(c.due(11000,false),true);
 assert.equal(c.due(11001,false),false);
});
test('seat easing remains bounded and reverses continuously',()=>{
 let value=0;
 for(let i=0;i<20;i++)value=easeSeat(value,true,1/60);
 assert.ok(value>0&&value<1);
 const halfway=smoothPose(value);
 const reversing=easeSeat(value,false,1/60);
 assert.ok(smoothPose(reversing)<halfway);
 for(let i=0;i<60;i++)value=easeSeat(value,true,1/60);
 assert.equal(value,1);
 for(let i=0;i<60;i++)value=easeSeat(value,false,1/60);
 assert.equal(value,0);
 assert.equal(smoothPose(0),0);assert.equal(smoothPose(1),1);
});
