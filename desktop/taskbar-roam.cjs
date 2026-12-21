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
 constructor({min,max,x,now=0,random=Math.random,startSeated=false}){
  this.min=min;this.max=max;this.x=clamp(x,min,max);this.random=random;this.last=now;
  this.direction=this.x>(min+max)/2?-1:1;
  this.pose=startSeated?'rise':'walk';this.walkStarted=now;
  this.until=now+(startSeated?900:this.duration(4500,10000));
 }
 duration(min,max){return min+this.random()*(max-min);}
 tick(now){
  const elapsed=clamp(now-this.last,0,100);this.last=now;
  const dt=elapsed/1000;
  let changed=false,turned=false;
  if(this.pose==='walk'){
   // Ease into and out of walking over the animation crossfade.
   // Bound integration after a compositor/main-loop stall.
   const sample=now-elapsed/2;
   const ramp=clamp(Math.min((sample-this.walkStarted)/300,(this.until-sample)/300),0,1);
   const distance=this.direction===1?this.max-this.x:this.x-this.min;
   const edgeSpeed=Math.sqrt(Math.max(0,2*240*distance));
   const speed=Math.min(70*ramp,edgeSpeed);
   this.x=clamp(this.x+this.direction*speed*dt,this.min,this.max);
   if(distance<=0.75&&ramp>0&&elapsed>0)this.x=this.direction===1?this.max:this.min;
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
   else {this.pose='walk';this.walkStarted=now;this.until=now+this.duration(4500,10000);}
  }
  return {x:this.x,direction:this.direction,pose:this.pose,changed,turned};
 }
}
module.exports={taskbarSurface,TaskbarRoam};
