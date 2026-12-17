'use strict';
// Desktop positions use Electron device-independent pixels, not physical pixels.
const clamp=(x,min,max)=>Math.max(min,Math.min(max,x));
function taskbarSurface(display,bounds,pose='stand'){
 const b=display.bounds,w=display.workArea;
 const width=Math.min(b.width,bounds.width),height=Math.min(b.height,bounds.height);
 const edge=w.y+w.height;
 // Only a horizontal bottom taskbar is a valid floor. With auto-hide, the
 // bottom display edge is used; never treat a side or top taskbar as ground.
 const min=w.x,max=w.x+w.width-width;
 if(max-min<30||height<100)return null;
 // One fixed overlay origin for all poses. Moving the entire window during a
 // sit/stand change makes the avatar jump and causes Windows resize jitter.
 const y=Math.round(b.y+b.height-height);
 return {min,max,edge,width,height,y,anchor:clamp((edge-y)/height,0,1)};
}
class TaskbarRoam{
 constructor({min,max,x,now=0,random=Math.random}){
  this.min=min;this.max=max;this.x=clamp(x,min,max);this.random=random;this.last=now;
  this.direction=this.x>(min+max)/2?-1:1;
  this.pose='walk';this.until=now+this.duration(4500,10000);
 }
 duration(min,max){return min+this.random()*(max-min);}
 tick(now){
  const dt=clamp((now-this.last)/1000,0,.1);this.last=now;
  let changed=false,turned=false;
  if(this.pose==='walk'){
   this.x=clamp(this.x+this.direction*70*dt,this.min,this.max);
   if(this.x===this.min||this.x===this.max){
    this.direction=this.x===this.min?1:-1;turned=true;
    this.until=Math.min(this.until,now);
   }
  }
  if(now>=this.until){
   changed=true;
   if(this.pose==='walk'){this.pose='stand';this.until=now+this.duration(1800,4000);}
   else if(this.pose==='stand'){this.pose='sit';this.until=now+this.duration(9000,22000);}
   else if(this.pose==='sit'){this.pose='rise';this.until=now+this.duration(1800,3500);}
   else {this.pose='walk';this.until=now+this.duration(4500,10000);}
  }
  return {x:this.x,direction:this.direction,pose:this.pose,changed,turned};
 }
}
module.exports={taskbarSurface,TaskbarRoam};
