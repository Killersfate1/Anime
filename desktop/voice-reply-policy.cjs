'use strict';
// Conversation-specific pacing preserves detailed answers for explicit
// questions but avoids long monologues in short spoken exchanges.
function spokenReplyPolicy(question,standardBudget,talkativeness=.9){
 const text=String(question||'').trim();
 const detailed=/\b(explain|compare|step.by.step|how (?:do|can|should|does)|why|write|plan|code|debug|troubleshoot|details|tell me about|what are the)\b/i.test(text)||text.length>180;
 const t=Math.min(1,Math.max(0,Number.isFinite(talkativeness)?talkativeness:.9));
 return {
   budget:detailed?standardBudget:Math.min(standardBudget,Math.round(65+t*90)),
   prompt:'This is a spoken conversation. Use clear, natural sentences that sound good aloud. Lead with the actual answer. Avoid Markdown, elaborate formatting, stage directions and filler. '+(detailed?'Give the useful explanation and preserve essential detail.':'Ordinary conversational turns are one to three concise sentences unless the user needs more detail. Let the user take another turn naturally.')
 };
}
module.exports={spokenReplyPolicy};
