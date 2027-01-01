# From speech to channel threads

The [speech engine](../packages/protocol/src/speech-engine.ts) runs on the recording device, including a Mac that accepts a paired recording. Audio and speaker features stay on that device. Live captions use the local recognizer. A selected Work System language model organizes the recognized text after recording stops. Its provider may run on another machine.

## Turn a conversation into a thread

In a workspace or project channel, choose **Transcribe** alongside **Write**. On a phone, tap the waveform in the message field. You can return to your draft before recording by choosing **Write** or closing the phone sheet. For a voice message, use **Attach → Record audio**.

Choose a source and select **Private** if only you should be able to read the thread. Tell participants before recording. Select **Start transcribing** to begin live capture. If microphone access is off, open settings from the prompt and return to the channel. Recording still requires a separate press of **Start transcribing**.

- For a conversation in the room, use the device microphone. The compact composer shows recent dialogue. Expand it to read earlier turns. Pause stops capture. You can return to writing without replacing your draft.
- For a call on a Mac, select **Call** and choose the meeting app and microphone. In a compatible browser, share the meeting tab with tab audio enabled.
- To include sound from all apps on a supported Mac, choose **Call → Call audio → All system audio**. This can include notifications and unrelated conversations. Leave a microphone selected to include your voice or select **Microphone → Off** to record only Mac playback. In this mode you can start without microphone permission. Each new recording requires an explicit choice to include all system audio.
- On iPhone, iPad and Android, record locally or request **Meeting on my Mac** from another login of the same account. The person at the Mac chooses the audio inputs and confirms the request. A private request stays private. A phone does not intercept another app’s call audio. During a paired session, the server relays a short, temporary window of live text and controls only between the paired sessions. Pause and Stop can be requested remotely. Resuming requires confirmation on the Mac.
- For an existing recording, choose an audio file the device can decode, then **Transcribe and post**. The file remains on the device.

When you stop, the channel shows a new thread and restores your message draft. Check the suggested model on the thread or select another one. Choose **Organize** to start the final speech pass and send text to that model. Progress appears on the same thread while you continue chatting.

There is no deadline to choose a model. Return to the thread on the recording device when you are ready. If capture was interrupted, **Partial recording** shows how much audio was saved. You can still organize the captured portion. People who can see the thread can see its status while it waits. They cannot choose a model for your recording.

Open the completed thread to see one reply for each topic. For example, a conversation about a release date and a customer notice has two direct replies. Open **Customer notice** to see what each speaker said, starting with the first exchange. If the conversation returns to the release date, that comment belongs under **Release date**.

Use the usual reply box to start a follow-up on the conversation, a topic or an individual remark. A thin line separates the last generated reply from the first follow-up. The reply count on each post covers its direct replies. People can continue the discussion without changing the original transcript.

In the post menu, choose **View original transcript** to see the words in recording order before the model grouped or corrected them. Search the text and choose **Go to post** to jump to the corresponding reply, even when it belongs to a different topic. The recording itself is never attached. The recorder owns the generated posts and can correct the speaker for a single turn or across the conversation. Assigning a name does not grant permissions or let the recorder act as another member.

## Choose where to process text

You can start speaking even if no text model is currently available. On a Mac, the list can include your personal models alongside the workspace options. Check the destination before sharing private text. A phone can make a paired thread private, but only the recording Mac can authorize text processing for that recording.

The workspace choices are enabled text models on the connection currently allowed for workspace tasks. A recognized lower-cost option takes precedence over an expensive or unpriced default. For example, a team can use Luna for transcripts while continuing to use Sol for other work. Another team might use Haiku for transcripts and Opus elsewhere. Choosing a model for a recording leaves the general workspace settings unchanged.

The recording device remembers a standard-cost choice for the same workspace, member and audience. It shows a warning when a model has a high or unknown cost. Opening the list or changing the selection sends no text. Only **Organize** authorizes the displayed model for this recording. An API gateway can set its own prices even if it lists a familiar model name. Private text requires permission before a workspace model receives it. Confirming a choice applies only to that recording.

The selected provider receives recognized words, temporary speaker numbers, uncertainty markers and short relevant excerpts. Words can include names and confidential details spoken aloud. The processing request has no tools, workspace search or access to other conversations. The Mac keeps personal credentials local. The server records usage for the selected model and stores the original text and resulting posts under the thread’s visibility rules.

The recording device can run the portable speech engine on its CPU. The workspace server does not install a dedicated language model. Text processing uses a connection you already have. A direct OpenAI GPT-6 Luna connection uses medium reasoning. Other providers use their own request formats and defaults. Check **Transcription** in model usage for reported token counts, including reasoning when the provider includes it in the total.

## Storage and recovery

The recording device keeps encrypted originals separately for each account, workspace and server. Pending and archived recordings have no age limit. By default, the original stays on the device after the thread is organized. The workspace server never receives the audio or speaker features.

In **Settings**, you can delete an archived original or turn on automatic deletion for this account and workspace on this device. Automatic deletion is off by default. It applies only when a subsequent organization succeeds. Turning it on leaves existing archives intact. A failure, starting a retry, restarting the app or switching accounts never triggers deletion. Active, pending and retryable recordings stay out of the archive list. Deleting the device copy leaves the published posts and original transcript intact. A confirmed discard cannot be undone.

While offline, the device can retain a stopped recording and a choice made from available options. Publication and text processing wait for connectivity, fresh channel access and confirmation that the selected model is still available. A receipt with the same ID prevents duplicated posts when a response is lost. A paired Mac must first register its signed Stop within 24 hours. Once registered, the same Mac session can present the original confirmation to choose a model later. An older thread marked expired before model selection can accept a choice if the device still holds the matching recording and the recorder still has access.

