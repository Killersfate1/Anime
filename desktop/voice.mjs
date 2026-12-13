import { recordedBlobToWav } from './pcm-wav.mjs';
export { MyaContinuousConversation } from './continuous-conversation.mjs';

// Explicit push-to-talk only. This controller never records in background.
// Stop is available at any time; all microphone tracks are closed promptly.
export class MyaPushToTalk {
  constructor(bridge, onStatus, onText, onError) {
    this.bridge = bridge;
    this.onStatus = onStatus;
    this.onText = onText;
    this.onError = onError;
    this.state = 'idle';
    this.recorder = null;
    this.stream = null;
    this.chunks = [];
    this.timeout = null;
    this.cancelled = false;
    this.operationId = 0;
  }

  async start() {
    if (this.state !== 'idle') return;
    this.state = 'requesting';
    this.cancelled = false;
    const operation = ++this.operationId;
    this.onStatus('requesting');
    try {
      const armed = await this.bridge.armMicrophone();
      if (!armed) throw new Error('Microphone access could not be enabled');
      if (this.cancelled || operation !== this.operationId) return;
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 },
        video: false
      });
      if (this.cancelled || operation !== this.operationId) {
        stream.getTracks().forEach(track => track.stop());
        return;
      }
      this.stream = stream;
      const types = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus'];
      const mimeType = types.find(type => MediaRecorder.isTypeSupported(type));
      this.recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      this.chunks = [];
      this.recorder.ondataavailable = event => {
        if (event.data?.size) this.chunks.push(event.data);
      };
      this.recorder.onerror = event => this.fail(event.error || new Error('Microphone recording failed'));
      this.recorder.onstop = () => this.finishRecording();
      this.recorder.start(250);
      this.state = 'recording';
      this.onStatus('recording');
      this.timeout = setTimeout(() => this.stop(), 15000);
    } catch (error) { await this.fail(error); }
  }

  async stop() {
    if (this.state === 'requesting') {
      this.cancelled = true;
      await this.bridge.disarmMicrophone();
      this.state = 'idle';
      this.onStatus('idle');
      return;
    }
    if (this.state !== 'recording') return;
    this.state = 'processing';
    this.onStatus('processing');
    this.clearTimer();
    try {
      if (this.recorder?.state !== 'inactive') this.recorder.stop();
    } catch (error) { await this.fail(error); }
    this.stream?.getTracks().forEach(track => track.stop());
    await this.bridge.disarmMicrophone();
  }

  async cancel() {
    this.cancelled = true;
    this.operationId++;
    this.clearTimer();
    try {
      if (this.recorder) {
        this.recorder.onstop = null;
        if (this.recorder.state !== 'inactive') this.recorder.stop();
      }
    } catch {}
    this.stream?.getTracks().forEach(track => track.stop());
    this.stream = null;
    this.recorder = null;
    this.chunks = [];
    this.state = 'idle';
    try { await this.bridge.disarmMicrophone(); } catch {}
    try { await this.bridge.cancelTranscription?.(); } catch {}
    this.onStatus('idle');
  }

  async finishRecording() {
    if (this.cancelled) return;
    const operation = this.operationId;
    this.stream?.getTracks().forEach(track => track.stop());
    this.stream = null;
    try {
      const blob = new Blob(this.chunks, { type: this.recorder?.mimeType || 'audio/webm' });
      this.chunks = [];
      if (!blob.size) throw new Error('No microphone audio was recorded');
      this.onStatus('transcribing');
      const wav = await recordedBlobToWav(blob);
      if (this.cancelled || operation !== this.operationId) return;
      const result = await this.bridge.transcribeMicrophone(wav);
      if (this.cancelled || operation !== this.operationId) return;
      if (!result?.text) throw new Error(result?.error || 'Local transcription produced no speech');
      // Return microphone to idle once speech has been transcribed; the AI
      // response has its own lifecycle and must not hold mic permission open.
      Promise.resolve().then(() => {
        if (!this.cancelled && operation === this.operationId)
          return this.onText(result.text);
      }).catch(error => this.onError(error));
    } catch (error) {
      if (!this.cancelled && operation === this.operationId) this.onError(error);
    } finally {
      if (operation === this.operationId) {
        this.recorder = null;
        this.state = 'idle';
        this.onStatus('idle');
      }
    }
  }

  async fail(error) {
    this.cancelled = true;
    this.operationId++;
    this.clearTimer();
    try { if (this.recorder?.state === 'recording') this.recorder.stop(); }
    catch {}
    this.stream?.getTracks().forEach(track => track.stop());
    this.stream = null;
    this.recorder = null;
    this.chunks = [];
    this.state = 'idle';
    try { await this.bridge.disarmMicrophone(); } catch {}
    this.onStatus('idle');
    this.onError(error);
  }

  clearTimer() { if (this.timeout) clearTimeout(this.timeout); this.timeout = null; }
}
