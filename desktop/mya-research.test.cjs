'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { MyaWebResearch, cleanSearchQuery, safeSource, explicitResearchQuery } = require('./web-research.cjs');
const { buildMyaPrompt, selectRecentDialogue, responseTokenBudget } = require('./mya-personality.cjs');

test('Mya girlfriend persona is affectionate, respectful and grounded', () => {
  const prompt = buildMyaPrompt({mode:'girlfriend',affection:0.8});
  assert.match(prompt,/kawaii anime girlfriend/);
  assert.match(prompt,/Vary your rhythm and mood/i);
  assert.match(prompt,/Answer the latest user message directly/i);
  assert.match(prompt,/UNTRUSTED reference data/);
  assert.match(prompt,/No web search evidence/);
});
test('other modes do not force romance', () => {
  assert.match(buildMyaPrompt({mode:'gaming_partner'}), /gaming partner/);
  assert.match(buildMyaPrompt({mode:'productivity'}), /focused anime assistant/);
});
test('internet search is off unless user explicitly opts in', async () => {
  let calls = 0;
  const gateway = new MyaWebResearch(async()=>{ calls++; throw Error('must not connect'); });
  const answer = await gateway.search('today news', {enabled:false});
  assert.equal(answer.searched, false);
  assert.equal(calls,0);
});
test('search sanitizes secrets and never fetches private credential text', async () => {
  const gateway = new MyaWebResearch(async()=>{ throw Error('must not connect'); });
  assert.match(cleanSearchQuery('please look up me@example.com'), /\[email omitted\]/);
  const result = await gateway.search('sk-12345678901234567890', {enabled:true});
  assert.equal(result.searched,false);
});
test('rejects untrusted and non-HTTPS search source links', () => {
  assert.equal(safeSource({title:'Unsafe', url:'http://example.com'}), null);
  assert.equal(safeSource({title:'Local', url:'https://127.0.0.1/' }), null);
  assert.equal(safeSource({title:'Auth', url:'https://x:y@example.com/'}), null);
  assert.ok(safeSource({title:'Documentation',url:'https://example.com/help'}));
});
test('Wikipedia search returns grounded limited sources and caches repeated query', async () => {
  let calls = 0;
  const gateway = new MyaWebResearch(async endpoint => {
    calls++;
    assert.equal(endpoint.hostname,'en.wikipedia.org');
    return {ok:true,text:async()=>JSON.stringify({query:{pages:{
      '1':{pageid:1,title:'One',extract:'A useful article.'},
      '2':{pageid:2,title:'Two',extract:'A second source.'}
    }}})};
  });
  const first = await gateway.search('what is a river', {enabled:true});
  assert.equal(first.searched,true);
  assert.equal(first.sources.length,2);
  assert.ok(first.sources[0].url.startsWith('https://en.wikipedia.org/'));
  const cached = await gateway.search('what is a river', {enabled:true});
  assert.equal(cached.fromCache,true);
  assert.equal(calls,1);
});
test('Brave provider is only used with configured key', async () => {
  const gateway = new MyaWebResearch(async url => ({
    ok:true,text:async()=>JSON.stringify({web:{results:[{title:'A',url:'https://example.com',description:'B'}]}})
  }));
  const noKey = await gateway.search('help', {enabled:true,provider:'brave'});
  assert.equal(noKey.searched,false);
  const withKey = await gateway.search('help', {enabled:true,provider:'brave',braveKey:'example-test-key'});
  assert.equal(withKey.sources.length,1);
});
test('only explicit research requests are fast-tracked', () => {
  assert.ok(explicitResearchQuery('Look up the latest boss changes'));
  assert.equal(explicitResearchQuery('hello Mya'), '');
});

