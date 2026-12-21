'use strict';
const crypto=require('node:crypto');
// The headless conversation pipeline can be called by Electron IPC, tests,
// or eventually a Unity bridge. No rendering, browser, or Unity dependencies.
class ConversationManager {
  constructor({repository,retriever,extractor,consolidator,relationship,inference}={}){
    if(!repository||!retriever||!extractor||!relationship)throw Error('Missing Relay conversation components');
    Object.assign(this,{repository,retriever,extractor,consolidator,relationship,inference});
    this.conversationId=repository.listConversations(1)[0]?.id||repository.beginConversation();
  }
  startConversation(context=''){
    this.conversationId=this.repository.beginConversation(crypto.randomUUID(),context);
    return this.conversationId;
  }
  async prepare(question,{limit=10,contextBudget=5000,historyLimit=limit*2,retrieveMemory=true}={}){
    const message=String(question||'').trim().slice(0,2000);
    if(!message)throw Error('Message is empty');
    const matches=retrieveMemory?await this.retriever.retrieve(message,{limit}):[];
    const past=this.repository.messages(this.conversationId,Math.max(2,Math.min(30,Math.floor(historyLimit/2)*2)));
    const relationship=this.relationship.status();
    const memory=matches.map(x=>
      (x.type==='semantic'?'Verified fact':'Past episode')+': '+x.text.slice(0,500)
    ).join('\n').slice(0,contextBudget);
    return {conversationId:this.conversationId,question:message,matches,
      memory,history:past.map(x=>({role:x.role,content:x.content})),
      relationship:{familiarity:relationship.familiarity,interactions:relationship.interaction_count,
        sharedExperiences:relationship.shared_experience_count,
        communicationPreferences:relationship.communication_style}};
  }
  async finish(question,response,{candidateExtraction=true,consolidate=true}={}){
    const q=String(question||'').trim(),answer=String(response||'').trim();
    if(!q||!answer)return {saved:false};
    this.repository.appendTurn(this.conversationId,q,answer);
    const relationship=this.relationship.recordExchange(q);
    let proposals=[];
    if(candidateExtraction){
      proposals=await this.extractor.candidates(q,{useModel:false});
      for(const item of proposals)this.repository.saveFact(item,{autoApprove:false});
    }
    // Episodic summarization may take model inference time. Do not delay
    // delivering the completed reply; it persists through the same local DB.
    if(consolidate&&this.consolidator){
      const id=this.conversationId;
      setImmediate(()=>this.consolidator.maybeConsolidate(id).catch(error=>
        console.warn('Relay episode consolidation:',error.message)));
    }
    return {saved:true,candidates:proposals.length,relationship};
  }
}
module.exports={ConversationManager};
