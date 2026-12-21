# Mya Desktop (Electron) — local-first runtime

## Project AIRI integration — eye motion and neural lip sync

Relay now uses a JavaScript adaptation of Project AIRI's MIT-licensed VRM blinking and idle saccade timing from commit `a3f112a2990fb16828fb1c333023d026e995e61e`. See [AIRI license](third-party/airi-LICENSE.txt) and [upstream source](https://github.com/moeru-ai/airi/tree/a3f112a2990fb16828fb1c333023d026e995e61e/packages/stage-ui-three/src/composables/vrm).

- Compatible VRM models now use the native look-at controller to follow the viewer gently with small, randomized eye movements at idle. The gaze relaxes while walking and while the model faces away. Talking and listening reduce incidental motion. Body animations, spring bones, imported characters and stored memory are preserved.
- Randomized smooth blinking uses combined or individual VRM expressions and compatible GLB blink morphs. An emote blocking blinking cannot strand the eyelid midway through a blink.
- Settings → Face & speech calibration → Natural eye movement controls gaze and is enabled by default. Models lacking native VRM look-at report it as unavailable. Existing GLB body animation remains available.
- Speech waveform sampling runs before face evaluation on the same animation frame.
- AIRI's calibrated wLipSync profile and shared vowel weighting drive the five native VRM vowel expressions during Qwen or Kokoro neural speech. The local worklet receives a separate analysis-only branch of the existing playback audio. It does not open a new audio output or microphone, and never blocks or replaces speech playback.
- Settings → Face & speech calibration → AIRI audio-driven lip sync controls the optional analysis. It is enabled by default for compatible VRM faces. Unsupported meshes, system speech, or worklet errors fall back to existing waveform or word-boundary mouth movement.

No AIRI account, avatar asset or cloud API is required. The newly pinned `wlipsync@1.3.1` package is installed with `npm install` or `npm ci`; its integrity was taken from the corresponding AIRI lockfile. [wLipSync license](third-party/wlipsync-LICENSE.txt). This is a targeted source integration preserving Relay's local speech, AI and memory. AIRI's voice-activity rules and local Silero speech detection are also adapted below. AIRI's game integrations remain separate. Local Windows worklet/audio and avatar acceptance testing are still needed.

## Project AIRI integration — voice conversation

Relay retains its own local brain, persistent memory, Whisper transcription, Qwen VoiceDesign, Kokoro and Windows speech. This update adapts AIRI's [speech-turn rules](https://github.com/moeru-ai/airi/blob/a3f112a2990fb16828fb1c333023d026e995e61e/packages/core-agent/src/voice/policy/rules.ts) and Silero voice activity worker into the existing renderer/Electron pipeline.

