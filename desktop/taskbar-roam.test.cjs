'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {taskbarSurface,TaskbarRoam}=require('./taskbar-roam.cjs');
test('bottom taskbar floor uses work area and preserves screen bounds',()=>{
 const d={bounds:{x:-1920,y:0,width:1920,height:1080},workArea:{x:-1920,y:0,width:1920,height:1032}};
 const s=taskbarSurface(d,{width:340,height:500});
 assert.equal(s.edge,1032);assert.equal(s.min,-1920);assert.equal(s.max,-340);assert.equal(s.y,580);assert.equal(s.anchor,.904);
 const seat=taskbarSurface(d,{width:340,height:500},'sit');assert.equal(seat.y,s.y);assert.equal(seat.anchor,s.anchor);
});
test('roaming walks, pauses, sits, rises and walks without teleporting',()=>{
 const r=new TaskbarRoam({min:0,max:1500,x:500,now:0,random:()=>0});
 let s=r.tick(100);assert.equal(s.x,507);assert.equal(s.pose,'walk');
 s=r.tick(4500);assert.equal(s.pose,'stand');const x=s.x;
 s=r.tick(6300);assert.equal(s.pose,'sit');assert.equal(s.x,x);
 s=r.tick(15300);assert.equal(s.pose,'rise');assert.equal(s.x,x);
 s=r.tick(17100);assert.equal(s.pose,'walk');assert.equal(s.x,x);
});
test('edge reversal, bounded frame delta, and small display handling',()=>{
 const r=new TaskbarRoam({min:0,max:100,x:1,random:()=>0});r.direction=-1;
 const s=r.tick(10000);assert.equal(s.x,0);assert.equal(s.direction,1);assert.equal(s.pose,'stand');
 assert.equal(taskbarSurface({bounds:{x:0,y:0,width:320,height:600},workArea:{x:0,y:0,width:320,height:550}},{width:340,height:500}),null);
});

test('the floor anchor is invariant across all roaming poses',()=>{
 const d={bounds:{x:0,y:0,width:2560,height:1440},workArea:{x:0,y:0,width:2560,height:1392}};
 const b={width:340,height:500};const s=taskbarSurface(d,b,'walk');
 for(const pose of ['stand','sit','rise'])assert.equal(JSON.stringify(taskbarSurface(d,b,pose)),JSON.stringify(s));
});
