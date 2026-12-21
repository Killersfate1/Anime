const { contextBridge, ipcRenderer } = require('electron');
let nextVoiceStreamId = 0;

// Explicit allowlist. The renderer has no Node.js or filesystem access.
contextBridge.exposeInMainWorld('mya', Object.freeze({
  modelInfo: () => ipcRenderer.invoke('mya:model-info'),
  diagnostics: () => ipcRenderer.invoke('mya:diagnostics'),
  loadModel: () => ipcRenderer.invoke('mya:model-read'),
  importModel: () => ipcRenderer.invoke('mya:model-import'),
  animationList: () => ipcRenderer.invoke('mya:animation-list'),
  readAnimation: (name) => ipcRenderer.invoke('mya:animation-read', name),
  selectSources: () => ipcRenderer.invoke('mya:sources'),
  visionStatus:()=>ipcRenderer.invoke('mya:vision-status'),
  installVision:()=>ipcRenderer.invoke('mya:vision-install'),
  cancelVision:()=>ipcRenderer.invoke('mya:vision-cancel'),
  startObservation:(sourceId,mode)=>ipcRenderer.invoke('mya:observe-start',sourceId,mode),
  stopObservation: () => ipcRenderer.invoke('mya:observe-stop'),
  observe:options=>ipcRenderer.invoke('mya:observe-sample',options),
  armMicrophone: () => ipcRenderer.invoke('mya:mic-arm'),
  disarmMicrophone: () => ipcRenderer.invoke('mya:mic-disarm'),
  transcribeMicrophone: (wav) => ipcRenderer.invoke('mya:voice-transcribe', wav),
  cancelTranscription: () => ipcRenderer.invoke('mya:voice-cancel'),
  listeningStatus: () => ipcRenderer.invoke('mya:listening-status'),
  airiVadStatus: () => ipcRenderer.invoke('mya:airi-vad-status'),
  loadAiriVad: () => ipcRenderer.invoke('mya:airi-vad-load'),
  installAiriVad: () => ipcRenderer.invoke('mya:airi-vad-install'),
  scoreAiriVad: (samples,reset) => ipcRenderer.invoke('mya:airi-vad-score',samples,reset===true),
  loadListening: () => ipcRenderer.invoke('mya:listening-load'),
  installListening: () => ipcRenderer.invoke('mya:listening-install'),
  neuralVoiceStatus: () => ipcRenderer.invoke('mya:voice-status'),
  lipSyncWasm: () => ipcRenderer.invoke('mya:lip-sync-wasm'),
  installNeuralVoice: () => ipcRenderer.invoke('mya:voice-install'),
  loadNeuralVoice: () => ipcRenderer.invoke('mya:voice-load'),
  synthesizeNeuralVoice: (text) => ipcRenderer.invoke('mya:voice-synthesize', text),
  synthesizeNeuralVoiceStream: async (text, onChunk) => {
    const id=++nextVoiceStreamId;
    const handler=(_event,payload)=>{
      if(payload?.id===id)onChunk(payload.bytes);
    };
    ipcRenderer.on('mya:voice-audio-chunk',handler);
    try {
      const result=await ipcRenderer.invoke('mya:voice-synthesize-stream',{id,text});
      if(result?.error)throw Error(result.error);
      return result;
    } finally {
      ipcRenderer.removeListener('mya:voice-audio-chunk',handler);
    }
  },
  stopNeuralVoice: () => ipcRenderer.invoke('mya:voice-stop-speech'),
  brainInstallStatus: () => ipcRenderer.invoke('mya:brain-install-status'),
  installBrain: (tier) => ipcRenderer.invoke('mya:brain-install',tier),
  cancelBrainInstall: () => ipcRenderer.invoke('mya:brain-install-cancel'),
  onBrainInstallProgress: (fn) => {
    const handler = (_event, data) => fn(data);
    ipcRenderer.on('mya:brain-install-progress', handler);
    return () => ipcRenderer.removeListener('mya:brain-install-progress', handler);
  },
  engineStatus: () => ipcRenderer.invoke('mya:engine-status'),
  cancelLocalChat: () => ipcRenderer.invoke('mya:chat-cancel'),
  onChatDelta: (fn) => {
    const handler = (_event, payload) => fn(payload);
    ipcRenderer.on('mya:chat-delta', handler);
    return () => ipcRenderer.removeListener('mya:chat-delta', handler);
  },
  askLocalAI: (question, requestId, localOnly = false) => ipcRenderer.invoke('mya:chat', question, requestId, localOnly === true),
  openResearchSource: (url) => ipcRenderer.invoke('mya:open-source', url),
  clearSessionChat: () => ipcRenderer.invoke('mya:chat-clear'),
  settings: () => ipcRenderer.invoke('mya:settings'),
  updateSettings: (settings) => ipcRenderer.invoke('mya:settings-update', settings),
  getMemories: () => ipcRenderer.invoke('mya:memory-list'),
  addMemory: (record) => ipcRenderer.invoke('mya:memory-add', record),
  updateMemory: (record) => ipcRenderer.invoke('mya:memory-update', record),
  deleteMemory: (id) => ipcRenderer.invoke('mya:memory-delete', id),
  exportMemories: () => ipcRenderer.invoke('mya:memory-export'),
  clearMemories: () => ipcRenderer.invoke('mya:memory-clear'),
  pendingMemories: () => ipcRenderer.invoke('mya:memory-candidates'),
  approveMemory: (id) => ipcRenderer.invoke('mya:memory-approve', id),
  rejectMemory: (id) => ipcRenderer.invoke('mya:memory-reject', id),
  episodicMemories: () => ipcRenderer.invoke('mya:memory-episodes'),
  deleteEpisode: (id) => ipcRenderer.invoke('mya:memory-episode-delete', id),
  localConversations: () => ipcRenderer.invoke('mya:memory-conversations'),
  readConversation: (id) => ipcRenderer.invoke('mya:memory-conversation-read',id),
  deleteConversation: (id) => ipcRenderer.invoke('mya:memory-conversation-delete', id),
  relationshipHistory: () => ipcRenderer.invoke('mya:memory-relationship'),
  cognitionStatus: () => ipcRenderer.invoke('mya:cognition-status'),
  addResearchGoal: query => ipcRenderer.invoke('mya:cognition-add-research',query),
  removeResearchGoal: id => ipcRenderer.invoke('mya:cognition-remove-research',id),
  reflectNow: () => ipcRenderer.invoke('mya:cognition-reflect'),
  cognitiveNotice: () => ipcRenderer.invoke('mya:cognition-notice'),
  memoryRecall: (query) => ipcRenderer.invoke('mya:memory-search',query),
  embeddingStatus: () => ipcRenderer.invoke('mya:embedding-status'),
  installEmbeddings: () => ipcRenderer.invoke('mya:embedding-install'),
  resetAllPersonalMemory: () => ipcRenderer.invoke('mya:memory-reset-all'),
  toggleClickThrough: () => ipcRenderer.invoke('mya:toggle-click-through'),
  setDesktopMode: (enabled) => ipcRenderer.invoke('mya:desktop-mode', enabled),
  onDesktopError: (fn) => {
    const handler = (_event, message) => fn(message);
    ipcRenderer.on('mya:desktop-error', handler);
    return () => ipcRenderer.removeListener('mya:desktop-error', handler);
  },
  startDesktopWalk: () => ipcRenderer.invoke('mya:walk-start'),
  stopDesktopWalk: () => ipcRenderer.invoke('mya:walk-stop'),
  onWalkRequest: fn => {
    const handler = () => fn();
    ipcRenderer.on('mya:walk-request',handler);
    return () => ipcRenderer.removeListener('mya:walk-request',handler);
  },
  onWalkState: fn => {
    const handler = (_event,state) => fn(state);
    ipcRenderer.on('mya:walk-state',handler);
    return () => ipcRenderer.removeListener('mya:walk-state',handler);
  },
  onDesktopState: (fn) => {
    const handler = (_event, state) => fn(state);
    ipcRenderer.on('mya:desktop-state', handler);
    return () => ipcRenderer.removeListener('mya:desktop-state', handler);
  },
  minimize: () => ipcRenderer.invoke('mya:minimize'),
  quit: () => ipcRenderer.invoke('mya:quit'),
  onObservationStopped: (fn) => {
    const handler = () => fn();
    ipcRenderer.on('mya:observe-stopped', handler);
    return () => ipcRenderer.removeListener('mya:observe-stopped', handler);
  }
}));
