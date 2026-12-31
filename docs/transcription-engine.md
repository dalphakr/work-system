# On-device transcription

[prepareSpeech](../packages/protocol/src/speech-engine.ts) creates a speech engine for one recording. It runs on the recording device, including the Mac when another device controls a paired recording. A workspace server can serve immutable client assets and receive text and timing. It has no speech worker and needs no model service, inference credentials, microphone access or recording directory.

## Turn a conversation into a thread

In a workspace or project channel, open **Attach → Transcribe conversation**. Tell participants before recording. Check the destination and choose **Private** if only you should be able to read the thread. **Record audio** attaches a voice message to the draft and never creates a transcript.

- In person, select the room microphone. The compact composer shows recent dialogue. Expand it to read earlier turns. Pause stops capture. You can return to writing without replacing your draft.
- On a Mac, choose the meeting app and microphone. The desktop client captures the selected app. In a compatible browser, share the meeting tab with tab audio enabled. Headphones help keep remote voices out of the local microphone.
- On iPhone, iPad and Android, record locally or request **Meeting on my Mac** from another login of the same account. The Mac must confirm the microphone and meeting app before capture. A phone does not intercept another app’s call audio. During a paired session, the server relays a short, temporary window of live text and controls only between the paired sessions. Pause and Stop can be requested remotely. Resuming requires confirmation on the Mac.
- For an existing recording, choose an audio file the device can decode, then **Transcribe and post**. The file remains on the device.

**Stop and post** restores your draft and creates a processing thread. Progress appears in the channel while your device finishes recognition.

Open the completed thread to see one reply for each topic. For example, a conversation about a release date and a customer notice has two direct replies. Open **Customer notice** to see what each speaker said, starting with the first exchange. If the conversation returns to the release date, that comment belongs under **Release date**.

Use the usual reply box to start a follow-up on the conversation, a topic or an individual remark. A thin line separates the last generated reply from the first follow-up. The reply count on each post covers its direct replies. People can continue the discussion without changing the original transcript.

In the post menu, choose **View original transcript** to see the words in recording order before grouping and light cleanup. Search the text and choose **Go to post** to jump to the corresponding reply, even when it belongs to a different topic. The recording itself is never attached. The recorder owns the generated posts and can correct the speaker for a single turn or across the conversation. Assigning a name does not grant permissions or let the recorder act as another member.

## Storage and recovery

The recording device keeps an encrypted queue scoped to the signed-in user, workspace and server. A completed post or confirmed discard removes the queued recording. Unfinished recordings expire after 24 hours. While offline, locally available models can finish the speech pass. Publication waits for connectivity and fresh channel access. A receipt with the same ID prevents duplicated posts when a response is lost. Retry on the recording device.

An interrupted recording requires an explicit choice to post the captured part or discard it. A disconnected Mac pauses when the controller stops checking in. If the link expires, the recorder can keep a private copy with a new post ID or discard it. Never upload audio as a fallback when local recognition is unavailable.

## Build and verify

Install the workspace dependencies using the checked-in pnpm lockfile. The web and phone Vite configurations call [speechAssets](../ops/speech-assets.mjs). On a connected build machine the plugin downloads the pinned model files and verifies them before writing the build. For an offline build, prepopulate a directory with the three final files in the table, then run the normal build with that directory selected. A missing or incorrect file in this directory fails the build.

```sh
export WORK_SYSTEM_SPEECH_MODELS="/absolute/path/to/verified/models"
pnpm --filter @work-system/web build
pnpm --filter @work-system/mobile build
```

Each build emits `speech/` under its own output directory. Preserve those filenames and the Vite-generated worker and WASM filenames. Serve JavaScript as JavaScript and WASM as `application/wasm`. A browser needs a secure context for Web Crypto and microphone capture. Keep asset requests on the app origin. Allow the app to create its own worker and the worker to compile WASM with `'wasm-unsafe-eval'`. The worker needs only same-origin reads. No external script hosts, JavaScript eval, shared array buffers or cross-origin isolation are required.

