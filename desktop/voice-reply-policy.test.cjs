const test=require('node:test');
const assert=require('node:assert/strict');
const {spokenReplyPolicy}=require('./voice-reply-policy.cjs');
test('spoken exchanges are concise and never increase the standard budget',()=>{
  assert.ok(spokenReplyPolicy('Hey Mya, how are you?',500,.4).budget<150);
  assert.equal(spokenReplyPolicy('Hello',30,1).budget,30);
  assert.ok(spokenReplyPolicy('Hi',500,1).budget>spokenReplyPolicy('Hi',500,0).budget);
  assert.ok(spokenReplyPolicy('Hi',500).prompt.includes('spoken conversation'));
});
test('explicit questions preserve detailed answer capacity',()=>{
  for(const q of ['Explain why this happens','How does Redis work?','Compare the two options','Write the code','a'.repeat(181)])
    assert.equal(spokenReplyPolicy(q,500,.5).budget,500);
});
