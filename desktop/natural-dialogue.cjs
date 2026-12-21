'use strict';
const {greetingKind,knownDialogueLoop,repeatedLongReply}=require('./dialogue-guard.cjs');

const normalize=text=>String(text||'').toLowerCase().replace(/[’]/g,"'").replace(/[^\p{L}\p{N}' ]+/gu,' ').replace(/\s+/g,' ').trim();
const wordCount=text=>normalize(text).split(' ').filter(Boolean).length;
const detailed=/\b(explain|compare|step.by.step|write|build|implement|debug|calculate|troubleshoot|research|look up|search|find|list|summarize|translate|how (?:do|can|should|does)|what (?:is|are) the|give me|tell me about)\b/i;
function classifyTurn(text){
  const q=String(text||'').trim(),s=normalize(q),n=wordCount(q);
  if(greetingKind(q))return 'greeting';
  if(s==='no'||s==='yep')return 'acknowledgment';
  if(/^(?:no(?:\s|$)|wait(?:\s|$)|actually(?:\s|$)|not exactly|that's not|that is not|i meant|i mean|you misunderstood|you keep (?:saying|repeating)|you got that wrong|stop (?:saying|repeating|calling)|i already (?:told|said))/.test(s)&&n<=36)return 'repair';
  if(/^(?:yes|yeah|yep|yup|nah|nope|ok|okay|alright|sure|right|exactly|thanks|thank you|got it|cool|nice|lol|haha|lmao|fair enough|sounds good)(?:\s+(?:mya|baby|babe|though|then|so|that's good|i guess))?$/.test(s))return 'acknowledgment';
  if(/^(?:why(?: (?:is that|not|though|would that be))?|how come|really|seriously|and then|so what|what happened next|go on|continue|tell me more|what do you mean|which one|what about (?:that|it|them|this)|do you remember)$/.test(s))return 'followup';
  if(/^why\b|^do you remember\b/.test(s))return 'substantive';
  if(detailed.test(s)||q.length>180)return 'substantive';
  if(/^(?:what|when|where|who|which|how many|how much|how long|can you|could you|would you|should i|is it|are there)\b/.test(s)&&!/^what(?:'s| is) up\b/.test(s)&&!/^what (?:do you think|are you up to|are you doing|would you say|do you like|do you want)\b/.test(s))return 'substantive';
  return 'social';
}
function naturalTurnPolicy(question,standardBudget,talkativeness=.9,history=[]){
  const kind=classifyTurn(question),t=Math.min(1,Math.max(0,Number.isFinite(talkativeness)?talkativeness:.9));
  const previousUser=history.slice().reverse().find(m=>m?.role==='user')?.content||'';
  const continuingDetail=['followup','repair'].includes(kind)&&classifyTurn(previousUser)==='substantive';
  const brief=kind!=='substantive'&&!continuingDetail&&!(kind==='repair'&&detailed.test(question));
  const directions={
    greeting:'Return the greeting in the same conversational relationship. If it follows a real ongoing topic, you may naturally pick up on it, but do not force a recap or invent an activity.',
    repair:'Treat this as a correction to the preceding dialogue. Accept a correction promptly, change course, and avoid defending or repeating the mistake. A brief clarification is appropriate only if the correction is genuinely ambiguous.',
    acknowledgment:'An acknowledgment can stand on its own. A brief reaction is enough; do not automatically restart the conversation with another question.',
    followup:'Connect the reply to the immediately preceding exchange. Interpret pronouns and brief references from that exchange. If the referent is missing, ask one specific clarifying question rather than inventing a new topic.',
    social:'React to the specific thing the user just said before adding your own take. Match their mood and pacing. If they share a feeling or story, respond to it without turning it into a lesson, interview, diagnosis, or generic motivational speech.',
    substantive:'Answer the request with the detail it needs. Sound like a knowledgeable person talking naturally, not a scripted character. Prioritize accuracy.'
  };
  return {
    kind,brief,lookupMemory:!['greeting','acknowledgment','followup'].includes(kind)&&(kind!=='repair'||wordCount(question)>6),
    budget:brief?Math.min(standardBudget,kind==='acknowledgment'?Math.round(28+t*27):Math.round(80+t*90)):standardBudget,
    temperature:brief?.78:.54,
    prompt:directions[kind]+(continuingDetail?' Continue the prior substantive explanation with whatever detail the follow-up requires.':'')
  };
}
function acceptableNaturalReply(answer,question,history=[]){
  const text=String(answer||'').trim(),a=normalize(text);
  if(!text||!a||text.length>1400||knownDialogueLoop(text)||/<\/?(?:think|assistant|user|system)>/i.test(text)||/(?:^|\n)\s*(?:user|assistant|system|mya):\s/i.test(text))return false;
  // A short answer such as yes, no, or thanks can legitimately repeat.
  const pairs=[];
  for(let i=0;i+1<history.length;i+=2)if(history[i]?.role==='user'&&history[i+1]?.role==='assistant')pairs.push([history[i],history[i+1]]);
  const unrelated=pairs.slice(-5).filter(([u])=>normalize(u.content)!==normalize(question)).map(([,r])=>r.content);
  if(repeatedLongReply(text,unrelated))return false;
  if(wordCount(a)>=6&&unrelated.some(r=>normalize(r)===a))return false;
  const opening=a.split(' ').slice(0,6).join(' ');
  if(wordCount(a)>=9&&unrelated.filter(r=>normalize(r).split(' ').slice(0,6).join(' ')===opening).length>=2)return false;
  // An entire stage direction is not a conversational turn.
  if(/^\s*\*[^*]+\*\s*$/.test(text))return false;
  return true;
}
async function generateNaturalReply({messages,question,history,policy,generate,signal}){
  // Short turns are validated before any text/audio is emitted. The second
  // attempt has the same pertinent history, rather than resetting the chat.
  for(let attempt=0;attempt<2;attempt++){
    if(signal?.aborted)throw Error('Conversation interrupted');
    const prompt=attempt?messages.map((m,i)=>i===0?{...m,content:m.content+'\nThe last draft was repetitive or malformed. Answer the newest turn in fresh words, staying with the current subject. No narration or role labels.'}:m):messages;
    const response=String(await generate(prompt,{numPredict:policy.budget,temperature:attempt?.52:policy.temperature,sampling:{top_p:.92,top_k:40,repeat_penalty:1.13}})||'').trim();
    if(signal?.aborted)throw Error('Conversation interrupted');
    if(acceptableNaturalReply(response,question,history))return {text:response,retried:attempt>0};
  }
  // Do not pretend that a canned greeting is a generated conversation.
  return {text:'',retried:true};
}
module.exports={classifyTurn,naturalTurnPolicy,acceptableNaturalReply,generateNaturalReply};
