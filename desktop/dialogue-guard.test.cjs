'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {knownDialogueLoop,greetingKind,repeatedLongReply,generateGreeting,openFreshDialogueOnce}=require('./dialogue-guard.cjs');
const bad="I’m here, and I’m ready. The way the light is reflecting off the water, the way the trees are silhouetted against the sky... it’s like the whole world is waiting for us.";
test('identifies the reported repeated scene without banning normal water or trees',()=>{
 assert.equal(knownDialogueLoop(bad),true);assert.equal(knownDialogueLoop('The water looks blue and there are trees.'),false);
});
test('isolates greetings but preserves substantive requests',()=>{
 assert.equal(greetingKind('Hey baby, how are you?'),'checkin');assert.equal(greetingKind('Hey Mya!'),'hello');
 assert.equal(greetingKind('Hey baby, how do you fix this error?'),'');
});
test('similar long replies are detected even with a changed opening',()=>{
 assert.equal(repeatedLongReply('Hello there. '+bad,[bad]),true);
 assert.equal(repeatedLongReply('Hey!', ['Hey!']),false);
});
test('bad generation never reaches text or voice; retries with isolated prompt',async()=>{
 let count=0;const result=await generateGreeting({question:'Hey baby, how are you?',settings:{personalityMode:'girlfriend'},kind:'checkin',
 generate:async(messages)=>{assert.equal(messages.length,2);assert.equal(messages[1].content,'Hey baby, how are you?');assert.ok(!messages[0].content.includes('water'));return ++count===1?bad:'Hey! Ready to chat. How are you?';}});
 assert.equal(count,2);assert.equal(result.fallback,false);assert.equal(result.text,'Hey! Ready to chat. How are you?');
});
test('two rejected generations produce bounded greeting fallback',async()=>{
 const r=await generateGreeting({question:'Hello',settings:{},kind:'hello',generate:async()=>bad});
 assert.equal(r.fallback,true);assert.ok(!knownDialogueLoop(r.text));
});
test('recovery creates exactly one new conversation and never deletes archives',()=>{
 let started=0;const meta=new Map();const db={meta:k=>meta.get(k),setMeta:(k,v)=>meta.set(k,v)};
 const manager={startConversation:()=>started++};
 assert.equal(openFreshDialogueOnce(manager,db),true);assert.equal(openFreshDialogueOnce(manager,db),false);assert.equal(started,1);
});


test('greeting personality respects flirtation strength and non-romantic modes',()=>{
 const {greetingPrompt}=require('./dialogue-guard.cjs');
 assert.match(greetingPrompt({personalityMode:'girlfriend',flirtation:1},'hello'),/Confident, warm and witty/);
 assert.match(greetingPrompt({personalityMode:'girlfriend',flirtation:0},'hello'),/avoid flirtation/);
 assert.doesNotMatch(greetingPrompt({personalityMode:'productivity',flirtation:1},'hello'),/playful comeback/);
});