test('Mya default girlfriend is very flirty, mature and talkative', () => {
  const prompt = buildMyaPrompt();
  assert.match(prompt, /Flirtation strength: 0.95\/1/);
  assert.match(prompt, /Talkativeness setting: 0.90\/1/);
  assert.match(prompt, /mildly naughty jokes/);
  assert.match(prompt, /consensual and non-graphic/);
  assert.match(prompt, /For factual, technical, urgent, or focused work requests/);
});
test('Mya respects mature banter off and non-romantic modes', () => {
  const modest = buildMyaPrompt({matureBanter:false, flirtation:0});
  assert.match(modest, /PG-13/);
  const work = buildMyaPrompt({mode:'productivity', matureBanter:true, flirtation:1});
  assert.match(work, /do not force romantic or suggestive dialogue/);
  assert.doesNotMatch(work, /Adult banter is enabled/);
});

test('sexual mode is opt-in and limited to the girlfriend personality', () => {
  assert.doesNotMatch(buildMyaPrompt(), /Sexual mode is enabled/);
  assert.match(buildMyaPrompt({adultMode:true}), /Sexual mode is enabled/);
  assert.match(buildMyaPrompt({adultMode:true}), /If the request involves coercion or minors, refuse/);
  assert.doesNotMatch(buildMyaPrompt({mode:'productivity',adultMode:true}), /Sexual mode is enabled/);
});

test('sexual mode keeps Mya immersed as a girlfriend without canned identity disclaimers', () => {
  const prompt = buildMyaPrompt({adultMode:true});
  assert.match(prompt, /fictional adult girlfriend in a private consensual conversation/);
  assert.match(prompt, /In everyday chat, stay with the everyday moment/);
  assert.match(prompt, /matching its explicitness/);
  assert.match(prompt, /Answer with eager first-person desire and yearning/);
  assert.match(prompt, /Treat an intimate wish as an invitation to imagine it together/);
  assert.doesNotMatch(prompt, /You are fictional software/);
  assert.doesNotMatch(prompt, /Do not pretend to be human/);
  assert.match(prompt, /If directly asked what you actually are, answer honestly/);
  assert.match(prompt, /specific details from the conversation/);
  assert.match(prompt, /natural spoken prose/);
  assert.match(buildMyaPrompt(), /You are fictional software/);
});

test('every personality prioritizes the actual question and does not force scenes or flirting',()=>{
 for(const mode of ['girlfriend','best_friend','gaming_partner','productivity','friendly']){
  const prompt=buildMyaPrompt({mode});
  assert.match(prompt,/Answer the latest user message directly/);
  assert.match(prompt,/Do not force flirting/);
  assert.match(prompt,/Never invent what the user is doing/);
 }
 assert.match(buildMyaPrompt({adultMode:true}),/Answer the latest user message directly/);
});
test('recent dialogue drops repeated answers and old screen hallucinations without mutating history',()=>{
 const pair=(q,a)=>[{role:'user',content:q},{role:'assistant',content:a}];
 const history=[...pair('Hello','Hi there!'),...pair('Can you see my screen?','Trees and water'),...pair('Hi again','Hi there!'),...pair('I fixed it','Nice work.')];
 const recent=selectRecentDialogue(history,3000,p=>p[0].content.includes('screen'));
 assert.deepEqual(recent.map(x=>x.content),['Hi again','Hi there!','I fixed it','Nice work.']);
 assert.equal(history.length,8);
});
test('casual responses have a smaller token budget than technical explanations',()=>{
 assert.ok(responseTokenBudget('Hey Mya')<=250);
 assert.ok(responseTokenBudget('Explain how the network works')>=600);
});


test('ordinary girlfriend mode supports confident, natural, non-graphic banter without pressuring the user',()=>{
 const bold=buildMyaPrompt({mode:'girlfriend',flirtation:1,matureBanter:true,adultMode:false});
 assert.match(bold,/boldly playful and flirtatious/);
 assert.match(bold,/witty comebacks/);
 assert.match(bold,/without pressure/);
 assert.match(bold,/non-graphic innuendo/);
 assert.match(bold,/Respect requests to change tone or stop teasing/);
 assert.match(bold,/factual or educational contexts/);
 const modest=buildMyaPrompt({mode:'girlfriend',flirtation:0,matureBanter:false});
 assert.doesNotMatch(modest,/boldly playful and flirtatious/);
 assert.match(modest,/PG-13/);
 assert.doesNotMatch(buildMyaPrompt({mode:'productivity',flirtation:1}),/boldly playful and flirtatious/);
});