Retry on the recording device. If the selected provider is unavailable, restore that connection and retry. A recording cannot silently move to another provider, a more expensive model or a different account. When retrying a recording saved before model confirmation was introduced, you may need to confirm the destination on the recording device. A rules-only transcript cannot mark a thread as complete.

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
- The live pass produces provisional text. The final pass starts with fresh speaker and echo state. Stopping stores the captured audio locally, even when the network is unavailable. Only an explicit choice on the recording device can start the final pass. A recovered recording starts a new decoder. The [device processor](../packages/protocol/src/transcription-processing.ts) reads each track from the local queue, chooses quiet cut points and calls the engine in order. Only text, speaker labels, timing, uncertainty and topic assignments belong in the result. Dispose the engine on completion, cancellation or failure. No speaker vectors are serialized or shared between recordings.

## Recognition and review

The speaker model classifies silence, speech and overlapping voices in overlapping ten-second windows. The engine compares normalized speaker features from clean speech within this recording. A native recognizer can still run without the WASM speaker models using local spectral features with lower confidence. Neither method identifies a person. Detected collisions are left uncertain. A single microphone can lose a second voice entirely.

For final WASM recognition, a speaker change or a pause can start a new language decision. The device locale is a hint for short clips. A switch inside a single utterance can still be missed. Native language coverage depends on locally installed capabilities. Low-confidence words retain the `uncertain` flag. A clearly isolated voice can retain its anonymous speaker number even when the words are unclear. Ambiguous voices and uncertain personal attributions remain unassigned. An unflagged transcription can still be wrong, especially for negations, numbers, dates and competing voices.

The organizer keeps speech in chronological order and joins short continuations. During a call, the device compares the microphone and meeting audio for possible duplicates. Either signal can arrive first. The comparison uses speech levels, relative timing and recognized words. For an unclear microphone segment with brief nearby speech, the local Whisper worker can also try a second pass that isolates the louder voice. The engine checks the second pass against the other track before using it. Temporary audio features stay in memory. A later repetition remains a separate turn.

## Organizing replies

The [organizer](../packages/protocol/src/transcription-organizer.ts) sends bounded groups of consecutive turns. Repeated terms, topic changes and likely recognition errors provide hints. The model returns headings, grouping decisions, targeted text corrections and speaker changes. For example, a term split into several similar-sounding words can be repaired when the same dialogue gives a clear spelling. The recording keeps the recognized words and the initial voice assignment. It can resume an earlier topic and propose a different speaker based on the conversation. The client checks coverage, source spans and evidence, then applies the changes to the original turns. A proposed speaker cannot sign in, gain permissions or be linked to a member by the model. A person's explicit correction takes precedence.

Live captions do not spend language-model tokens. Each batch covers up to 40 turns, with a separate byte limit for long turns. The response lists topic labels and changes. Unchanged lines are copied locally. The client checks the proposed groups together across a long conversation to combine related fragments and select a title without sending the transcript for a second full pass. An invalid plan can trigger one retry for that batch. Each new batch receives selected evidence from earlier turns. The original transcript stays available in chronological order, including initial proposals that were later withdrawn. The model can still miss a correction or assign an answer to the wrong person. Check the original when an amount, deadline, condition or speaker attribution matters.

Recordings on the same uncapped workspace API connection can run concurrently. Each server process allows up to ten active requests per connection and queues up to twenty more for 30 seconds. Provider limits still apply. The workspace server releases the database connection while waiting for an uncapped API response. Connections with a monthly token limit, local engines and subscriptions retain separate limits. Batches from one recording stay in order so later remarks can refer back to earlier decisions.

Workspace processing checks access immediately before dispatch and verifies the final result against the active recording’s encrypted model responses. A personal call requires a recording-specific grant and an idempotent usage receipt. If a device sees another publisher working on the same recording, it waits for the result. A lost delivery acknowledgment can reuse a completed result.

When a later batch fails, **Try again** can reuse earlier responses for the same recording and model after verifying access and matching the exact requests. The server keeps encrypted workspace responses for up to 24 hours and removes them on completion. A recording-specific claim prevents concurrent attempts from charging for the same request. An interruption after a provider accepted a request but before its reply was saved can still require another paid call. Personal responses stay in the recording device’s memory until completion, dismissal or expiry. Restarting the client can lose this personal cache. An unconfirmed batch, an expired response or a different request may incur another model call.

To compare processing costs, open the model’s usage history and look for **Transcription**. Multiply each reported input and output token count by the provider’s corresponding rate. Missing counts mean the provider did not report them. Access to a shared model’s usage history does not grant access to a private conversation. People without access see **Private** in place of the thread link.

Run the focused tests from the repository root using the workspace Node version.

```sh
node --test packages/protocol/test/speech-engine.test.mjs
node --test packages/protocol/test/transcription-{client,selection,organizer,phrases}.test.mjs
pnpm --filter @work-system/mobile exec tsc --noEmit
```

For an end-to-end check, use isolated test recordings with a known transcript. Check a quiet room, a noisy two-speaker recording, two simultaneous call tracks and a language switch. Inspect the worker's requests during preparation, then disconnect the network before recognition. Compare each negative, correction, overlapping interval and repeated question against the recording at its timestamp. Separately test a missing model and a damaged cached model with no usable network. Recognition must fail cleanly when no verified local recognizer is available.