| Output file | Source and license | SHA-256 |
| --- | --- | --- |
| `ggml-base-q5_1.bin` | [Multilingual Whisper base Q5_1](https://huggingface.co/ggerganov/whisper.cpp/tree/5359861c739e955e79d9a303bcbc70fb988958b1), [OpenAI Whisper](https://github.com/openai/whisper), MIT | `422f1ae452ade6f30a004d7e5c6a43195e4433bc370bf23fac9cc591f01a8898` |
| `segmentation.onnx` | [sherpa-onnx float conversion](https://k2-fsa.github.io/sherpa/onnx/speaker-diarization/models.html) of [pyannote segmentation 3.0](https://huggingface.co/pyannote/segmentation-3.0), MIT, CNRS | `220ad67ca923bef2fa91f2390c786097bf305bceb5e261d4af67b38e938e1079` |
| `embed.onnx` | [sherpa-onnx speaker models](https://github.com/k2-fsa/sherpa-onnx/releases/tag/speaker-recongition-models), [3D-Speaker ERes2Net base](https://www.modelscope.cn/models/iic/speech_eres2net_base_sv_zh-cn_3dspeaker_16k), Apache-2.0 | `f1ee61be04000b50392a63442e5dd9feaea7e81dddd494d3647cf1c3d88a1498` |

For a manual mirror, the [segmentation archive](https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-segmentation-models/sherpa-onnx-pyannote-segmentation-3-0.tar.bz2) has SHA-256 `24615ee884c897d9d2ba09bb4d30da6bb1b15e685065962db5b02e76e4996488`. Extract only `sherpa-onnx-pyannote-segmentation-3-0/model.onnx`. The original [embedding filename](https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-recongition-models/3dspeaker_speech_eres2net_base_sv_zh-cn_3dspeaker_16k.onnx) identifies the Chinese-trained 16 kHz model. Preserve the original licenses, attribution and applicable notices when distributing the artifacts.

The worker uses the single-thread module from [@fugood/node-whisper-wasm 1.2.0-rc.4](https://github.com/mybigday/whisper.node/tree/deafbc9014974a668428f4a946dfcf3b91efd703) and [onnxruntime-web 1.31.1](https://github.com/microsoft/onnxruntime), both MIT. Their package integrity values are in [pnpm-lock.yaml](../pnpm-lock.yaml). The [worker](../packages/protocol/src/speech-worker.ts) pins the size and SHA-256 of the two compiled WASM files as well as each model. When updating a runtime, verify the module interface, timestamp units and new digests before changing the pins.

## Processing boundary

- Start preparation only after explicit user action. An available native bridge must guarantee local recognition. Otherwise the worker runs Whisper. There is no browser speech service or automatic cloud retry.
- HTTP asset reads use same-origin credentials, including the iPad loopback cookie, and reject redirects. Only the iPhone bundle at `work-system-mobile://bundle` uses CORS for its local scheme handler. Browser Cache Storage may retain verified public weights. The worker verifies cached bytes again. Bundled clients can read the original packaged assets without that cache.
- Pass mono 16 kHz signed PCM16 clips of up to 25 seconds. The native bridge receives little-endian samples as base64. Its timestamps are clip-relative. Public engine results are absolute milliseconds in the recording. Keep tracks separate. Only a call's isolated local microphone can be labeled `me`.
- The live pass produces provisional text. The final pass starts with fresh speaker and echo state. A direct recording can keep its verified decoder in memory so Stop can work offline. A recovered recording starts a new decoder. The [device processor](../packages/protocol/src/transcription-processing.ts) reads each track from the local queue, chooses quiet cut points and calls the engine in order. Only text, speaker labels, timing, uncertainty and topic assignments belong in the result. Dispose the engine on completion, cancellation or failure. No speaker vectors are serialized or shared between recordings.

## Recognition and review

The speaker model classifies silence, speech and overlapping voices in overlapping ten-second windows. The engine compares normalized speaker features from clean speech within this recording. A native recognizer can still run without the WASM speaker models using local spectral features with lower confidence. Neither method identifies a person. Detected collisions are left uncertain. A single microphone can lose a second voice entirely.

For final WASM recognition, a speaker change or a pause can start a new language decision. The device locale is a hint for short clips. A switch inside a single utterance can still be missed. Native language coverage depends on locally installed capabilities. Low-confidence words retain the `uncertain` flag. A clearly isolated voice can retain its anonymous speaker number even when the words are unclear. Ambiguous voices and uncertain personal attributions remain unassigned. An unflagged transcription can still be wrong, especially for negations, numbers, dates and competing voices.

The organizer keeps speech in chronological order and joins short continuations. During a call, the device compares the microphone and meeting audio for possible duplicates. Either signal can arrive first. The comparison uses speech levels, relative timing and recognized words. For an unclear microphone segment with brief nearby speech, the local Whisper worker can also try a second pass that isolates the louder voice. The engine checks the second pass against the other track before using it. Temporary audio features stay in memory. A later repetition remains a separate turn.

Topic assignment uses recurring phrases, word fragments, pauses, adjacent answers and references to earlier statements. A phrase repeated in one topic can bring a late correction back to it even after a short interruption. A paraphrase with no shared words can still go to the wrong topic. The recording title joins up to three distinct topic labels in their original order, keeping whole labels within 80 characters. Each label comes from reliable turns in its branch. The organizer favors repeated subjects, skips filler words and uses numbered headings when a topic has no reliable label. Without any supported label, the recording title is “Meeting transcript”. The posted body normalizes whitespace and can drop a clearly separated opening hesitation before a longer phrase. It preserves standalone responses, corrections and mid-sentence hesitations. The transcript keeps the original recognized text and time range.

Run the focused tests from the repository root using the workspace Node version.

```sh
node --test packages/protocol/test/speech-engine.test.mjs
pnpm --filter @work-system/mobile exec tsc --noEmit
```

For an end-to-end check, use isolated test recordings with a known transcript. Check a quiet room, a noisy two-speaker recording, two simultaneous call tracks and a language switch. Inspect the worker's requests during preparation, then disconnect the network before recognition. Compare each negative, correction, overlapping interval and repeated question against the recording at its timestamp. Separately test a missing model and a damaged cached model with no usable network. Recognition must fail cleanly when no verified local recognizer is available.
