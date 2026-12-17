'use strict';
// Keep the observed runaway scene out of prompts. Do not ban ordinary
// discussion of water, trees or creative writing.
function knownDialogueLoop(text){
 const s=String(text||'').toLowerCase().replace(/[’]/g,"'");
 const motifs=[
  /light (?:is )?reflecting off the water/,
  /trees (?:are )?silhouetted against the sky/,
  /(?:whole )?world is (?:waiting|holding its breath) for us/,
  /wanted to show you how much i(?:'ve| have) been waiting/
 ];
 return motifs.filter(r=>r.test(s)).length>=2;
}
function greetingKind(text){
 let s=String(text||'').toLowerCase().replace(/[’]/g,"'").replace(/[,.!?]/g,' ').replace(/\s+/g,' ').trim();
 s=s.replace(/\b(?:mya|maya|baby|babe|sweetheart|darling|honey|love|gorgeous)\b/g,' ').replace(/\s+/g,' ').trim();
 if(/^(?:(?:hey|hi|hello|yo|good morning|good evening|good afternoon) )?(?:how are you(?: doing)?|how's it going|how are things|how have you been|how's your day|what's up|whats up)$/.test(s))return 'checkin';
 if(/^(?:hey|hi|hello|yo|good morning|good evening|good afternoon)$/.test(s))return 'hello';
 return '';
}
function greetingPrompt(settings,kind){
 const flirt=Number.isFinite(settings.flirtation)?settings.flirtation:0.95;
 const warm=settings.personalityMode==='girlfriend'
  ?flirt>=0.75?'Confident, warm and witty; a playful comeback or light teasing is welcome when appropriate. Keep it non-graphic. Do not force a pet name or follow-up question.':flirt>=0.35?'Warm and playful; occasional affectionate teasing is fine.':'Warm, relaxed and friendly; avoid flirtation.'
  :'Friendly, natural tone.';
 return [
  'You are Mya, a local AI desktop companion. '+warm,
  kind==='checkin'?'Reply naturally to the user checking in with you.':'Return the greeting naturally.',
  'One or two short sentences. Do not invent scenery, a physical location, activities, feelings of longing, or what the user is doing. No roleplay or narration. Answer only the current message.'
 ].join(' ');
}
function normalized(text){return String(text||'').toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();}
function repeatedLongReply(text,previous=[]){
 const a=normalized(text);
 if(a.length<100)return false;
 const grams=s=>{const w=s.split(' '),out=new Set();for(let i=0;i<w.length-3;i++)out.add(w.slice(i,i+4).join(' '));return out;};
 const x=grams(a);
 for(const prior of previous){
  const b=normalized(prior);
  if(b.length<100)continue;
  const y=grams(b);let common=0;
  for(const g of x)if(y.has(g))common++;
  if(common>=8&&common/Math.min(x.size,y.size)>=0.72)return true;
 }
 return false;
}
function acceptableGreeting(text,previous=[]){
 const s=String(text||'').trim();
 return !!s&&s.length<=280&&!knownDialogueLoop(s)&&!repeatedLongReply(s,previous)&&!/\b(?:user|assistant|system):/i.test(s)&&!/<\/?think>/i.test(s);
}
async function generateGreeting({question,settings,kind,generate,signal,previous=[]}){
 const messages=[{role:'system',content:greetingPrompt(settings,kind)},{role:'user',content:question}];
 for(let attempt=0;attempt<2;attempt++){
  if(signal?.aborted)throw Error('Conversation interrupted');
  const answer=String(await generate(messages,{signal,numPredict:80,temperature:attempt?0.45:0.7,sampling:{top_p:0.9,top_k:40,repeat_penalty:1.15}})||'').trim();
  if(signal?.aborted)throw Error('Conversation interrupted');
  if(acceptableGreeting(answer,previous))return {text:answer,fallback:false};
 }
 // A bounded greeting fallback, not a substitute for general AI chat.
 return {text:kind==='checkin'?'I’m ready to chat. How are you doing?':'Hey! What are you up to?',fallback:true};
}
function openFreshDialogueOnce(manager,repository){
 const key='dialogue_loop_recovery_v1';
 if(repository.meta(key))return false;
 manager.startConversation();
 repository.setMeta(key,'done');
 return true;
}
module.exports={knownDialogueLoop,greetingKind,greetingPrompt,repeatedLongReply,acceptableGreeting,generateGreeting,openFreshDialogueOnce};
