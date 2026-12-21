'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {classifyTurn,naturalTurnPolicy,acceptableNaturalReply,generateNaturalReply}=require('./natural-dialogue.cjs');
const {buildMyaPrompt,selectRecentDialogue}=require('./mya-personality.cjs');
const {ConversationManager}=require('./relay-core/conversation-manager.cjs');
const pair=(q,a)=>[{role:'user',content:q},{role:'assistant',content:a}];
const prompt=[{role:'system',content:'Mya, talk naturally.'},...pair('My dog is called Pip.','Pip is a great name.'),{role:'user',content:'Guess what?'}];

test('conversational turns distinguish greetings, acknowledgments, corrections and substantive work',()=>{
  for(const [q,k] of [
    ['Hey Mya!','greeting'],['how are you?','greeting'],['thanks','acknowledgment'],
    ['no','acknowledgment'],['I meant the other one','repair'],['you keep repeating yourself','repair'],
    ['why?','followup'],['tell me more','followup'],['I had a rough day','social'],
    ['Explain the architecture','substantive'],['why is the websocket disconnecting?','substantive'],
    ['Do you remember my birthday?','substantive']
  ])assert.equal(classifyTurn(q),k,q);
});
test('short social turns use natural pacing without limiting explicit explanations',()=>{
  const ack=naturalTurnPolicy('yeah',400,.9);
  assert.ok(ack.brief&&ack.budget<75);
  assert.match(ack.prompt,/do not automatically restart/i);
  const normal=naturalTurnPolicy('I had a rough day',400,.9);
  assert.ok(normal.brief);assert.match(normal.prompt,/specific thing/);
  const tech=naturalTurnPolicy('Explain this issue',760,.9);
  assert.equal(tech.brief,false);assert.equal(tech.budget,760);
  const follow=naturalTurnPolicy('continue',760,.9,pair('Explain a technical concept','First, the overview.'));
  assert.equal(follow.brief,false);assert.equal(follow.budget,760);
  assert.equal(naturalTurnPolicy('Do you remember my birthday?',200).lookupMemory,true);
  assert.equal(naturalTurnPolicy('why?',400).lookupMemory,false);
});
test('the prompt asks for grounded conversational personality in every mode',()=>{
  for(const mode of ['girlfriend','best_friend','gaming_partner','productivity','friendly']){
    const p=buildMyaPrompt({mode});
    assert.match(p,/Carry forward the current topic/);
    assert.match(p,/not.*automatic questions/i);
    assert.match(p,/never invent shared experiences/i);
  }
});
test('distinct user details survive identical assistant replies and a longer recent history',()=>{
  const history=[...pair('Pip is my dog','Got it.'),...pair('My meeting is tomorrow','Got it.')];
  assert.deepEqual(selectRecentDialogue(history,500),history);
  const longer=Array.from({length:12},(_,i)=>pair('detail '+i,'answer '+i)).flat();
  assert.equal(selectRecentDialogue(longer,10000).length,24);
});
test('a recent oversized response is shortened instead of dropping the whole topic',()=>{
  const history=pair('Tell me about this topic','Long answer '.repeat(1000));
  const recent=selectRecentDialogue(history,200);
  assert.equal(recent.length,2);assert.equal(recent[0].content,'Tell me about this topic');
  assert.ok(recent[1].content.length+recent[0].content.length<=200);
});
test('greeting, acknowledgment and follow-up history remain available without a memory lookup',async()=>{
  let recalls=0,readLimit=0;
  const history=Array.from({length:12},(_,i)=>pair('user '+i,'reply '+i)).flat();
  const manager=new ConversationManager({
    repository:{listConversations:()=>[{id:'existing'}],messages:(id,limit)=>{assert.equal(id,'existing');readLimit=limit;return history.slice(-limit);}},
    retriever:{retrieve:async()=>{recalls++;return[];}},extractor:{},relationship:{status:()=>({})}
  });
  const r=await manager.prepare('hey',{limit:6,historyLimit:24,retrieveMemory:false});
  assert.equal(recalls,0);assert.equal(readLimit,24);assert.equal(r.history.length,24);assert.equal(r.conversationId,'existing');
  await manager.prepare('specific question',{limit:6,historyLimit:24});assert.equal(recalls,1);
});
test('ordinary short phrases can repeat but a canned long response to a different message is rejected',()=>{
  const answer='I am so ready to chat with you right now.';
  assert.equal(acceptableNaturalReply(answer,'new topic',pair('old topic',answer)),false);
  assert.equal(acceptableNaturalReply(answer,'old topic',pair('old topic',answer)),true);
  assert.equal(acceptableNaturalReply('Of course.','new topic',pair('old topic','Of course.')),true);
  assert.equal(acceptableNaturalReply('*smiles warmly*','hello',[]),false);
  assert.equal(acceptableNaturalReply('Assistant: hello','hello',[]),false);
});
test('short-turn repair retries with the actual preceding conversation, not a scripted alternative',async()=>{
  const repeated='I am so ready to chat with you right now.';
  const history=pair('Old topic',repeated);let calls=0;
  const res=await generateNaturalReply({messages:prompt,question:'Guess what?',history,policy:naturalTurnPolicy('Guess what?',160),generate:async msgs=>{
    calls++;
    assert.deepEqual(msgs.slice(1),prompt.slice(1));
    if(calls===2)assert.match(msgs[0].content,/fresh words/);
    return calls===1?repeated:'You sound like something good happened.';
  }});
  assert.equal(calls,2);assert.equal(res.retried,true);assert.equal(res.text,'You sound like something good happened.');
});
test('failed drafts do not become a canned greeting or narrative',async()=>{
  const r=await generateNaturalReply({messages:prompt,question:'hi',history:[],policy:naturalTurnPolicy('hi',100),generate:async()=>'<think>internal reasoning</think>'});
  assert.equal(r.text,'');assert.equal(r.retried,true);
});
test('cancelled turns cannot emit a reply after the model returns',async()=>{
  const abort=new AbortController();
  await assert.rejects(generateNaturalReply({messages:prompt,question:'hi',history:[],policy:naturalTurnPolicy('hi',100),signal:abort.signal,generate:async()=>{abort.abort();return 'Hi!';}}),/interrupted/);
});
