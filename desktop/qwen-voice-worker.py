"""Private JSON-lines Qwen3-TTS VoiceDesign worker. Never binds a network port."""
import base64, io, json, os, sys, wave
import queue, threading
from pathlib import Path

MODEL = "Qwen/Qwen3-TTS-12Hz-1.7B-VoiceDesign"
WARMUP_VOICE = ("A warm, youthful adult woman with a clear gentle voice, soft brightness, "
                "natural American English, playful warmth, and expressive but restrained emotion. "
                "Speak like a close, attentive companion, never breathy or exaggerated.")
def reply(value):
    sys.stdout.write(json.dumps(value, ensure_ascii=False) + "\n")
    sys.stdout.flush()

def wav_base64(samples, rate):
    import numpy as np
    pcm = (np.clip(np.asarray(samples, dtype=np.float32), -1, 1) * 32767).astype("<i2")
    output = io.BytesIO()
    with wave.open(output, "wb") as wav:
        wav.setnchannels(1)
        wav.setsampwidth(2)
        wav.setframerate(rate)
        wav.writeframes(pcm.tobytes())
    return base64.b64encode(output.getvalue()).decode("ascii")

def main():
    import torch
    model_dir = Path(sys.argv[1]).resolve()
    if not (model_dir / "config.json").is_file():
        raise RuntimeError("Qwen VoiceDesign weights are not installed")
    os.environ["HF_HUB_OFFLINE"] = "1"
    torch.set_num_threads(4)
    device = "cuda:0" if torch.cuda.is_available() else "cpu"
    try:
        from faster_qwen3_tts import FasterQwen3TTS
    except ImportError:
        FasterQwen3TTS = None
    fast = FasterQwen3TTS is not None and device != "cpu"
    if fast:
        model = FasterQwen3TTS.from_pretrained(str(model_dir), device="cuda",
                                               dtype=torch.bfloat16,
                                               attn_implementation="sdpa",
                                               local_files_only=True)
        model.warmup(prefill_len=100)
        # CUDA graph capture alone leaves the first real stream noticeably slow.
        # Prime the same VoiceDesign streaming path before reporting readiness.
        for _chunk, _rate, _timing in model.generate_voice_design_streaming(
                text="Hi, I am Mya. I am glad you are here.",
                language="English", instruct=WARMUP_VOICE, chunk_size=8):
            pass
    else:
        from qwen_tts import Qwen3TTSModel
        model = Qwen3TTSModel.from_pretrained(str(model_dir), device_map=device,
                                              dtype=torch.bfloat16 if device != "cpu" else torch.float32,
                                              attn_implementation="sdpa")
    reply({"type": "ready", "device": device, "model": MODEL,
           "engine": "cuda-graphs" if fast else "standard"})
    requests = queue.Queue()
    canceled = set()
    lock = threading.Lock()

    def read_requests():
        for line in sys.stdin:
            try:
                request = json.loads(line)
                if request.get("type") == "cancel":
                    with lock:
                        canceled.add(request.get("id"))
                elif request.get("type") == "speak":
                    requests.put(request)
            except (ValueError, TypeError):
                continue
        requests.put(None)

    threading.Thread(target=read_requests, daemon=True).start()
    while True:
        request = requests.get()
        if request is None:
            break
        rid = request.get("id")
        with lock:
            was_canceled = rid in canceled
            canceled.discard(rid)
        if was_canceled:
            continue
        try:
            text = str(request.get("text", ""))[:500].strip()
            instruct = str(request.get("instruct", ""))[:500].strip()
            if not text or not instruct:
                raise ValueError("Speech text and voice description are required")
            if request.get("stream") and fast:
                for chunk, rate, _timing in model.generate_voice_design_streaming(
                        text=text, language="English", instruct=instruct, chunk_size=8):
                    with lock:
                        if rid in canceled:
                            canceled.discard(rid)
                            break
                    reply({"type":"chunk", "id":rid, "wav":wav_base64(chunk, rate)})
                else:
                    reply({"type":"done", "id":rid})
            else:
                wavs, rate = model.generate_voice_design(text=text, language="English", instruct=instruct)
                event_type = "chunk" if request.get("stream") else "audio"
                reply({"type":event_type, "id":rid, "wav":wav_base64(wavs[0], rate)})
                if request.get("stream"):
                    reply({"type":"done", "id":rid})
        except Exception as exc:
            reply({"type":"error", "id":rid, "error":str(exc)[:300]})

if __name__ == "__main__":
    try: main()
    except Exception as exc:
        reply({"type":"fatal", "error":str(exc)[:300]})
