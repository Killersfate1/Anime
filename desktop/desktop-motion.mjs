// Deadline-based frame pacing: preserve the fractional remainder instead of
// resetting the timer to the most recent RAF timestamp (which drops frames
// at 60/120 Hz whenever the browser timestamp is rounded slightly downward).
export class MotionCadence {
  constructor(){ this.next=null; this.period=null; }
  due(now,economy=false){
    const period=1000/(economy?30:60);
    if(this.next===null||this.period!==period){this.period=period;this.next=now+period;return true;}
    if(now+0.75<this.next)return false;
    this.next+=Math.max(1,Math.floor((now+0.75-this.next)/period)+1)*period;
    return true;
  }
}
export function easeSeat(value,seated,delta){
  const target=seated?1:0;
  const step=Math.max(0,Math.min(delta,.1))/.65;
  return target>value?Math.min(target,value+step):Math.max(target,value-step);
}
export function smoothPose(value){return value*value*(3-2*value);}