- Settings → Let Mya hear you → **Install AIRI speech detection** explicitly downloads the MIT-licensed [Silero model](https://huggingface.co/onnx-community/silero-vad) (2.24 MB), verifies its SHA-256, and tests one local inference. The CPU-only isolated model process runs stateful 32 ms speech-probability windows at 16 kHz. Recognition still uses Whisper. See [Silero license](third-party/silero-vad-LICENSE.txt).
- Set **Wait before replying** to Quick (450 ms), Natural (720 ms, default), or Patient (1.15 s). Longer pauses reduce premature replies at the expense of a slightly later response. Pre-roll preserves the beginning of speech and onset/continuation rules ignore brief noise.
- The microphone panel shows the current detector. If the model is not installed, fails, or falls behind, ordinary volume-based detection remains available. Start a new listening session after installing or recovering the detector.
- In stable playback mode the microphone stays on but ignores Mya's output. Optional voice interruption mode can pause her while you speak. Confirmed speech replaces a pending reply; rejected noise or a long verbatim playback echo resumes it. Headphones remain recommended for interruption mode, because acoustic echo rejection depends on the playback device and microphone.
- Voice turns use natural spoken phrasing and shorter ordinary replies, while detailed questions retain the ordinary model token budget. Existing chat memories and selected voice are preserved. No external voice or AI service is required after installation.

The source and deterministic speech-turn tests are separate from a live Windows microphone, actual Silero inference, and audible Qwen/Whisper acceptance test. A larger pause setting can increase response latency, and the actual response speed also depends on the local language model and selected voice.

## Natural conversation and continuity

Greeting, small talk, acknowledgment, corrections, and detailed questions use a unified local conversation pipeline. Mya uses the most recent twelve completed exchanges within the selected context window, including across restarts in the current conversation, instead of starting a separate greeting session each time. Distinct user details remain available even when previous assistant replies happened to be identical. Current user corrections take precedence over older memory.

Short spoken and typed turns adapt their length and delivery to the actual conversational context. Acknowledgments do not force follow-up questions; corrections stay focused on the mistake; detailed follow-ups retain the larger model budget. Repetitive or malformed short replies are validated and retried once with their original history before being displayed or spoken. If both drafts fail, Relay reports the failure instead of inserting a canned greeting. Detailed answers still stream directly to text and neural voice. Short replies are buffered until checked, which can add some initial response delay.

This is a local dialogue-policy improvement, not a new language model or a claim of human consciousness. Conversation storage, approved memories, personality settings, Qwen/Kokoro and AIRI speech/animation paths remain intact. Real conversation quality and latency must be tested with the installed GGUF model and voice on Windows.

## Qwen VoiceDesign (local voice option)

Settings → Mya's beautiful voice now offers **Mya VoiceDesign · local Qwen3-TTS**. The voice description sets Mya's speaking style without a reference recording. The app runs `Qwen/Qwen3-TTS-12Hz-1.7B-VoiceDesign` in a private Python worker and sends generated WAV audio directly to the existing playback and interruption controls. It uses only local model files after setup. No voice recording or cloud TTS service is required. Voice cloning is not enabled; it would require an authorized recording and a separate consent flow.

The model and Python packages are intentionally outside the Git repository, under `%APPDATA%\mya-relay-desktop\voice\qwen`. The official model remains in `models\Qwen3-TTS-12Hz-1.7B-VoiceDesign`. Mya prefers `runtime-fast` when present and uses [Faster Qwen3-TTS](https://github.com/andimarafioti/faster-qwen3-tts) with CUDA graphs and real audio streaming; otherwise it uses the original `runtime` and its slower whole-utterance generation. The fast runtime on this PC has `faster-qwen3-tts==0.5.4`, `transformers==5.15.1`, and CUDA PyTorch `2.11.0+cu128`. A fresh checkout must install the packages and official model in those locations before selecting Qwen. The Settings button loads an existing Qwen installation; it does not download the large model. Kokoro and Windows speech remain available in the voice selector.

On the RTX 4060 Ti, a 3.3-second test line took 13–17 seconds with the original runtime. The fast runtime generated it in 3.0–3.8 seconds and delivered its first audio chunk in about 0.64 seconds after warmup. Initial model load and CUDA graph warmup took about 39 seconds. Mya now starts that preparation in the background when Qwen is selected. These measurements are local benchmarks, not a guarantee for other PCs or a substitute for an audible in-app playback check.

## November 23 — avatar orientation and conversation recovery

**Both problems were addressed in code; Windows visual/audio acceptance is still pending.**

- **Upside-down character:** the renderer detects head-above-hips orientation and corrects inverted or sideways imports by rotating the avatar **root** only, never individual bones or meshes. A reversible **Flip 180°** button appears next to recenter if your file uses unusual rig coordinates. Recenter resets the manual flip; the Kawaii animation rig and existing materials are unchanged.
- **No AI conversation:** older source checkouts lacked the required GGUF weights and llama.cpp executable, so the previously removed setup screen left Mya unable to reply. Settings now offers **Install Mya's brain**, with Standard (Qwen3 4B Q4_K_M, approximately 2.5 GB) or Lite (Qwen3 1.7B Q4_K_M, approximately 1.28 GB) options. Both use commercially friendly Apache-2.0 model repositories and a pinned official Windows CPU llama.cpp release. SHA-256 is checked before files are activated. This is a **one-time, explicitly approved download**, not a cloud inference or AI-service connection.
- **Voice input:** Settings now includes **Install local listening** using the Apache-2.0 \`onnx-community/whisper-tiny.en\` ONNX model. After a first approved download, microphone recognition runs in a local worker rather than requiring a separate whisper.cpp server on port 8080. Press the 🎙 microphone and speak; Relay sends the recognized text into the same private conversation pipeline.
- **Voice output:** choose **Install neural voice** for Kokoro speech. Until that is installed, Mya can use the Windows system speech voice when voice output is enabled.

### Windows recovery steps

In PowerShell, from the **repository root** \`C:\Users\kille\Documents\RelayUnity\`:

\`\`\`powershell
git pull origin main
cd desktop
npm install
npm start
\`\`\`

If your terminal already ends in \`\\desktop\`, do **not** run \`cd desktop\` again. The new streaming ZIP installer requires \`npm install\` after pulling.

In Mya, open **Settings → Mya's mind**, choose Standard or Lite, click **Install Mya's brain** and approve the exact download. Watch progress. When the status shows **Mya is awake**, type a message in Chat. In Settings, enable local listening to talk using the microphone, and install the neural voice for higher-quality spoken responses. No separate Ollama/Whisper server, service login, or remote AI account is necessary.

Downloaded models are stored under the current Windows user's Electron application-data directory rather than in GitHub or protected Program Files. Each bundle is verified against a published upstream SHA-256. Model downloading requires initial internet access; conversation and speech generation remain local afterwards.

**Remaining limitation:** GitHub Actions has checked syntax and isolated Node logic, including orientation detection and pinned download verification, but no live user-PC GGUF download/load, VRM render, Whisper audio, or Kokoro speaker test has been performed. A 4B CPU model may respond slowly or require substantial RAM; choose Lite first if memory is constrained.



This is an **initial executable desktop foundation**, not yet a verified, complete anime companion. It is separate from the Unity asset-authoring scene in `Assets/Relay`.

## Persistent local Relay memory core

Relay now includes a modular **SQLite/FTS5 memory system** in [relay-core/](relay-core/README.md), independent of Unity rendering. It stores complete finished chat exchanges locally, creates reviewable semantic fact candidates, captures periodic episodic summaries, tracks interaction history without human-feelings claims, and retrieves relevant approved memories before each reply. All database files live under the current Windows user's Electron application-data folder.

The **Settings → Relay's local memory** section exposes approved notes, pending fact review, conversation history, episodic memories, local embeddings setup, export and complete reset. Historical approved JSON notes are imported once into SQLite; they are not discarded before the migration succeeds. Only approved facts are used as reliable user memory; screen captures and online research are not used to infer permanent personal facts.

Keyword retrieval works immediately using SQLite FTS5. Semantic retrieval uses an Apache-2.0 MiniLM embedding model on the user's PC, installed only with explicit permission and then cached for offline use. Local vectors are stored with model IDs inside the SQLite database. The installer currently does **not** bundle that separate embedding model, so semantic retrieval requires one-time setup; without it, FTS5 retrieval still works.

The chat model's weights are **not fine-tuned or modified** during ordinary use. Relationship state measures interaction count, shared activities and confirmed communication preferences; it does not imply Mya has feelings. A versioned allowlisted local protocol is defined in `relay-core/protocol.cjs`; a cross-process Unity named-pipe client has not yet been implemented.

**Commercial release is not yet complete.** The repo excludes large GGUF model weights and the llama.cpp runtime binary. For Steam, evaluate a redistributable quantized model such as Qwen3-4B-Instruct-2507 (Apache-2.0), verify the specific conversion and dependencies, and bundle the model with llama.cpp and license notices. The previously uploaded VRM's usage restrictions also require resolution before shipping its character asset. See [Relay Steam architecture and checklist](relay-core/README.md).

## Mya's bold girlfriend personality

Settings now includes **Sexual mode (18+)**, off by default. Enabling it asks for adult confirmation and allows consensual adult intimate roleplay in the girlfriend mode. It does not alter friend, gaming, or productivity personalities. Turning it off restores the existing mature-banter behavior. The setting stays local; internet research remains a separate opt-in control.
In this mode Mya stays in her girlfriend character, speaks with affectionate desire and avoids unsolicited AI-identity disclaimers. If directly asked about her real-world nature, she answers honestly and briefly. The local model's actual replies still depend on the installed model and need live conversation testing.
The longer general-purpose personality prompt caused this PC's installed Qwen chat model to decline an adult invitation even while sexual mode was enabled. Sexual mode now uses a shorter, separate dialogue prompt. A private, non-persistent local-model probe with the same invitation produced an in-character response expressing reciprocal longing. This is one sampled response, not a guarantee for every wording or future model. Unrecognized microphone sounds now pause speech temporarily and resume it if transcription finds no user words; a recognized turn still interrupts the reply.
The explicit-mode prompt now matches an adult user's directness. A separate non-persistent local-model probe returned a direct explicit reply. The microphone analysis graph now requests a silent output sink, so it need not open the physical speakers beside voice playback. Windows event logs on this PC showed AMD USB xHCI controller errors and surprise removal of multiple USB devices; the app cannot itself repair that controller. Kokoro is installed and was selected as a temporary local-voice stability test, with the Qwen files and voice description retained.

Mya's default girlfriend personality is now **very flirtatious (0.95), affectionate (0.95), and talkative (0.90)**. She uses charming banter, confident teasing, romantic warmth and engaging longer replies. The personality adapts to context; serious technical questions and gameplay strategy should stay focused rather than becoming canned compliments.

Settings includes **Flirtation** and **Mature banter** controls. Mature banter enables suggestive innuendo, playful naughty jokes, and occasional adult language while retaining consent, non-graphic language and emotional independence. These settings apply only to the girlfriend personality, not the friend, gaming or productivity modes. Mature banter alone does not enable sexual mode.

Older installations with exactly the former default values are upgraded to the stronger settings; deliberately customized personality values are preserved. The local GGUF model still determines how consistently Mya follows the persona. Changes are source-level until actually tested with your selected model.

## Mya's neural anime voice (Kokoro, on-device)

Mya has an integrated **Kokoro 82M neural speech engine** in the Electron application. This is different from Windows' basic system voice: Kokoro generates expressive, natural-sounding speech **on this computer** with a light model, not using a cloud voice API or an independent speech server. A Node worker keeps speech synthesis off the 3D rendering thread.

In **Settings → Mya's beautiful voice**, click **Install neural voice** once to explicitly approve downloading the Kokoro q8 model assets from Hugging Face to your local user-data cache. After successful setup, the installed model is loaded automatically and does **not** require network access to speak. Choose **Heart** (warm, sweet) or **Bella** (bright, expressive); Nicole, Sarah, Kore, Sky, Emma and Lily are also available. Click **Hear Mya's voice** to test her. Windows system speech is available as a backup.

Mya speaks answers in sentence-sized chunks without recording or saving generated WAV files. Her mouth opening follows the generated waveform amplitude, an improvement over arbitrary mouth cycles; **this is not phoneme-accurate lip-sync**. Interrupting Mya stops active playback and discards pending speech. English voices are currently the best-supported; these are distinct licensed synthetic presets, not voice clones of real people.

The implementation is open-source code with an externally obtained model checkpoint. **Kokoro weights are Apache-2.0**; the application does not claim to own or train those weights. The app requires `kokoro-js` and Transformers.js dependencies, installed by `npm install`. Exact voice quality and model loading need Windows device verification.

### Building a single-launch Windows Mya app

The desktop application can launch its **own local AI brain automatically** if a compatible engine and instruction-tuned GGUF are bundled. The Windows installer build intentionally refuses to run without a valid bundled model.

1. Download the official Windows `llama-server.exe` build and copy the EXE **and its required DLLs** into `desktop/runtime/`.
2. Copy **one** properly licensed, compatible instruction-tuned GGUF to `desktop/runtime/models/`. Carefully review the model license before distributing an installer.
3. On Windows, run `cd desktop` (only if not already there), `npm install`, then `npm run build:windows`.
4. Electron Builder stages the runtime as a separate app resource; when Mya launches she detects the bundled GGUF and starts the inference process herself. No separate user-launched server or Ollama window.
5. Kokoro voice assets still require the user's first explicit installation unless packaged separately under an appropriate license. Once installed, they are cached for offline use.

**Release status:** This is a packaging path, not a finished downloadable installer. No real GGUF server, installed neural voice, audio output, or Windows end-to-end workflow has been verified during this development session. Bundled models significantly increase installer size and RAM use; choose weights appropriate for target PCs.

## Mya's integrated local intelligence

**There is no AI service connection flow.** Mya manages her own inference process on this PC. No Ollama, Convai, cloud AI account, API-key login, external AI-service selector, or manual Start AI button is part of the application UI.

When Mya starts, she checks for her own licensed language model and runtime and launches them internally. The user sees only whether **Mya is awake**, **waking up**, or **missing her local brain files**. Responses stream into the chat and preserve recent conversation context; approved memories remain separate.

**Important:** the source repository currently excludes the model weights and native inference executable. This is intentional because weights and redistributable binaries have separate licenses and can be several gigabytes. Therefore a fresh source checkout cannot hold real conversations until those files are supplied. The UI does not pretend otherwise.

### Packaging the local brain (developer/build step, not an AI-service connection)

1. Place an officially obtained, compatible Windows `llama-server.exe` and its DLLs inside `desktop/runtime/`.
2. Place exactly one compatible, licensed instruction-tuned GGUF in `desktop/runtime/models/`.
3. Run `npm run build:windows` on Windows. A preflight prevents packaging without the required local brain.
4. The built application discovers and starts its own local model when Mya launches. Internally, inference remains restricted to loopback with a per-launch authentication token. No account or AI-provider connection is needed.

Optional internet **research** is separate from AI inference and remains disabled by default; if enabled, search queries are sent to the chosen public search source. It never uploads Mya's conversations or screen captures to a hosted AI model.

Typing and speaking Mya's replies can work entirely offline after components are installed. Microphone *speech recognition* is a separate unfinished integration: this source still expects a local recognizer on port 8080 and does not yet bundle one. Do not advertise fully integrated hands-free voice conversation until that is repaired and tested on Windows.

## Mya's local AI girlfriend personality and internet research

Mya runs conversations through her own local language model when it is included in the build. Settings now includes **Companion mode** (girlfriend, best friend, gaming partner, productivity, friendly), **Affection**, and **Talkativeness**. The default is an affectionate, lively, playful, independent anime-girlfriend personality. The model and runtime must be packaged for Mya to converse; no cloud model API is used.

**Internet access is optional and starts OFF.** Enable it in Settings to let Mya look up public information while keeping the chat model local. Public search engines receive a brief sanitized query only; neither saved memories nor screen captures are passed to search engines. This permission is separate from screen observation. Supported providers:

- **Wikipedia**: keyless online reference searches (not reliable for live prices, product comparison, or current game patches).
- **Brave Search**: broader web search with a user-supplied Brave Search API key stored in the app's local user-data directory. The key is never forwarded to the renderer after saving.

Mya can recognize obvious user requests to look things up. If **Auto research** is checked, a private Mya GGUF planning call can decide whether public research may help for technical/game/product questions; queries are rate-limited to 12/hour with a five-minute cache. The answer displays retrieved source buttons after the chat. All web results are untrusted data; they do not authorize purchases, sending messages, running commands or changes to accounts. Chat and local memory work without any internet research. Verify sources rather than treating a search snippet as an independently confirmed fact.

## White avatar / frozen A-pose fixes

The desktop renderer's previous high lighting values were reduced to avoid washing out VRM/GLB materials. Both previously uploaded character files contain genuine, colorful embedded images (GLB: 4 WebP; VRM: 4 PNG), so a white character is not necessarily missing its original artwork. A new **Try texture compatibility mode** button applies temporary basic shaders using the model's already decoded color maps; **Restore original shaders** reverses it. The original file is never changed. In **Settings → Animation diagnostics**, the new material inspector reports mesh/material counts and embedded/assigned textures. This distinguishes an overexposure problem from a texture-import problem; if images exist but no material maps are assigned, inspect the imported character/shader rather than painting the model with a substitute material.

The VRM loader also now sets `autoUpdateHumanBones: false`. Otherwise the library overwrites raw-bone animation with the normalized rest pose during `VRM.update()`—a direct cause of a persistently frozen A-pose when an animation system drives raw bones. This is supported by three-vrm's own humanoid API documentation, and leaves expressions and spring-bone updates enabled.

Mya now has **procedural idle and gesture motion** for mapped GLB or VRM humanoid bones when Kawaii FBX retargeting is unavailable. If the Kawaii idle clip claims to work but key bone rotations remain unchanged for five seconds, the renderer automatically switches to that backup. The **Use backup movement** checkbox lets you select this explicitly at any time. Kawaii FBX files remain present and are not overwritten; correct Kawaii retargeting still needs live visual testing.

Neither lower lighting nor procedural movement proves the avatar looks correct on your particular Windows machine. A fully white model can still indicate missing textures or unsupported source materials, and Kawaii hands/shoulders may need a per-rig calibration.

## GLB and VRM character support

The Mya desktop app accepts **both `.glb` and `.vrm`** through the same Import/Change Avatar button. VRM 0.x and VRM 1.0 are interpreted with the local `@pixiv/three-vrm` loader; GLB support remains unchanged. Every user-selected avatar must include a usable skinned humanoid model, embedded assets and a valid glTF binary structure. A `.vrm` must contain the appropriate VRM extension.

- VRM avatars use their native expression presets (including available vowel mouth shapes, smile/sad and blink), their standardized humanoid bone mappings, and their built-in spring-bone updates when the file provides those features.
- The 12 imported Kawaii FBX clips still load **lazily**, with experimental humanoid retargeting for either format. Rig quality, poses, fingers and garment collisions need visual verification in the app.
- VRM 0.x has an automatic orientation correction. VRM 1.0 uses its native orientation.
- The original GLB and any VRM file remain separate, with only a user-confirmed avatar selected. Existing files aren't silently discarded. Avatar files are stored locally, never automatically committed to GitHub.
- Imported VRM usage rights are defined by the model's embedded license. In particular, the previously supplied VRM disallows redistribution, modification and commercial use: **do not commit or distribute that model** without appropriate permission.

**After pulling `main`, run `npm install` again** to install `@pixiv/three-vrm` before running `npm start`. No CDN or external model server is needed to render an imported VRM.

## Windows startup and model-import recovery

The previous hard-coded model-hash refusal was replaced with **GLB/VRM structure validation and an explicit confirmation dialog**. The original uploaded Mya GLB is still recognized by SHA-256. If you intentionally select a different GLB with a usable skinned rig, Mya warns that it differs, shows the file/hash/joint count, and lets you approve it. Existing avatars are backed up before replacement. User-approved model selection is stored locally; no avatar bytes are published to GitHub. External buffers and remote textures are rejected, so import a self-contained GLB.

To update an already cloned copy from its `desktop` folder:

```powershell
git pull origin main
npm install
npm run check
npm test
npm start
```

Do **not** use `cd desktop` again if your PowerShell prompt already ends in `\\desktop`.

**Startup memory mitigation:** The binary GLB and Kawaii FBX files are now sent over typed-array IPC rather than base64 text. At launch, only the idle animation is parsed; other Kawaii gestures load sequentially on demand and the cache retains at most four actions. A single-instance lock stops duplicate Electron windows from consuming memory. These changes reduce pressure but don't prove the underlying Windows V8/GPU crash is solved.

**Optional GPU-driver fallback** in PowerShell:

```powershell
$env:MYA_SOFTWARE_RENDERING = '1'
npm start
```

Electron now records renderer/GPU crashes to `mya-crashes.log` inside its user-data folder. No screen images, chat content or microphone data are included in that crash log. The Chromium `crashpad not connected` message is not on its own proof of the original crash cause. Do not raise Node's heap limit blindly to hide a leak.

## Run on Windows

If your terminal already ends in `\\desktop`:

```powershell
git pull origin main
npm install
npm run check
npm test
npm start
```

Mya automatically starts her local intelligence when its model files are present. Import your GLB/VRM and test the avatar separately. The microphone uses the optional installed local Whisper worker; the screen observer needs a multimodal-capable GGUF and, when required, a matching mmproj GGUF. No Ollama installation is necessary.

## Mya speech + expression integration

The current implementation coordinates local transcribed user speech, Mya GGUF responses, system voice synthesis, Kawaii body gestures and a facial-control adapter. The avatar enters a waiting/thinking pose while listening/transcribing; speech start triggers an emotional gesture and then the talking animation. Ending or interrupting speech returns her to idle. There are guards against canceled transcriptions creating delayed chat messages.

The supplied canonical Mya GLB has **no facial morph targets or jaw bone**. The optional mouth overlay in Settings is a **calibration-only visual approximation** and starts disabled. Manually adjust X/Y/depth/width/height and flip direction if necessary. The exact character geometry is not replaced or rewritten. The system can recognize facial morphs or a jaw in future re-rigged versions without depending on this overlay.

For a no-services-required animation preview, import the exact GLB, open Settings, try **Test Kawaii wave** and **Test voice + mouth**. For live services, choose **Check services** to see the validated model location, Kawaii clip count, and Mya local inference/whisper.cpp status.

**These are features in code, not verified visual results.** Use [ACCEPTANCE.md](ACCEPTANCE.md) for the Windows end-to-end test and clear pass/fail criteria. GitHub Actions checks syntax and unit-test logic on changes to `desktop/`; it cannot validate animations, audio devices or rendering.

## Push-to-talk voice and local speech recognition

Voice input is now coded through the **🎙 microphone button**. It now uses a **locally installed Whisper Tiny ONNX model** and dedicated worker; the user grants model-download permission once. See [whisper.cpp server setup](https://github.com/ggml-org/whisper.cpp/tree/master/examples/server). Mya's private GGUF engine supplies the conversation response; whisper.cpp supplies speech recognition. The two are independent.

- Click 🎙 to authorize a single microphone recording, then click again to stop (or wait up to 15 seconds).
- Audio is converted to standard 16 kHz mono PCM WAV in memory and submitted to localhost only. No audio recordings are saved to disk by this app.
- A persistent microphone indicator displays when capture is active. Closing or minimizing cancels recording. A locally transcribed utterance becomes a user chat message.
- No wake word, always-listening background microphone or full-duplex audio is implemented. Kokoro neural speech is optional and waveform-driven mouth opening is an approximation, not phoneme-accurate lip sync.

## Conversation continuity and long-term memory

Relay stores completed conversation turns persistently in SQLite and restores their context across launches. Clear session starts a new conversation without deleting old archived chats. Unapproved factual suggestions stay pending for review; episodes and approved facts can be inspected or deleted separately. The full-reset control deletes all personal memory records, relationship counters, transcripts, episodes and vector rows.

Search combines SQLite FTS5 and, when installed, a local MiniLM embedding model with recency and importance. Semantic weights and inference binaries are not shipped by the source repository.

## Screen context and analysis performance

When screen monitoring is explicitly enabled, the app analyzes selected windows/displays. Before asking the local vision model for another analysis, it compares a 96×54 BGRA thumbnail to the last one and skips practically unchanged frames. The last approved activity summary is available to chat for at most 60 seconds while monitoring remains enabled; Stop clears it immediately. The screen image is not written to disk.

Screen text, OCR, and model-generated descriptions are treated as untrusted data and should never authorize actions. Visual event recognition still requires real-game verification to establish accuracy.

## Verification commands

Run `npm run check` to syntax-check the Electron source and `npm test` for initiative, WAV encoding, and session-context unit tests. These are not replacements for Windows Electron, microphone, GGUF runtime, Kawaii rig, and Play Mode tests.

## Features implemented in source

- Transparent, resizable, always-on-top window with draggable toolbar and Ctrl+Shift+M click-through toggle.
- Runtime import of your exact GLB (no default substitute avatar), original mesh/material hierarchy preserved, procedural head/eye/breathing motion if the corresponding bones exist.
- Opt-in local GGUF chat, voice output through the OS speech synthesis interface, and a screen observation loop using selected Electron desktop capture source + local vision model.
- Observation is downscaled to 640×360, sampled no faster than 15s (30s economy), with abort-on-stop, screen-source validation, no stored screenshots and no cloud upload.
- Two independent matching model observations, 0.78+ vision confidence, significance threshold, and 60s cooldown are required before proposing spontaneous commentary.
- Quiet mode, memory opt-in, memory deletion, and local JSON settings.
- Renderer runs in Electron sandbox with context isolation, no Node integration, an IPC allowlist and navigation/pop-up blocking.

## Still incomplete or unverified

- **GitHub model copy**: the GLB is in the ChatGPT attachment but not in the repo; the connected GitHub file writer accepts UTF-8 text only. Import from your local GLB file at runtime as above. The importer verifies the GLB's structure; the original SHA-256 is recognized, and an explicitly selected different skinned avatar requires user confirmation. A current avatar is backed up before replacement. To upload the exact GLB to public GitHub `main` from Windows, use the verified `scripts/import-mya-glb.ps1` script after checking your licensing/privacy obligations.
- **Kawaii FBX in Electron:** The repository includes `desktop/kawaii.mjs`, an experimental runtime retargeting bridge that loads 12 allowlisted FBX clips and maps the inspected bone names to the canonical GLB skeleton. **No actual Windows runtime/pose test has been run**, so hands, orientation, clip loops and facial/cloth interactions may still require corrective calibration. Unity and Three.js remain separate runtimes.
- **Facial expressions and real lip sync:** Uploaded GLB has no morph targets/embedded animations and no verified jaw bone. Do not fake a lip-sync capability. Rig extensions require dedicated work.
- **Screen awareness:** Only single still-frame local image analysis is implemented, not streaming game telemetry. Some Windows content can appear black or unavailable due to DRM/security. Do not claim to see unsupported windows.
- **Microphone/STT:** Local push-to-talk transcription is implemented through whisper.cpp on 127.0.0.1:8080 but not validated on the user's Windows computer. TTS is basic system voice, not an expressive neural voice.
- **Research and tools:** No autonomous web browsing, scheduling or computer actions; these require further consent and separate modules.
- **Memory:** Explicitly user-approved notes only; no cross-session conversation archive, semantic indexing, project memory or automatic consolidation yet.
- **Testing:** Five pure-JS initiative logic cases passed isolated tests earlier; newer source syntax and WAV/context checks passed in isolation. The Node test suite is committed but not executed as a full Windows/Electron integration test. This execution environment did not run the Windows Electron GUI, Unity editor or an actual GGUF model; visual quality, platform-specific permissions, performance and end-to-end flow require local tests. Source-level code alone is not a pass.

## Privacy

No background capture at launch; a deliberate source selection and Start action are required. Every app restart stops observation. A selected frame is sent to Mya's **locally managed GGUF inference engine** at `127.0.0.1:18931`; its authenticated process is started only by user action. No screenshot persistence is coded. The app only saves settings, the explicitly imported GLB copy, and manually approved memory notes.

## Integration design

The Unity animation pack should be retargeted to the exact GLB, then exported into animation clips that a desktop 3D renderer can play. The AI controller should emit structured, constrained intent such as `{ mood: 'happy', gesture: 'Cheer', speech: '...' }`. The avatar renderer should never depend on API access and the privacy gate must remain in charge of camera/microphone/screen permissions.

## Desktop presence and seating preview

Use the **Desktop** button after importing your VRM or press **Ctrl+Shift+D** to switch between the normal controls and the character-only transparent desktop view. **Ctrl+Shift+M** toggles mouse pass-through. Turn pass-through off to drag the companion, and back on to use underlying applications without interception. Both recovery shortcuts must register successfully before character-only mode is enabled. Replies can appear temporarily as a speech bubble without reopening the control panel.

- **Ctrl+Shift+F8**: sit at the lower work-area edge of the monitor under the mouse (the top of the taskbar when it is docked at the bottom). The overlay is raised above the taskbar while seated; desktop clicks are passed through by default on entering desktop mode.
- **Ctrl+Shift+F9**: focus the intended application window first, then press the shortcut. Windows foreground geometry is read once using a hidden local PowerShell process and Win32/DWM; no screenshot or window title is captured for seating. This is snapshot placement, not live following. Top-edge placement may clip near the display top, particularly for maximized windows. Press again after moving the window.
- The sitting preview requires a VRM humanoid with mapped hips, upper legs, lower legs and feet. It overrides only leg pose after existing Kawaii animation updates and keeps facial/upper-body behavior. It is not a verified authored sitting animation. The normal panel and original avatar remain intact. On small screens/taskbar edges legs may clip.

### Windows acceptance checklist (not yet executed)

1. From desktop run `npm install`, `npm run check`, `npm test`, then `npm start`.
2. Import the actual Mya VRM. Confirm upright appearance, idle animation, and local chat response using the installed brain. Enter desktop mode: only the avatar should appear and underlying desktop remains visible.
3. Click a desktop shortcut or another application through the overlay, toggle Ctrl+Shift+M, drag Mya, toggle back, then recover the chat panel with Ctrl+Shift+D. Test shortcut conflicts, screen scaling at 100/150%, multiple monitors and resizes.
4. On a bottom taskbar use Ctrl+Shift+F8. Verify hips meet the taskbar top, knees bend naturally, skinning looks correct, and taskbar clicks pass through. Focus a nonmaximized Notepad window and use Ctrl+Shift+F9. Verify seat contact with its top edge; repeat after moving the window. Check the shortcut on a maximized window, and recover chat.
5. Test voice and opt-in screen observation while in overlay mode; verify stop controls remain reachable. Test text replies and speech bubbles. Confirm no capture begins on entering desktop mode.

Still open: live window-following, authored Kawaii seated/walking animations and IK calibration, arbitrary taskbar orientations, Steam/fullscreen compatibility and real Windows testing. These changes do not resolve an absent local GGUF runtime/model by themselves.

## Movement repair / Synty locomotion preview

The repository's Synty feminine non-root-motion walk is allowlisted beside Kawaii gestures. **Ctrl+Shift+F10** starts/stops a desktop patrol along the bottom work-area edge. The avatar must load successfully and the walk must produce bound, moving leg tracks before the desktop window moves. The retargeter now samples a cloned skeleton, binds quaternion tracks by live bone UUID and discards position/scale tracks. VRM raw humanoid animation is no longer reset every frame. Entering seated mode, returning to chat, enabling mouse interaction or changing monitor geometry stops walking. This is a first patrol, not authored turn transitions or verified foot locking; test facing, gait, contact and speed in Windows.
