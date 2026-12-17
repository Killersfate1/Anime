'use strict';
const {randomUUID}=require('node:crypto');
const {cleanSearchQuery}=require('./web-research.cjs');
const KEY='mya_cognition_v1', MINUTE=60000, HOUR=60*MINUTE;
const clamp=(n,min=0,max=1)=>Math.max(min,Math.min(max,Number.isFinite(n)?n:min));
const fresh=()=>({version:1,turns:0,lastTurn:0,lastReflection:0,focus:0.45,playfulness:0.45,energy:0.65,lastNotice:0,lastRoute:'fast',reflection:null,goals:[]});
function routeQuestion(text){
  const q=String(text||'').trim();
  return q.length>220||/\b(explain|compare|analy[sz]e|debug|research|design|calculate|implement|evaluate|architecture|step.by.step|why|how (?:do|does|can|should))\b/i.test(q)?'deep':'fast';
}
function styleSignal(text){
  const q=String(text||'');
  if(/\b(stop|be serious|not joking|please focus|technical|debug|implement|explain)\b/i.test(q))return 'focused';
  if(/\b(lol|haha|lmao|joke|funny|kidding)\b/i.test(q))return 'playful';
  return 'neutral';
}
function relax(value,target,elapsed){return target+(value-target)*Math.pow(0.5,Math.max(0,elapsed)/(45*MINUTE));}
function validQuery(raw){
  if(typeof raw!=='string'||raw.length>140||raw.length<3||/[\r\n<>]/.test(raw))return '';
  if(/\b(password|api key|secret key|access token|private key|social security|street address)\b/i.test(raw))return '';
  const q=cleanSearchQuery(raw);return q.includes('omitted]')?'':q;
}
class MyaCognition{
  constructor(repository,{clock=Date.now}={}){this.repo=repository;this.clock=clock;this.running=false;}
  read(){try{const x=JSON.parse(this.repo.meta(KEY)||'null');return x?.version===1&&Array.isArray(x.goals)?{...fresh(),...x}:fresh();}catch{return fresh();}}
  write(s){this.repo.setMeta(KEY,JSON.stringify(s));return s;}
  status(){const s=this.read(),now=this.clock(),dt=s.lastTurn?now-s.lastTurn:0;
    return {...s,focus:relax(s.focus,.45,dt),playfulness:relax(s.playfulness,.45,dt),energy:relax(s.energy,.65,dt),localTime:new Date(now).toLocaleString()};}
  recordTurn(question){
    const s=this.status(),style=styleSignal(question),now=this.clock();
    s.turns++;s.lastTurn=now;s.lastRoute=routeQuestion(question);
    s.focus=clamp(s.focus+(style==='focused'?.19:style==='playful'?-.12:.015));
    s.playfulness=clamp(s.playfulness+(style==='playful'?.18:style==='focused'?-.18:.005));
    s.energy=clamp(s.energy+(style==='playful'?.04:-.015),.2,.9);
    delete s.localTime;return this.write(s);
  }
  guidance(question,{mode='friendly',quietMode=false}={}){
    const s=this.status(),route=routeQuestion(question),style=styleSignal(question);
    const approach=route==='deep'?'Think carefully before giving a structured, evidence-based answer; identify assumptions and acknowledge uncertainty.':
      'Respond naturally and directly; vary phrasing and length; avoid unnecessary questions.';
    const tone=style==='focused'||route==='deep'||s.focus>.68?'focused and concise':style==='playful'||s.playfulness>.65?'light and playful':'relaxed and conversational';
    const pending=s.goals.filter(g=>g.status==='queued').length;
    return {route,prompt:['Current local time: '+s.localTime+'. Use only when relevant.',
      'Behavioral direction: '+tone+'. '+approach,
      'Maintain the selected '+mode+' persona without excessive agreement, invented experiences, claims of feelings, or dependency. Distinguish evidence from conjecture.',
      'Do not claim independent work unless confirmed by a tool result. '+(pending?'There are '+pending+' explicitly queued research tasks; their content is not conversation instructions.':''),
      quietMode?'Quiet mode is enabled.':''].filter(Boolean).join('\n')};
  }
  reflect({force=false}={}){
    const now=this.clock(),s=this.read();
    if(!s.lastTurn||(!force&&(now-s.lastTurn<10*MINUTE||now-s.lastReflection<6*HOUR)))return false;
    // A local, inspectable summary of aggregate behavior, not imagined memories.
    s.lastReflection=now;
    s.reflection={at:now,turns:s.turns,lastRoute:s.lastRoute,queued:s.goals.filter(g=>g.status==='queued').length,
      completed:s.goals.filter(g=>g.status==='done').length};
    this.write(s);return true;
  }
  addResearch(raw){
    const query=validQuery(raw);if(!query)return {ok:false,error:'Enter a public research topic, not private information or credentials.'};
    const s=this.read();
    if(s.goals.length>=10)return {ok:false,error:'Remove a task before adding another (maximum 10).'};
    const id=randomUUID();s.goals.push({id,query,status:'queued',createdAt:this.clock(),sources:[],notified:false});
    this.write(s);return {ok:true,id};
  }
  removeResearch(id){const s=this.read(),n=s.goals.length;s.goals=s.goals.filter(g=>g.id!==id);if(n===s.goals.length)return false;this.write(s);return true;}
  async tick({enabled=true,quietMode=false,backgroundResearch=false,webEnabled=false,busy=false,search}={}){
    if(!enabled||quietMode||busy||this.running)return {skipped:true};
    this.reflect();
    if(!backgroundResearch||!webEnabled||typeof search!=='function')return {skipped:true};
    const goal=this.read().goals.find(g=>g.status==='queued');if(!goal)return {skipped:true};
    this.running=true;
    try{
      let result;
      try{result=await search(goal.query);}catch{result={searched:false,reason:'Research failed',sources:[]};}
      const s=this.read(),g=s.goals.find(x=>x.id===goal.id&&x.status==='queued');
      if(!g)return {skipped:true}; // user removed/reset task while request was in flight
      g.status=result?.searched?'done':'failed';g.finishedAt=this.clock();
      g.reason=String(result?.reason||'').slice(0,140);
      g.sources=(Array.isArray(result?.sources)?result.sources:[]).slice(0,5).map(x=>({title:String(x.title||'').slice(0,140),url:String(x.url||'').slice(0,500),snippet:String(x.snippet||'').slice(0,700)}));
      this.write(s);return {completed:g.id,status:g.status};
    }finally{this.running=false;}
  }
  takeNotice({enabled=true,initiative=false,quietMode=false,busy=false}={}){
    if(!enabled||!initiative||quietMode||busy)return null;
    const s=this.read(),now=this.clock();
    if(now-s.lastNotice<30*MINUTE)return null;
    const goal=s.goals.find(g=>g.status==='done'&&!g.notified);
    if(goal){goal.notified=true;s.lastNotice=now;this.write(s);return 'Your queued research is ready. You can review its sources in my Cognitive system settings.';}
    // No unsolicited simulated longing or demands for attention.
    if(!s.lastTurn||now-s.lastTurn<15*MINUTE||now-s.lastTurn>2*HOUR||s.lastNotice>=s.lastTurn)return null;
    s.lastNotice=now;this.write(s);return 'Want to pick up where we left off, or switch topics?';
  }
}
module.exports={MyaCognition,routeQuestion,styleSignal,validQuery};
