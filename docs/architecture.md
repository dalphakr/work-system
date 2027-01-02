# 구조

Work System 앱의 구조와, 여러 세션이 같은 저장소에서 병렬로 개발하기 위한 경계를 정한다. PM이 관리한다(P-237). 구현하면서 달라진 내용은 같은 PR에서 이 문서에 반영한다. 스택을 고른 근거는 볼트의 `docs/기술 문서/스택 조사`에 있다.

## 실행 단위

| 단위 | 위치 | 하는 일 |
|---|---|---|
| 서버 | `apps/server` | Node 프로세스 하나가 HTTP 명령 API, WebSocket, MCP를 제공하고 웹 클라이언트의 정적 파일을 서빙한다. `DATABASE_URL`이 있으면 그 Postgres를, 없으면 내장 Postgres를 쓴다. |
| 웹 클라이언트 | `apps/web` | React 앱이다. 브라우저와 Tauri 창에서 같은 빌드를 쓴다. |
| 로컬 런타임 | `apps/local` | 사용자의 컴퓨터에서 도는 Node 프로세스다. 로컬 Git, 파일, Codex와 Claude Code 실행을 맡고 localhost의 HTTP와 WebSocket으로 웹 클라이언트에 기능을 제공한다. 요청은 토큰과 Origin으로 검사한다. |
| 데스크톱 앱 | `apps/desktop` | Tauri 2다. 웹 클라이언트를 띄우고 로컬 런타임을 sidecar로 실행한다. 통합본은 서버도 함께 실행한다. |
| iPhone and Android | [`apps/mobile`](../apps/mobile/README.md) | The native shells bundle a shared phone UI and built-in readers. They manage workspace sessions, events and file transfers. The workspace server reads project files from GitHub and serves Structured Data. |
| Mobile alerts | [Server and device setup](mobile-push.md) | The workspace commits per-device delivery jobs with inbox notifications. A worker checks access and settings again before sending through APNs or Firebase Cloud Messaging. Taps resolve an opaque notification through the signed-in client. |

브라우저만으로도 대화, Issue, 리뷰를 쓸 수 있어야 한다. 로컬 런타임이 필요한 기능(로컬 Agent, 로컬 파일과 Git)은 로컬 런타임이 연결됐을 때만 켠다. 개발과 E2E 테스트는 브라우저에서 하고, Tauri 빌드는 데스크톱 세션만 한다.

웹은 기기 연결 조회, 폴더 선택과 하네스 실행 파일 선택을 `apps/web/src/features/local/client.ts`에서 호출한다. Tauri가 문자열로 거절해도 경로와 연결 키를 화면에 보내지 않고 `LocalCommandError`로 복구 방법을 알린다. 선택 취소는 `null`로, 중단한 요청은 중단으로 유지하고 로컬 명령이 돌려준 구조화된 거절은 그대로 처리한다.

설치 앱은 저장된 세션을 복원할 때와 서버에서 새 쿠키를 받을 때 모두 `Secure`를 적용한다. macOS WebKit에서 열리는 게이트웨이는 `127.0.0.1`에만 바인딩한다. 미디어를 읽을 때 연결 주소는 등록 서버 또는 인증한 로컬 런타임이 제공하며, 요청에서는 검증한 미디어 경로만 가져온다.

하네스 선택은 기기에서 해당 회원의 전용 DB에 기록한다. 실행할 때 선택한 파일의 실제 경로, 소유권, 실행 권한과 파일 식별 정보를 다시 확인한다. 이전 버전에 경로만 저장했거나 선택한 파일이 업데이트로 교체되면 실행 파일을 다시 선택해야 한다. 선택한 경로가 없을 때만 기본 설치 위치에서 찾는다.

## 실행 규약

- Mac mini의 개발 기준은 Node 22.18 이상과 pnpm 12.23이다. 내장 DB는 `embedded-postgres@18.7.0-beta.19`의 PostgreSQL 18.7을 사용한다. 설치마다 DB 비밀번호를 만들고 데이터 디렉터리는 코드 배포 경로와 분리한다.
- 서버는 catalog에 있는 Hono와 Node 어댑터를 사용한다. Mac mini에 설치된 Node에서 공용 Request/Response 형식으로 HTTP와 인증을 연결할 수 있다. 웹 빌드는 `pnpm --filter @work-system/web build`, 서버 시작은 `pnpm --filter @work-system/server start`다. 서버는 `HOST`, `PORT`, `WORK_SYSTEM_DATA_DIR`, 선택적인 `DATABASE_URL`을 읽는다. `GET /healthz`는 서버 준비 상태를 반환한다.
- 개발 서버와 통합 검사는 임시 디렉터리와 사용 가능한 포트를 할당한다. 운영 Mac mini는 배포 때 결정한 주소를 유지한다. 배포 담당자가 검증한 주소와 설치본을 [개발 현황](status.md)에 기록한다.
- 단일 연결의 CRUD와 롤백은 PGlite로 시험할 수 있다. 두 계정이 동시에 변경을 만들거나 재접속하는 검사는 실제 PostgreSQL에서 한다.

### 클라이언트 릴리스

- The first public commit is version `0.1.1665`. Each first-parent commit increases the patch number by one. Each release uses the same version and first 12 digits of its source SHA for the server, web assets and both Mac apps. A workspace reports its running `version`, `build` and `minClientVersion` through `server.getInfo`. Only an incompatible protocol change requires raising the minimum. A newer app can connect to older patches on the same 0.x line. Compatibility is checked separately for each workspace.
- 브라우저는 시작, 실시간 재연결, 연결 중 30분마다 빌드를 비교한다. 셸은 Reload 뒤 작업 공간을 복원한다. 서버는 활성 빌드에서 빠진 Vite 해시 파일을 데이터 디렉터리의 `web-assets`에 24시간 보존한다. 이전 탭의 지연 로딩 요청은 원래 경로로 같은 바이트를 받는다.
- Both Mac apps check [GitHub Releases](../ops/release-mac.md) directly, including before any workspace is registered. Work System uses `desktop-update.json` and Work System Server uses `integrated-update.json`. Each app verifies the signed product, installer, platform, version, build, size and SHA-256 with its bundled public key. It downloads the DMG from the signed version's tag. A workspace cannot nominate an update or host an installer. Both normal quit and **Restart now** use the same save and cancel flow.

## 패키지

| 패키지 | 내용 |
|---|---|
| `packages/protocol` | zod 스키마. 엔티티, 명령의 입력과 출력, 실시간 이벤트. 서버, 웹, 로컬 런타임, MCP가 함께 쓴다. |
| `packages/db` | Drizzle 스키마와 DB 연결. |
| `packages/ui` | 디자인 체계. 토큰, shadcn base-nova 컴포넌트, 패턴, 화면의 표시 컴포넌트, Storybook. 디자이너 세션이 소유한다. |
| `packages/markdown` | Markdown 표시와 파싱. |
| `packages/editor` | Tiptap 기반 편집기. 볼트의 `submodules/markdown-editor`에서 가져온다. |

패키지는 빌드 없이 TypeScript 소스를 그대로 내보낸다. 앱의 번들러가 함께 컴파일한다.

## 명령과 이벤트

- 서버의 모든 기능은 명령이다. 명령은 `packages/protocol`에 이름, 설명, 입력 스키마, 출력 스키마로 정의하고, 서버의 모듈이 처리기를 등록한다.
- HTTP는 `POST /api/commands/:name`으로 JSON 입력을 받는다. 성공하면 출력 스키마의 값을 그대로, 실패하면 적절한 HTTP 상태와 `{error: {code, message}}`를 반환한다. MCP 도구는 명령 정의에서 Agent에 노출하도록 지정한 명령만 등록한다. 화면과 Agent가 같은 명령과 같은 권한 검사를 거친다.
- 상태가 바뀌면 명령이 이벤트를 발행한다. 이벤트는 워크스페이스 단위의 순번과 함께 DB에 저장되고 WebSocket으로 전달된다. 클라이언트는 마지막 순번을 기억하고, 다시 접속하면 그 뒤의 이벤트를 받는다.
- 이벤트에는 볼 수 있는 범위(채널, 사용자)가 붙고, 서버는 연결마다 권한이 있는 이벤트만 보낸다.

## Project discovery and membership

`projects.directory` supplies Browse projects. The workspace owner sees active and archived projects without linking GitHub. Rows contain only the project name, identifier, repository, visibility, archive state, membership and member count, plus a default channel ID when the viewer already has read access. The directory is unavailable to agents and plugins. The joined-project list, search, file references, event delivery and project reads use their existing visibility rules.

When a workspace owner chooses Join on an active project, `projects.join` checks the identity and push permission of the linked GitHub account against the stored repository ID and name. It records existing access without requesting an invitation or changing collaborators. Connecting GitHub and reconciling a public repository skip automatic grants to a workspace owner who has not joined. The server checks membership, archive state, account, repository and workspace ownership again before committing. Other workspace roles keep the public join and private invitation flows.

### Member status and project ownership

The workspace member total and channel rosters count active people. Deactivation retains channel membership, read positions, authorship and direct conversation history. The workspace directory separates active and deactivated accounts. Reactivation restores participation without returning transferred ownership.

For an eligible workspace manager, `member.deactivationPlan` lists the member's projects, including archived projects, and their active replacement candidates. A manager needs access to every affected project. The server rejects the entire request if a private roster would be exposed. Selecting a project member does not change GitHub permissions or invite anyone.

`member.deactivate` checks the expected account status and validates one explicit successor per project inside the transaction. Ownership changes, session revocation and deactivation commit together. Reassigning projects for an already deactivated account leaves it inactive. Older clients and delegated actions can deactivate accounts with no owned projects.

Directory-only project rows keep their status-independent membership totals so a workspace status change does not identify the person's private projects. Once the viewer has project access, the count reflects active members.

## Project access for Cloud Agents

Project settings lists connected Cloud Agents alongside people. An owner or admin can invite an agent as a member. Only an owner can grant or revoke the admin role or remove an admin. An invitation joins the agent to the default channel and leaves the connector's memberships and repository grants unchanged. Project counts include active invitees. Workspace and channel counts continue to describe people.

The server checks the authenticated agent's own project role for private channels, mentions, context, replies and requested actions. Each invitation is independent of the connecting member's role. Repository operations still require repository access. Operations that require approval retain that requirement. An invitation never opens a direct message or a private post.

Removal clears the agent's channel memberships and cancels its pending mentions and approval requests for the project. Rejoining cannot revive canceled requests. Older clients can continue to use the existing human membership commands.

## Recorded conversations

[Channel transcription](transcription-engine.md) turns local microphone and meeting audio into ordinary channel posts. The recording device performs speech recognition and initial speaker separation. The server checks channel access and creates a processing post before the selected workspace or personal model groups the text into topics and proposes wording and speaker corrections. On Stop, the recorder can show the choice immediately and post a metadata-only thread with the status `selecting`. The same recording ID binds one confirmed model and advances the thread to `receiving`. A delayed stop request cannot clear that binding. Higher-cost and unpriced API models require confirmation for each recording. Sending private text to a workspace model also requires permission. For uncapped workspace APIs, the server commits a short-lived claim before calling the provider and checks the recording again before storing the result. It then commits one child post per topic and all speaker turns under their topics in a single transaction. Ordinary replies work at every level. Only generated posts have transcript metadata. Each recorded turn links to its topic and its own post. Authorized readers can use those links to move between the discussion and the chronological original, which excludes later replies. Paired control sessions exchange temporary text, timing and control signals. Audio and speaker features stay on the device that captured them.

## Thread context and agent history

A turn has three independent coordinates. The selected post identifies the task. The conversation boundary determines which parent turns and completed items can be referenced. The current reader determines which of those sources are still visible. Neither a cached answer nor a previous approval grants access to a source or permission to act.

### Selecting the material

- `context.assemble` plans the path to the selected post, relevant earlier discussion, the post itself and its replies. It labels later corrections separately. It walks shared posts one hop at a time and stops at a missing or unreadable hop. A visited set prevents cycles and duplicate origins. Cloud mentions also apply the mentioner's current visibility and the agent's narrower channel policy.
- A file comment and its replies carry the saved selection from the visible root. The agent receives the project-relative file path, the saved start line, quoted text and up to 64 characters on each side. Text Editor selections also carry the ending line. Markdown can collapse blank lines, so only its recorded start is reliable. A plugin position contributes its display label and plugin name. Only a standard text position can also supply a quotation. The agent must verify the saved target against the current file before editing. A live editor selection is separate. The server never reads the working copy to assemble this reference.
- The reference travels with its source through authorized shares and context rebuilds. It stays out of channel summaries and editable Earlier notes. An unchanged session skips it on later turns. A missing, deleted or excluded root supplies no position, even if its reply remains readable. Cloud mentions keep their existing channel restrictions.
- The server keeps versioned excerpts for eligible public posts. A model may rank candidates, but each stored quote comes from a particular source revision. A shorter selection can reuse matching posts from a larger range. The planner reserves space for the selected post and essential context before asking for a ranking. It rechecks sources after waits. If a partial branch can include every selected post verbatim with its citation, the server can skip model ranking for those passages. It still checks each source before saving them. Private material stays out of shared summaries and automatic workspace-model requests.
- A manual Earlier edit belongs to its branch. The next read compares that edit's evidence with current material and shows subsequent changes. An edit cannot make a withdrawn source visible. For a long reference, `context_get_thread` accepts an `excerpt` query or offset. For shared material, pass the destination as `threadId` and the cited post as `excerpt.sourceThreadId`. Supply the returned version on subsequent pages. If a page becomes unavailable, refresh the authorized context before reading more.

The shared discussion wrapper identifies a forwarding relationship only when both ends survived selection and the access check. It keeps the original work and the receiving team’s additions in separate groups. A mention or a quotation inside a reply cannot establish the content of an unavailable source.

The device uses the selected model’s advertised window and available usage information when planning a turn. It reserves space for the request, instructions, plugin content and a reply. UTF-8 bytes give a conservative planning bound for the remaining conversation when exact counts are unavailable. The server’s character and source limits still apply. Only the provider’s usage record is a token measurement.

### Keeping model requests small

The built-in harness checks the count and encoded size of the extra tool definitions on every provider, including compatible endpoints and local models. It keeps a small catalog inline when the model has room. For a larger catalog it offers the core tools and a local `tool_search` function. The search runs over the current run's available tools. A query can use names or keywords. Use `*` and the returned offset to browse, or the exact name to request a large definition on its own.

The next step receives the selected definitions. It can keep up to eight extra tools within 8 KiB, subject to the provider limit and the model's remaining space. Older results can be found again. Discovery never changes the executor, input validation, plan restrictions, access checks, approval flow or work log. No tool list or search result is shared between runs. A lookup can add a model call, so compare complete tasks as well as first requests.

Stable instructions and tool definitions come before changing conversation data. The OpenAI routes can send a thread-scoped cache key. A provider decides whether to reuse any of the prefix. Other providers do not have to understand this field. The runtime still assembles the authorized input, including the current versions of all selected sources. No prompt text is stored for provider caching.

### Continuing a session

Write continues the current session. Write with AI inside an AI thread freezes the parent when the side conversation starts. It includes a prompt already in progress and completed intermediate items, and excludes the streaming answer, open calls and later results. Edit and resend stops immediately before the selected prompt, including inside a side conversation. A child treats inherited instructions, work plans, calls and approvals as historical information.

The server compares the selected material with an opaque receipt bound to the reader, destination, watermark and delivered representations. An intact native session can receive only additions. A lost or unverifiable boundary, changed access, superseded material or a different model can require a fresh snapshot. A stateless turn asks for the full applicable context. If a resumed or forked session cannot be used, the device reconstructs history from authorized records and refetches external context at the original anchor.

On a verified continuation the device can omit unchanged location details. This hint lasts only in memory and is checked against the previous completed delivery. If the location changes or continuity is uncertain, the device supplies it again. The built-in harness already receives the working directory in its instructions, so its location can use `.`. Preparing a turn resolves only the current project. The `context_get_location` tool still returns the complete list of available linked projects.

The device marks delivery uncertain before dispatch and commits the checkpoint only on completion. A failed attempt, a context preview or a log read cannot move this boundary forward. The server privately associates a delivered run with source IDs and revisions, including tracked tool reads. On replay it checks the current sources behind generated answers as well as the answers themselves. Reading a private delivery record requires the owner, the corresponding run and current source access. This protection governs subsequent reads and model inputs. It cannot recall text already sent to a provider or erase a message someone already saw.

After access changes, a past answer can return to history only if the device can verify its earlier delivery against the current reader, frozen boundary and source revisions. A different source revision requires new evidence. A newly visible update cannot extend a side conversation’s parent history.

### Reading a conversation during updates

A device reads an imported conversation and its channel metadata from one completed export. The conversation list can use the published discovery index during a download. A display read for a different channel can proceed once the current refresh has confirmed its membership and finished reconciling that channel. Importing history into a session or compacting it still requires a separate authorization check.

Conversation panes for one account share an event connection. Resizing a pane keeps that connection open. When the first pane closes, pending recovery uses a remaining reader. Closing the last pane stops new sends and leaves unsent posts on the device. An accepted send can still finish.

The Threads count and the Unread and All pages use the same visible branches. A branch needs a readable reply. A counted notice on the followed post itself can qualify the branch for Unread. A delegated read checks the sources behind generated answers before using them in counts, ordering or unread markers. A readable reply keeps its own notice even if its parent answer is unavailable.

### Restoring a private conversation

The device stores the authorized replies before an imported conversation can open a side chat. The side chat can then use the same history immediately or after a refresh. It keeps the original cutoff even when the parent later changes.

A question and its answer can have the same timestamp. The server can confirm the pair from a queued prompt or a bound prompt reservation and its origin. It checks ownership, the thread, the completed attempt, its parent and the visible revisions. The device matches the pair across pages and updates. If the answer came first, the device exchanges just those two positions for replay. It also checks the frozen versions in a side chat. Missing or ambiguous evidence leaves the order alone. The cache file and its paging cursor keep their original order.

A server restart can invalidate a receipt while all of its sources remain available. Before carrying answers into a new session, the device checks the saved delivery, the earlier answer versions and the frozen passages against the current authorized view. When the latest answer and the imported history refer to different attempts, each needs its own evidence. An unavailable child answer does not invalidate an independently verified parent. An older client may have already lost the evidence for some answers. Membership alone cannot restore them.

Editing a private question changes the combined history even if every earlier answer is unchanged. The live parent can rebuild from the current questions if the answer versions match the last completed delivery and its final answer matches the synchronized copy. A revision notice tells the agent that an earlier answer may refer to the previous wording. The device drops the old automatic summary and rechecks the questions before dispatch. If this happens during manual compaction, compaction stops and the next ordinary turn can rebuild.

A failed attempt may have a record of which sources it received. That record cannot advance the checkpoint. The device detaches the incomplete session. It can recover an earlier completed delivery only after checking its own journal, scope, sources and answer versions again. The failed attempts stay in the user's records but their requests and unfinished answers stay out of this replay. Unresolved tool activity or an ambiguous delivery prevents this recovery. If a return after an access change fails, the device excludes the unsent or interrupted turn even when it cannot recover the earlier answers.

On a small model window, the device checks how many bytes the authorized history actually needs in each adapter. When the whole history cannot fit, it prioritizes the original purpose and the latest imported and local exchanges, then selects relevant passages within the remaining space. When space is tight, the device can quote several parts of the last request, including changes of plan and prohibitions. It marks the gaps and counts omissions and excerpts. For a short imported exchange, the device can use a shorter read-only instruction if that allows every post and its citation to fit. The frozen parent consumes its share first. The built-in harness also checks explicit reply limits on supported direct requests against the estimated space left after serializing the input and tool definitions.

For a native session, permission to read a post and evidence that the model received it are separate. The device records which full posts and edit labels reached the adapter on a completed turn. It binds those positions to the verified download and session. A notice or excerpt cannot mark a post as delivered. If a later request leaves more room, the device checks whether a fresh session could recover a missing opening question, recent exchange or correction without losing any of those already delivered. It rechecks the live sources and the actual selection before switching. Otherwise the existing session continues with changes only.

Losing access to a source can invalidate earlier answers on this device. The log stays redacted even if access returns. A later request can temporarily reuse a synchronized answer only if its producer and a separate completed input that included it still pass the owner's access and revision checks. The device verifies the entire original list, including entries outside the recovery window. It considers at most 32 local answers, keeping the first and the 31 most recent when there are more. The last answer before access was lost cannot serve as its own evidence. If the proof is missing or changes, the device withholds the affected history.

In a short conversation, a revision can remove the final answer from the current export while an earlier delivery remains valid. A device that recorded the exact ordered input of the preceding delivery can choose that input before it requests access. It checks the entire earlier input and up to four local answers in one batch. The device omits the last two answers. The device repeats the checks before use. It never retries a denied list with fewer answers. Older checkpoints without this record cannot use this recovery path. A denied or interrupted return cannot use an ordinary history match to restore local answers on a subsequent turn.

### Inspecting a conversation

`View context` reads the current discussion. Earlier shows how the selected branch began. Body and Replies show the selected post and the discussion below it. A saved edit affects other authorized readers in the indicated scope. Reset rebuilds only that section. Each tab holds its own unsaved draft. Automatic updates keep the edit separate from later changes. Record personal instructions in a private conversation. Saving an edit to a shared summary would also change what other readers receive.

The work log describes what the device sent for one answer. The Context row groups posts by section and distinguishes full text, shortened passages, summaries and omitted entries. A change since an edit can also count as a source. A turn with no new context can still use earlier material in an intact session.

`Show sent context` requests the workspace discussion text for that answer on the originating device. This view excludes the prompt, agent history, instructions, plugin data and attachments. The application checks the owner and current source versions before returning the text. Source links use current post previews. The ordinary journal query excludes the private text and previews. Closing the detail or losing access discards the temporary view. Publishing a conversation leaves the private delivery record with its owner.

In this example, Rachel edited Earlier and then updated the original post to require anonymized parcel IDs. The preview shows both versions. The work log shows how the agent received the discussion, including a summary of 36 replies. Both versions use the same synthetic conversation.

| View | Current | Previous |
| --- | --- | --- |
| Thread context | [Edit and later correction](assets/thread-context/earlier-after.png) | [Serialized discussion](assets/thread-context/earlier-before.png) |
| Work log | [Delivery by section](assets/thread-context/work-log-after.png) | [Post identifiers](assets/thread-context/work-log-before.png) |

## 데이터

08 DE-14의 `data.apply`는 리뷰를 꺼 둔 기본 RDB의 구성원이 원본 브랜치에서 선택한 행 변경을 요청 ID와 함께 받는다. 제한된 쓰기 역할로 원본을 반영하고 요청 결과와 이력을 한 트랜잭션에 저장한다. 충돌 시 원본 변경을 모두 취소하고 충돌 결과를 보존한다. 기기는 성공 응답의 변경 ID와 버전이 같은 기록만 정리한다. 응답이 유실돼 그 버전이 기기에 남아 있어도 원본 브랜치 미리보기는 같은 회원·RDB의 성공 영수증에 있는 정확한 버전을 다시 적용하지 않는다. Agent 기록은 기기에서 변경을 합친 뒤 실행 위임으로 `data.attestRecordedChange`를 호출해 증명을 받는다. 서버는 워크스페이스·회원·실행·확정된 DataChange를 결속하며, 반영 시점에는 현재 구성원의 권한과 제출된 기록 증명을 각각 확인한다. 사람 기록에는 증명이 필요 없다.

08 DA-03의 Agent 원본 반영 미리보기는 행 개수와 Table당 앞쪽 5행, 구조 변경과 되돌릴 수 없는 변경을 함께 반환한다. Table·Schema 삭제는 `agentRun.approveAction`이 저장된 호출의 삭제 목록과 이번 응답의 이름을 대조한 뒤에만 승인한다. 실행이나 모델 설정에 대한 승인이 이 확인을 대신할 수 없다. 승인 뒤에는 구성원의 원본 반영과 같은 트랜잭션에서 검토 정책과 기록 버전을 다시 확인한다.

MT-02·MT-07의 기본 RDB Metric View는 `metricView.save`와 `metricView.delete`로 기기에 기록할 YAML의 전후 값을 계산한다. 원본 저장은 현재 RDB 참여 및 검토 정책을 확인한 `data.apply`에서만 일어난다. 원본의 YAML, 워크스페이스별 Metric 이름, 이력, 반영 영수증 및 `metricView.updated`는 같은 트랜잭션에 기록한다. PostgreSQL 식 검증은 DQ-12의 제한 구성원 연결에서 일반 DDL을 막고 Parse/Describe까지만 수행한다. 이관은 내부 정의 표와 이름의 고유 키를 추가한다.

`metric.list`는 현재 열람 가능한 원본 정의의 이름·표시 이름·설명만 제공한다. `metricView.get`은 현재 접근 권한과 선택한 Issue 또는 원본 브랜치에서 게시·기기 변경을 합친 YAML을 읽는다. 상세는 현재 카탈로그의 검증 결과를 저장된 정의와 분리하며, 검사 중단과 정의 오류를 별도 값으로 반환한다. 비공개 RDB를 명시한 호출은 404이고, 모든 RDB를 요청한 목록은 볼 수 없는 정의를 생략한다.

08 MT-06·DA-05·07의 로컬 MCP는 등록된 실행의 `metric_query`에서 생략된 브랜치를 현재 Issue 또는 원본으로 정한다. 현재 등록으로 RDB와 브랜치 권한을 확인하고 같은 기기의 변경만 `metric.query`에 보낸다. 공개 RDB 비참여자는 기기 변경 없이 조회할 수 있다. 응답 직전에 브랜치와 기기 판을 재확인하며, 완료된 호출의 실행 SQL은 같은 답글의 작업 기록에 남는다.

08 DC-01·02와 MT-04의 Metric View 채널은 `dataChannel.get({rdb, metric_view: name})`으로 읽는다. 첫 글을 게시할 때 이름 주소와 현재 원본 정의의 UUID를 확인해 채널을 만들며, 공개 글은 RDB 상위 채널의 하위 글·이벤트에 나타난다. 정의가 지워져도 같은 이름의 채널과 글을 보존하고, 재생성 뒤 그 주소에 글을 쓰면 새 정의 UUID를 연결한다. RDB 접근을 잃은 독자에게는 기존 글과 상위 이벤트도 가려진다. 1400 이관은 새 채널 유형을 모르는 서버의 기동을 차단한다.

08 DC-07과 04 8-5에 따라 `context.getChannel`, `context.getThread`, `context.assemble`은 현재 독자가 볼 수 있는 데이터 채널의 `location`을 제공한다. Table 위치는 구조 새로고침이 확정한 현재 주소를 사용한다. 원기기 Runtime은 첫 Agent 입력에 이 위치를 넣고, 원본 표의 행값은 Context에 담지 않는다.

04 8-13의 `shared_from`은 현재 독자가 원본을 읽을 수 있을 때에만 원본 데이터 채널의 위치와 채널 Context를 포함한다. 채널 요약을 재사용하는 동안에도 위치는 현재 주소를 따르며, 기기 세션 캐시는 갱신할 때 접근이 회수된 원본의 ID를 `null`로 바꾸고 위치를 지운다.

데이터 PR의 `pullRequest.createData`는 `pull_request.recordingProofs`를, `pullRequest.addDataChanges`는 최상위 `recordingProofs`를 받는다. 맵의 키는 선택한 Agent 변경 ID다. 서버는 생성 대상 Issue 또는 잠근 PR의 Issue에서 기기 원문·판·기록자·Agent를 재확인한 뒤 순서와 표 묶음을 정한다. 같은 행을 접으면 최신 기기 기록의 소유자·Agent·기록 시각을 저장한다. 증명은 재전송 시에도 확인하며 Diff·History에는 변경의 기록자와 Agent, History의 반영자에는 병합한 구성원이 남는다.

직접 추가한 행에 추적 장치와 검증된 기본 키 또는 고유 키가 있으면, 서버는 INSERT가 반환한 실제 키로 행 식별자를 같은 트랜잭션에 보관하고 `accepted[].originalRowId`로 돌려준다. 재전송은 최초 영수증을 읽는다. 추적을 준비하지 않은 표와 식별할 수 없는 행은 기존대로 ID·버전만 수락한다. 과거 영수증에 현재 행의 ID를 채우지 않는다. 추가를 반영하기 전에 열어 둔 편집에서 수정이나 삭제를 계산할 때는 같은 회원·RDB의 수락 영수증에 기록된 행 ID가 현재 키에서 관찰한 ID와 일치해야 한다. 편집 전 값도 다시 확인한다.

08 DE-05의 `data.getApplyConflict`는 최초 요청의 전체 변경과 같은 순서를 받아 저장된 해시, 반영 요청자, RDB 및 실제 충돌 변경 ID를 확인한다. 원본 행의 수명이 확인될 때만 수정할 열(삭제는 전체 행)의 현재 값과 기록 값을 대조한다. 값이 다른 열에는 현재 값·기록 값·내 값이 포함되고, 삭제의 내 값은 null이다. 같은 키를 재사용한 다른 행의 값은 제공하지 않는다. 식별 키를 바꿀 때는 기존 행의 수명과 편집 전 값을 확인한 같은 잠금 안에서, 제한된 읽기 역할로 새 키가 다른 행에 점유됐는지만 검사한다. 이를 확인한 기기(`includeKeyConflict:true`)에는 `key_occupied`와 `keep_original`만 제공한다. 조회 결과의 stamp는 사용자가 비교한 판을 구분하며, 적용은 새 요청에서 이전 값을 다시 검사한다.

08 DH-03의 `dataHistory.revert`는 직접 반영 영수증의 변경 ID·버전·행 ID를 해당 이력과 대조한다. 데이터 PR은 병합 트랜잭션에서 추적된 추가의 행 ID를 내부 이력 열에 기록한다. 수명이 확인된 같은 행의 현재 값 전체가 추가 당시와 일치해야 별도 반영할 삭제 변경을 계산한다. 이전 영수증에 증명이 없거나 다른 행이 키를 재사용하면 해당 변경 ID를 충돌로 반환한다. 표마다 격리 사본에 기기 변경을 한 번 재생하고 각 역삭제를 독립적으로 검증한 뒤 이력의 역순으로 반환한다. 역삭제를 실제로 반영할 때도 행 수명과 값을 다시 확인한다. 같은 반영 이력의 어느 표에든 구조 변경의 `keptValues.kind`가 `not_kept`이면 계산 전에 항목 전체를 409 `conflict`로 거절한다.

08 DV-09·14의 `dataBranch.checkMove`는 현재 등록과 목적지(RDB·원본 또는 Issue) 접근을 확인하고, 서버가 읽을 수 있는 게시 PR과 기기에서 합친 현재 RDB의 최종 변경을 반영 순서대로 센다. 다른 RDB는 기기가 같은 `countDataRows`로 계산한 목적지 소계만 보낸다. 같은 표의 증명된 행 수명과 식별 없는 INSERT의 변경 ID를 사용하며 DV-20 보존 행을 더한다. 10,000행까지 `{rowCount}`를 반환하고 초과하면 `too_many_changes`로 거절한다. 서버는 변경이나 검사 영수증을 저장하지 않는다. 기기는 성공 뒤 같은 목적지·출발지 판인지 확인하고 이동한다.

08 DA-05·06과 DR-07의 Issue 행도 기기에서 변경을 합친 후 실제 실행 위임으로 `data.attestRecordedChange({branch,change})`를 호출한다. 서버는 현재 RDB 참여·Issue 열람과 기록자를 확인하고 Issue UUID·회원·워크스페이스·실행·최종 행 전체를 서명한다. 원본은 기존 증명 형식을 사용한다. PR 담당은 현재 권한을 확인한 뒤 PR의 순번이나 표 그룹으로 바꾸기 전에 `verifyIssueRecording`에 확정 Issue와 제출 원문을 전달한다. 같은 Issue로 명시적으로 이동한 행은 이동 증명을 그대로 사용한다. 발급과 검증 자체는 원문을 서버 작업 이력에 남기지 않는다.

08 DV-14에서 회원이 Agent 기록을 옮기면 기기는 `data.attestMovedRecordings`에 이동 요청 ID, 양쪽 브랜치와 기기 판 해시, 각 브랜치의 최종 ID·버전·순서, 원래 변경과 증명을 보낸다. 서버는 현재 RDB·목적지 접근 및 원래 실행의 서명을 확인하고 새 순번과 목적지 표 그룹을 적용한 변경 전체를 회원·워크스페이스·실행·최종 브랜치·요청 ID·계획 해시에 결속한다. 기존 원본 기록 증명은 원본 브랜치에서만 출발할 수 있다. 출발지 잔여 행이나 목적지 기존 행의 순서가 바뀔 때도 같은 검사를 거친다. 표 그룹 ID를 바꾸려면 같은 회원·RDB·종류·스키마·표·OID에 속한 기존 목적지 변경을 계획에 포함한다. Agent가 기록한 근거 행은 목적지에서의 서명을 추가로 확인한다. 기기는 같은 SQLite 트랜잭션에서 양쪽 판, 목적지 근거 행의 ID·버전·표 그룹, 이동 영수증을 확인한다. 이후 원본 반영과 결과 재조회는 해당 반영의 요청 ID와 현행 권한을 사용한다.

08 DH-01·02의 `dataHistory.list`는 기본 RDB의 반영 기록을 시각과 반영 ID 내림차순으로 100건씩 반환한다. 표를 지정하면 그 표에 반영한 변경만 보여 준다. 매 조회에서 RDB 열람권을 확인하며, 연결된 프로젝트와 글을 읽을 수 있는 구성원에게만 PR 제목과 ID를 제공한다. DH-03의 `dataHistory.get({rdb,id})`는 같은 열람 판정으로 그 반영의 전체 변경을 반환한다. 상세와 `list({…,includeRevertStatus:true})`는 반영 전체에 `keptValues.kind = not_kept`가 있을 때만 `revertBlockedByUnkeptData:true`를 준다. 표 목록에 실리는 변경은 그 표로 제한한다.

- 스레드가 중심이다. 채널의 글, 답글, Issue, PR, 리뷰, Agent의 답변이 모두 `thread` 행이고 `parent_thread_id`로 중첩된다. Issue와 PR은 스레드에 붙는 별도 테이블이다.
- 본문은 Markdown 원문으로 저장한다. 워크스페이스 관리자는 설정 화면에서 조직의 GitHub App을 만들고 설치한다. 프로젝트 초대·추방을 저장소 권한에 반영하고, PR·리뷰는 연결한 구성원의 GitHub 계정으로 작성한다. 웹훅 수신이 어려운 Mac mini에서는 서버가 PR 상태를 주기적으로 조회한다. 프로젝트 하나는 저장소 하나다. Issue를 만들 때 담당자 기본값은 원글 작성자이며, 담당자를 변경하면 My issues 목록도 현재 담당자에 맞춰 바뀐다.
- 로컬 런타임은 Private 스레드와 Agent 대화를 사용자·서버·프로젝트별로 로컬에 먼저 기록한다. 로컬에 기록한 직후 작성자 전용으로 서버에 동기화한다. 작성자는 다른 기기에서 이 기록을 내려받아 볼 수 있다. 공개 전환은 같은 스레드의 공개 범위를 변경한다. 공개 전에는 목록, 답글 수, 검색과 이벤트에서도 작성자의 접근 범위를 지킨다.
- 04 2-5·2-8·2-9의 일반 AI 스레드는 빈 원글, 프롬프트 답글, Agent 답글을 로컬 트랜잭션 하나로 기록한다. 원글은 Agent가 `thread.update`로 쓴다. 첫 실행이 끝나도 비어 있으면 런타임이 프롬프트 첫 줄의 최대 80자를 보낸다. 서버는 현재 원글을 잠근 뒤 비었을 때만 저장하며 앞선 편집이 있으면 그 본문을 기기에 돌려준다. 사이드 채팅의 원글은 프롬프트다.
- 03 PR-17의 로컬 병합은 현재 Issue 체크아웃과 승인 시점의 원격 head·base를 두 ref의 fetch 결과로 확인한 뒤 시작한다. 기기 등록에 저장한 병합 ID로 앱이 시작한 Git 병합을 다시 열거나 취소한다. 취소 직전 충돌과 무관한 staged 변경이 생겼으면 그 변경을 보존하고 취소를 멈춘다. 충돌 스테이지와 작업 파일의 읽기 판에 수락을 묶는다. 전체 충돌을 해결한 뒤 merge 커밋에 원래의 두 부모를 검증하고 Issue 브랜치에 push한다. 전송 실패나 응답 유실에서 같은 로컬 커밋을 재사용한다. 충돌 Drawer의 주소나 이력은 PR 접근을 확인한 뒤 현재 기기의 기존 병합을 읽는다. 진행 중인 작업이 없으면 PR을 연다. push가 이미 끝났으면 PR과 커밋 활동만 새로 고친다.
- 03 ST-07·MG-08에서 Issue 완료와 PR 직접 병합은 서버가 병합을 확인한 뒤 같은 기기 명령 `local.cleanupMerged`를 호출한다. 실패 때에도 오는 `mergeFinished`나 편집 가능한 제목만으로는 정리하지 않는다. 기기는 Issue 식별자와 브랜치, 병합된 head에 로컬 커밋이 포함됐는지 확인한다. 현재 브랜치를 바꿀 때에는 연결한 저장소에서 기본 브랜치를 가져온 뒤에도 새 변경과 실행 중인 Agent를 확인한다. 로컬 변경이 있으면 그대로 두고, 실행 중이면 그 프로젝트의 실행이 모두 끝난 뒤 다시 판단한다.
- 03 SY-02·MG-09.4에서 다른 사람이 병합해도 현재 회원이 받은 PR 갱신·병합 종료 알림을 계기로 서버에서 PR, Issue, 프로젝트 권한을 확인한다. `files_merged`와 `merged`에서 파일만 정리한다. 데이터 반영은 별도 승인 흐름을 따른다. 직접 병합 응답과 알림이 겹치면 같은 회원·프로젝트·Issue·PR·head의 기기 명령을 공유한다. 조회 거절, 세션 종료 또는 권한 회수 시 새 정리를 시작하지 않는다.
- 개발용 임시 DB는 스키마 정의로 초기화할 수 있다. 상시 운영 DB에는 기존 데이터를 보존하는 버전별 스키마 변경을 적용한다.

소유자가 첫 공용 모델을 등록하면 워크스페이스를 사용한다. API Key, 로컬 LLM, 관리자가 서버 전용 Codex에 로그인한 공용 구독을 연결한다. 흐름 1 이후 Agent에 채널 요약, 요약 뒤의 이벤트와 현재 스레드 원문을 제공한다. 로컬 하네스는 Codex부터 연결한 뒤 Claude Code를 연결하며 프로젝트별 세션을 복원한다. 기기 간 캐시는 Work System 형식으로 유지하고 새 기기에서 하네스 공식 API에 대화 이력을 전달한다.

04 13-10~13-13의 세션 캐시는 기기의 워크스페이스·회원별 디렉터리에 채널 Context와 최상위 스레드 단위 JSONL을 보관한다. 서버는 현재 회원에게 보이는 글만 `cache.exportChannel`과 `cache.listChanges`로 돌려준다. 기기는 실시간 이벤트와 변경 커서로 캐시를 갱신하고, 채널 열람권을 잃거나 로그아웃하면 해당 파일을 지운다. 다른 기기의 AI 스레드를 이어갈 때는 서버가 확인한 분기 범위 안에서 최근 이력과 생략 안내를 하네스에 넘긴다.

공용 Codex 구독의 각 서버 작업은 빈 폴더에서 독립된 임시 텍스트 턴으로 실행한다. 서버 환경 변수 `WORK_SYSTEM_SERVER_CODEX_CONCURRENCY`는 AI Model 등록 하나에서 동시에 실행할 작업 수이며 기본값은 2다. 나머지는 등록별로 들어온 순서대로 기다린다.

Private 스레드는 작성자가 공개한 뒤에만 공유할 수 있다(T-45). 공유할 수 있는 글을 채널, DM 또는 나와 채팅으로 보내면 대상에 원본을 가리키는 공유 스레드가 생긴다. 보는 사람이 원본을 읽을 권한이 없으면 잠긴 카드를 반환하고, 대상의 공유 글과 답글은 대상의 권한에 따라 보여 준다. 원본 권한은 조회 시점마다 확인한다(P-056).

## 웹 클라이언트

- 화면은 모두 탭이다. 탭 관리자가 탭 목록, 탭별 히스토리, 배치(메인, 분할, 플로팅, Drawer)를 가진다. 가로 배치 이후 세로 모니터 배치와 세로 탭 목록을 구현한다. 탭의 내용은 위치 값(예: 채널, 스레드, My issues)으로 정해진다.
- 기능은 `apps/web/src/features/<기능>` 폴더에 두고 레지스트리로 연결한다. 화면 레지스트리(위치 종류, 제목, 아이콘, 컴포넌트), 사이드바 구획, 단축키와 우클릭 메뉴의 명령이 있다. 기능을 더할 때 셸 코드를 고치지 않는다.
- 사이드바는 메뉴 목록 영역이 스크롤을 소유한다. 알림과 프로젝트의 공통 Empty는 그 안에서 남은 높이를 사용한다. 설정 Navigation의 옵션과 Reset은 오른쪽 본문이 함께 스크롤한다. 브라우저 기본 스크롤바와 공통 Scroll Area는 투명한 트랙과 같은 손잡이 색 토큰을 사용한다.
- 서버 데이터는 TanStack Query로 읽고, 실시간 이벤트를 받아 캐시를 고친다.

01 I-15의 대화 초안 본문과 파일 참조는 워크스페이스·구성원·작성 위치에 묶어 기기에 저장한다. 데스크톱은 기존 계정별 셸 스냅숏으로 옮겨 루프백 포트가 바뀌어도 복원한다. 01 T-10의 작성 중 스레드 참조는 Markdown 링크를 유지하고, 확인한 권한과 탭 열기 규칙을 본문 참조 칩과 공유한다.

06 FL-16의 파일 조작은 로컬 명령에서 파일 시스템의 권한·쓰기 실패·사라진 경로를 구분한다. 웹은 실패한 확인 Dialog를 열어 둔 채 파일 목록과 변경 상태를 새로 읽는다. 대상 경로가 사라졌다는 응답을 받으면 그 확인에서 실행을 막고, 새로 읽은 트리에서 대상을 선택하면 다시 확인할 수 있다.

06 FA-07의 파일 댓글은 현재 문서의 인용 위치나 플러그인이 판정한 위치를 사용한다. 위치가 사라지면 댓글 목록의 스레드 머리줄에 Outdated를 표시하고 같은 판정으로 인용 버튼을 비활성화한다. 비공개 스레드는 머리줄에 Private 표시도 유지한다.

06 FL-01·FC-09와 07 CC-04·CC-05에 따라 로컬 파일을 이름 변경한 경우 Drawer와 플러그인 호스트가 같은 원래 댓글 경로 해석을 사용한다. 호스트가 기기의 등록과 체크아웃을 확인해 조회 경로만 정한다. 서버는 현재 File 뷰와 같은 프로젝트 권한과 스레드 가시성을 확인한다. 인용 위치와 Outdated는 바뀐 이름의 현재 파일 프레임에서 계산한다.

06 화면 절의 인라인 댓글 강조 Tooltip을 위해 `plugin.comments.list`와 `plugin.comments.create`는 현재 독자가 볼 수 있는 댓글에 선택 필드 `authorName`을 함께 돌려준다. Markdown File의 유효한 강조에 포인터를 올리면 가장 최근에 게시된 댓글의 작성자와 본문 첫 줄을 Tooltip으로 보이고, 같은 구간에 여러 댓글이 겹치면 작성자 뒤에 ` +{n}`을 붙인다. 첫 줄이 비어 있으면 작성자만 표시한다.

## 설치형 플러그인

Project Files resolves active File handlers separately for each kind and extension. An enabled workspace choice takes precedence over a manifest's optional `preferred: true`. Among equally preferred handlers, the first registered type wins. Activating, disabling or removing a release recomputes the selection without rewriting the workspace choice. A Dev copy can shadow its own implicit installation on that device. Existing tabs retain their selected views.

A `kind: "file"` declaration may set `template` to a complete, nonempty package file with the same extension. The creation policy accepts ordinary non-macro DOCX, XLSX and PPTX packages, passive PDF and PDF-compatible AI documents without object streams, PSD v1 and text DXF drawings. It does not run a generator. The package author supplies a blank that reopens in the editor. Folder templates still use a directory and `required` paths. The template menu, typed New file paths and the user-confirmed `work-system/customFile.create` dialog use the active release and the selected local checkout. The runtime checks write access and branch again before publishing a staged file with an exclusive hard link. A failed template request never retries as an empty file.

Custom Apps의 설치 목록은 `plugin.browse`로 [커뮤니티 플러그인 저장소](https://github.com/dalphakr/work-system-plugin)의 최신 정식 릴리스에 있는 `catalog.json`을 조회한다. 서버는 목록을 1분간 캐시한다. `plugin.inspect`와 `plugin.add`는 선택한 이름과 SHA-256을 받아 해당 릴리스 태그의 ZIP을 확인한다. 다운로드 URL은 서버가 정한다. 서버 실행 프로그램이 포함된 패키지, 목록과 다른 해시·크기·이름·버전·확장자는 거절한다. 목록의 편집 지원 정보는 안내용이며 실제 쓰기 권한은 호스트가 결정한다. 설치한 패키지는 기존 ZIP 경로로 저장되고 업데이트도 기존 패키지 검토 절차를 따른다. 파일 형식이 없는 독립 화면도 등록할 수 있다. 검토한 사이에 패키지가 바뀌면 새 내용을 확인한 뒤 다시 Add를 눌러야 한다.

설치한 플러그인이 현재 프로젝트의 File 화면으로 열리면 호스트가 `ui/initialize` 응답의 `hostContext["work-system/context"]`에 `fileWorkspace` 지원 여부를 알린다. 첨부, 과거 판, Preview, 본문 안의 내장 화면에는 다음 기능을 부여하지 않는다.

- `work-system/storage/read`와 `work-system/storage/write`는 이 기기의 워크스페이스·회원·플러그인별 설정을 저장한다. 문서별 데이터는 릴리스·프로젝트·출처·문서 URI까지 구분한다. 각 저장 공간의 한도는 직렬화한 UTF-8 기준 512 KiB다.
- `work-system/files/select`로 직접 고른 같은 프로젝트의 파일은 호스트가 별도 기록한다. 다시 열 때 `resources/read`는 현재 화면의 권한으로 `plugin.selectFile`을 다시 거친다. 플러그인의 설정이나 경로만으로 읽기 권한을 만들 수 없다. 로컬 파일에서 `customFile.list`로 조회하는 일반 파일도 같은 기기와 프로젝트 안의 등록된 확장자로 한정한다.
- An installed local folder File may list regular files of one declared type in the same project. The host supplies the exact folder URI. A list returns metadata only. Project Files filters candidates on the device and rechecks the exact choices before requesting grants, including extensionless files. Project Files selections and an exact, visibly selected row confirmed in the editor's picker are read-only. Cancel and dismissal grant nothing. Only a successful read can persist a choice, scoped to that member, release and document. The host reauthorizes it on reopen. The runtime checks the original checkout, folder requirements, current Git visibility and regular file identity on read. Folder members keep their original grant. Folder exports and completed background jobs use Download.
- For an in-editor folder asset picker, use one visible native modal opened with `showModal()`. Mark its single affirmative button with `data-work-system-confirm-file=""` and its single-selection control with `data-work-system-file=""`. Set `option.dataset.workSystemUri` (`data-work-system-uri`) to the exact `resourceUri` returned by the latest regular file list. A trusted activation permits one matching read within 1.5 seconds. The button text is unrestricted. The native option label (including any `label` attribute) and option text must match each other and uniquely identify the same listed file. Use its exact project-relative `path`, `path · source`, `projectName / path · source` or exact `resourceUri`. Duplicate URIs and ambiguous presentations are rejected. Leave Cancel and unrelated controls unmarked. Closing, cancelling, changing the selection or requesting another list invalidates unused confirmation.
- `fileMenu`를 지원하는 프로젝트 파일 탭에서는 `work-system/files/menu`로 현재 화면의 명령을 등록한다. 호스트가 머리줄과 `⋮` 메뉴를 그린다. 공간이 부족하면 도구를 메뉴로 옮기고 접근권·등록 버전·활성 상태를 확인한 뒤 `work-system/files/action`으로 명령 ID와 버전을 돌려준다. 저장·사본·인쇄는 호스트가 위치를 정한다. 미리보기에는 편집 도구를 등록하지 않는다.
- `work-system/files/export`는 `{ file: File, formatPolicy? }`를 받아 사용자에게 다운로드 또는 프로젝트 새 파일 저장을 제시한다. 후자는 쓰기 가능한 로컬 원본에서 문서·미디어 형식에 최대 100 MiB까지 지원한다. `local.files.export`는 등록 계정, 화면 ID에 묶인 원본 URI, 경로와 Git 상태를 다시 확인하고 기존 파일을 교체하지 않는다. 공통 목록 밖의 전용 확장자는 검토자가 서명한 형식 목록과 실제 설치한 활성 릴리스의 이름·버전이 일치해야 한다. 읽기용 확장자 등록만으로 쓰기 권한이 생기지 않는다. 다운로드 전에도 읽기 권한을 다시 확인한다.
- `printPdf`가 있으면 `work-system/files/print`로 PDF, PNG, JPEG를 담은 `{ file: File }`을 보낸다. 현재 프로젝트 문서 접근권과 입력을 확인하며 직접 입력이 없으면 호스트에서 다시 확인한다. macOS에서는 PDFKit으로 시스템 인쇄 창을 열고, 브라우저에서는 출력할 페이지만 그려 인쇄한다.
- 탭을 새로 열거나 나란히 보는 동작은 파일 머리줄의 기존 `Open in`에서 처리한다. 플러그인은 작업 위치나 열기 권한을 따로 받지 않는다.
- `backgroundJobs`가 있는 편집기는 `work-system/jobs/start`에 `{ task, label?, name, payload }`를 보낸다. 플러그인이 작업 종류·이름·결과 형식을 결정한다. 호스트는 사용자가 승인한 작업을 해당 릴리스의 격리 프레임에서 순서대로 처리하고 결과 Blob을 받는다. 작업 프레임에는 시작 시점의 입력만 전달한다. 원본 탭을 닫아도 작업을 유지하고, 회원 또는 워크스페이스 전환 시 폐기한다. 결과는 저장 전에 권한을 다시 확인한다.

정적 Preview에 1 MiB 이상의 Base64 데이터 블록을 넣을 때 `<script type="application/octet-stream" data-work-system-defer="viewer">`로 이름을 붙일 수 있다. 서버는 이 블록을 초기 HTML에서 분리한다. 화면은 필요할 때 `work-system/resources/inlineData`로 이름과 오프셋을 보낸다. 호스트는 같은 미리보기의 검증된 화면에 포함된 블록만 `plugin.readResource`로 조회하고 한 번에 최대 1 MiB씩 전달한다. 패키지 경로나 다른 화면의 자료를 임의로 열 수 없다.

파일을 연결한 File과 Preview 화면은 격리된 프레임 안에서 WebAssembly를 실행할 수 있다. 스레드 첨부는 등록된 미리보기 화면으로 열며 쓰기 권한을 부여하지 않는다. 프로젝트 원본은 일반 파일의 조건부 저장·충돌 처리 경로를 쓴다.

흐름 4는 공통 런타임·화면 브리지 → Media → Markdown → PDF → 플러그인 화면으로 흐름 3 인수 → CRM 순으로 진행한다. v0.1은 모든 워크스페이스에 Media, Markdown, PDF를 자동 제공한다. 세 플러그인은 일반 플러그인의 패키지 구조와 브리지를 사용한다. Media는 이미지·동영상·오디오를 맡고 PDF는 별도 플러그인으로 제공한다. 세 기본 패키지가 06·07 완료 조건을 모두 통과한 릴리스에서 기존 파일 탭의 내장 편집기와 보기를 함께 교체한다. 앱의 읽기 전용 텍스트·코드 보기는 유지한다. 스레드의 입력창과 본문은 앱 안의 Markdown 편집·표시 경로를 사용한다.

내장 기능 `plugins`가 워크스페이스의 설치 목록과 화면을 연결한다. 서버 실행은 격리된 플러그인 프로세스, 화면은 격리된 iframe과 호스트 브리지를 사용한다(P-047, P-049). 호출할 때마다 현재 구성원, 워크스페이스, 진입 위치와 읽기·쓰기 권한을 확인한다.

| 단계 | 구현 소유 경로 | 통과 조건 |
|---|---|---|
| 1. 런타임·화면 브리지 | 서버 `apps/server/src/modules/plugins`, `packages/protocol/src/plugins.ts`, `packages/db/src/schema/plugins.ts`. 셸 `apps/web/src/features/plugins`. 로컬 `apps/local/src/plugins` | 일반 패키지의 화면을 연다. A가 프로젝트 폴더에서 연 Dev 릴리스는 A에게만 보이고 화면 변경은 2초 안에 반영된다. |
| 2. Media | 로컬·파일 담당의 `plugins/media`, 셸과 서버의 공통 브리지 | 07 완료 조건 2. 기본 제공 패키지로 이미지·동영상·오디오를 열고, 만료되는 미디어 주소(PB-15)와 Preview, 탭·Drawer 이동을 확인한다. |
| 3. Markdown | 편집기 담당의 `plugins/markdown`, 로컬·파일 담당의 파일 진입점 | 07 완료 조건 1. PB-10~PB-16으로 글을 읽고 저장·충돌·선택·참조·임베드·단축키를 처리한다. 설치 전 댓글 앵커와 설치 후 강조가 일치해야 한다(CC-07). |
| 4. PDF | 계정·리뷰 담당의 `plugins/pdf`, 파일 담당의 파일·첨부 읽기, 셸·서버의 공통 브리지 | File에서 지정한 쪽을 복원하고 읽기 전용 Preview와 Global 목록에서 PDF를 연다. |
| 5. 흐름 3 | 파일·편집기·셸·서버 담당 | 기본 제공 세 플러그인의 화면에서 문서 편집·저장, 파일 보기 및 댓글·로컬 변경 표시를 인수한다. |
| 6. CRM 설치·리뷰 | 편집기 담당의 `apps/local/skills/work-system-plugin/examples/crm`, 로컬 담당의 Project Files, 프로젝트 담당의 PR 변경 목록·커밋 조회, 서버의 릴리스 저장 | 확장자와 템플릿이 모두 맞는 `.company` 폴더를 트리·PR에서 한 항목으로 다룬다. B의 승인과 병합 후 A가 해당 커밋을 서버 실행으로 설치하면 B와 C의 Custom Apps가 갱신된다. |
| 6. CRM 임베드·댓글 | 편집기의 Markdown 임베드, 로컬·파일 담당의 파일 댓글과 인용, 셸의 Thread 진입점 | B의 미병합 작업본은 B의 데스크톱에, 기본 브랜치의 값은 C의 브라우저에 보인다. 고객 요약 위젯과 필드 댓글, 답글, 인용 재이동까지 실제 세 계정으로 시험한다. |

CRM의 세 계정 시연은 07 완료 조건 3이다. 서버는 시작할 때와 워크스페이스를 생성할 때 릴리스에 담긴 세 패키지를 자동 등록·갱신한다. 기본 제공 패키지는 Custom Apps의 Built-in에 표시한다. 릴리스에는 세 패키지의 설치용 파일과 그 파일로 계산한 Git 트리 해시를 담는다. 확장자 기본 선택과 Open with는 다른 플러그인도 사용할 수 있다. 프로젝트 폴더에서 추가한 플러그인은 병합 커밋을 고정하고 관리자가 Update한 뒤 새 버전을 활성화한다(P-050).

P-077~081에 따라 파일 탭은 열 때 고른 보기를 유지한다. 기본 변경은 다음에 여는 탭부터 적용한다. 플러그인을 사용 중지하거나 제거할 때 호스트가 먼저 저장을 요청한다. 저장에 실패한 화면은 구성원이 저장하거나 버릴 때까지 연결된 파일의 저장을 받아들인다. 프로젝트 읽기 권한을 잃으면 화면과 미디어를 즉시 가린다. 일반 파일을 읽거나 저장한 결과에는 출처에 묶인 etag와 revision을 담는다. 브랜치를 바꾼 뒤의 편집 초안은 원래 브랜치에 둔다.

미디어 주소 발급과 각 GET·HEAD·Range 요청에서 로그인 세션, 현재 권한, 출처와 화면의 읽기 범위를 검사한다. 로컬 파일은 sidecar가 현재 세션으로 대상 URI와 동작을 검증한 뒤 기기의 연결 폴더에서 처리한다. Preview는 읽기 전용이고 파일 댓글창을 연결하지 않는다. 선택 메뉴, 참조 조회, 임베드와 문서 쿼리는 호출한 화면의 읽기 범위를 따르고, 쿼리 캐시도 그 범위로 나눈다. [리소스 호출 계약](https://github.com/jin-su-choi/work-system-app/issues/228#issuecomment-7218667990)

이미지 붙여넣기와 드롭은 공통 호스트 요청에서 06의 이미지 판정을 거친 뒤 문서 폴더의 `assets`에 새 파일을 만들고 상대 경로를 돌려준다. Markdown 인수에는 한글 조합 중 Enter, 실행 취소, 블록 복사·붙여넣기를 포함한다. Markdown과 Media의 Global 탐색 화면은 각각 File과 Preview 뒤에 만든다.

FM-07의 로컬 Markdown 일반 링크는 `local.plugin.resolveDocumentLink`가 부모의 뷰·원문·판을 확인하고 해석한다. 열 수 있는 대상에는 실제 파일 경로와 같은 출처의 URI를, 대상이 없거나 읽을 수 없으면 `{found:false}`를 반환한다. 파일명과 YAML 별칭은 작업본 또는 부모가 지정한 커밋 한 곳에서 조회한다. 임베드는 기존 `local.plugin.resolveDocumentReference`로 연다. 프로젝트 이미지의 `<picture>` 후보는 부모 판의 Markdown 원문에 선언된 순번과 경로 쌍을 확인하고 일반 파일에만 같은 참조를 발급한다. 자식 읽기와 미디어 요청에서도 부모 선언을 다시 확인한다.

## Structured Data에 앞선 DB 이전

08의 기본 RDB에서 `public`은 구성원의 테이블, `work_system`은 명세 DB-05의 공개 규약을 따른다. 제품 테이블은 내부 스키마 `work_system_internal`에 둔다. 기본 RDB의 사용자 SQL은 서버에서 `openDatabase().userSql`로 실행한다. 별도 로그인 풀은 읽기 전용 트랜잭션을 제공한다. 쓰기 미리보기(DV-08·20)는 identity 시퀀스까지 원본과 분리한 실행기가 필요하므로 이 풀에서 거절한다. DB-05의 첫 제품 뷰 `work_system.members`는 활성 세션과 구성원의 현재 워크스페이스를 확인해 일곱 열을 제공한다. 서버의 `readMemberDirectory`는 인증된 요청의 세션과 actor를 사용한다. DB 연결의 기동 시각·트랜잭션 ID·조회 용도·구성원·워크스페이스·세션을 HMAC으로 결속하며 서명 키는 제품 DB에 보관한다. 이 서명은 구성원 명부에만 사용한다.

기본 RDB의 ID는 워크스페이스 UUID다. `rdb.list`와 `rdb.get`은 현재 활성 구성원을 기준으로 공개 범위와 역할을 판정한다. 별도 설정이 없는 워크스페이스는 공개·리뷰 필수로 시작하고 현재 워크스페이스 Owner가 기본 RDB의 Owner다. `can_write`는 연결의 쓰기 능력이고, 개인의 편집 가능 여부에는 `my_role`도 필요하다. `rdb.get`의 `sql_setup_required`는 전용 풀에서 현재 역할과 권한을 확인한 결과다.

`rdb.listMembers`는 같은 읽기 권한으로 활성 참여자의 ID·이름·사진·RDB 역할을 이름순으로 반환한다. 공개 RDB에서는 본인이 `rdb.join`과 `rdb.leave`를 호출할 수 있고 Owner는 나갈 수 없다. RDB Owner·Admin은 `rdb.update({rdbId, require_review})`로 원본 반영 정책을 저장한다. 값이 바뀌면 현재 독자에게 `rdb.updated`로 `rdbId`와 `require_review`를 보내고, `data.apply`는 같은 워크스페이스 잠금 안에서 정책을 재확인한다. 실제 참여 상태가 바뀌면 현재 독자에게 `rdb.memberChanged`가 전달된다. 비공개 RDB에서 나간 구성원은 개인 `rdb.accessRevoked`로 해당 화면을 갱신한다.

기본 RDB의 `schema.list`와 `table.list`는 같은 RDB 읽기 권한을 검사한 뒤 원본 카탈로그를 읽는다. 구조의 마지막 관찰 결과와 SQL 준비 상태는 워크스페이스별 내부 캐시에 보관한다. `rdb.refreshStructure`와 서버의 5분 주기 검사는 같은 워크스페이스 잠금 안에서 비교한다. 목록과 `rdb.schemaChanged`·`rdb.updated` 이벤트는 한 트랜잭션에서 커밋되며 현재 독자만 이벤트를 받는다. 처음 읽을 때는 비교 기준만 저장한다. 일반 표의 행 수는 통계 추정값이고 통계가 없으면 null이다. `work_system`의 설치된 제품 뷰는 현재 독자가 볼 수 있는 행을 요청마다 센다. `issues`와 `pull_requests`의 수에는 열람 가능한 Issue와 그 직계 PR이 반영되며 SQL 역할 준비 전에도 같은 범위를 적용한다. 후속 구조 쓰기 명령은 DDL 성공 뒤 같은 트랜잭션에서 `observeStructure(ctx, rdbId, sqlAvailable, true)`를 호출한다. 브랜치·기기 변경 투영은 별도 단위다.

`table.describe`는 원본의 현재 열·키·인덱스·제약을 반환한다. 같은 스냅샷에서 RDB 열람권과 목록의 스키마·관계 공개 범위를 검사한다. 제품 뷰 또는 숨긴 관계에 의존하는 뷰의 정의는 null이고, ID 앵커를 가리키는 외래 키에는 논리적 대상 `work_system.<표>(id)`가 나온다.
`table.rows`는 원본의 현재 독자·필터 기준으로 행과 개수를 같은 스냅샷에서 읽는다. 최대 100행과 다음 커서를 반환한다. 100만 행까지는 정확한 개수이며, 초과를 확인하면 같은 범위의 추정값이나 100만 하한을 반환한다. 행의 키는 선택 당시의 타입·값만 담고, 원본 행 관찰은 편집 권한을 검사하는 별도 경로에 둔다. 일반 뷰는 제한된 읽기 연결과 DDL 검증을 거치며 제품 뷰는 현재 로그인에 서명된 범위로 읽는다. 각 행의 선택적 `references`는 논리적 FK 열별 표시다. 열람을 확인한 대상만 이름과 이동 대상을 받으며, 제한·삭제 표시는 상태만 받는다. SQL과 복사용 `values`는 저장값을 유지한다. 설치 화면의 `schema.list`, `table.list`, `table.rows`, `dataChannel.get`은 호출한 화면과 부모 설치를 검증한다. 제품 뷰 행 수, 필터, FK 표시와 Table 댓글 수에는 같은 화면의 서명 SQL 범위를 적용하고 페이지 커서는 화면별로 구분한다.

Issue UUID를 `branch`로 지정한 `table.rows`는 현재 열 수 있는 데이터 PR과 이 등록에서 보낸 `local_changes`를 차례로 재생한다(08 DV-04·05). 서버가 이미 수락한 기기 변경은 업로드 영수증으로 대조한다. 행 변경을 재생할 때는 원본과 격리한 표에서 계산한 뒤 읽기 역할로 필터·정렬·페이지를 적용한다. 충돌한 변경 ID는 `conflicts`, 각 행의 상태는 `branch_status`, 수정한 셀의 원본 값은 `original_values`다. 삭제 행은 Table의 페이지에 포함되고 새로 추가한 행에는 원본 댓글 앵커가 없다.

03의 `projects.issue.get`은 스레드 ID 또는 표시 Issue ID를 받는다. 표시 ID는 현재 워크스페이스에서 스레드 ID로 확인한 뒤 같은 열람 권한을 적용한다. 웹 Issue 목록은 상태 묶음마다 50개씩 읽고, 기존 정렬 순서와 Issue ID를 담은 커서로 이어 읽는다. PR을 만들 때 파일 커밋과 데이터 변경이 모두 비어 있으면 `no_commits`로 거절한다.

04 10-1의 `pullRequest.createFromThread`와 `review.createFromThread`는 작성자의 Private 원글 ID를 유지한다. 서버는 바로 위 Issue 또는 PR을 먼저 잠그고 원글을 다시 확인한다. 로컬 Agent의 위임 자격은 현재 실행의 원글에만 쓸 수 있다. PR 전환은 선택한 파일 경로와 데이터 대상 ID를 저장하며 실제 파일·행은 공개할 때 작성 기기에서 준비한다. 파일·혼합 PR의 리뷰 전환은 Git head, 해당 데이터 버전과 인라인 코멘트를 저장한다. `thread_only` 공개는 파일·데이터 인라인 코멘트를 같은 ID로 제출하고 프롬프트와 답변은 Private으로 남긴다. 데이터 전용 PR 아래의 리뷰 전환은 기존 Private 글을 보존하고 409를 반환한다.


08 DR-15·22·23의 기본 RDB 원본 반영은 `mergeReviewedData`가 명령의 기존 트랜잭션에서 실행한다. 혼합 PR도 같은 스레드의 데이터 판·승인·현재 회원 권한을 확인하고, 제한 writer의 원본 반영이 끝난 뒤 History를 쓰기 전에 GitHub 병합 또는 이전 병합 확인을 수행한다. 실패하면 원본과 History가 함께 롤백된다. 같은 판의 반영 영수증을 다시 읽을 때는 GitHub 단계를 반복하지 않는다. 연결된 GitHub PR의 상태·Issue 완료는 혼합 PR 호출부가 처리한다.

혼합 PR의 `projects.pull.createMixed`는 Issue·PR ID·요청 ID·Git head와 선택한 변경을 결속한다. 파일 리뷰와 데이터 리뷰는 같은 PR의 head와 데이터 버전을 확인한다. ST-07의 Issue 완료와 PR 화면의 병합은 같은 원본 writer를 사용한다. GitHub만 병합된 경우에는 웹훅이나 동기화가 `files_merged`를 기록하고, 같은 버전의 `pullRequest.applyData`가 커밋된 뒤 Issue가 완료된다. 1425가 적용된 DB에서 이전 서버 기동은 거절된다. 되돌리기는 previous.json 쌍으로만 한다.

홈 Reviews의 `projects.pull.list({section, includeHomeReviews:true})`는 활성 참여 프로젝트의 GitHub PR과 데이터 전용 PR을 같은 목록에 공급한다. `files_merged`는 열린 PR이며 Work System에 남긴 공개 데이터 리뷰도 Reviewed 판정에 쓴다. 데이터 전용 PR의 리뷰 요청은 프로젝트 구성원 ID로 저장한다. 처음 작성한 공개 리뷰가 대기 요청을 같은 트랜잭션에서 처리하고, 요청 UUID가 이전 해제나 리뷰 재전송에서 새 요청을 지킨다. 목록과 리뷰어 응답에는 RDB 대상이나 데이터 값이 없다.

데이터 전용 PR의 Issue 상태 연동은 공개된 직계 PR을 Issue 잠금 아래에서 찾는다. `projects.issue.completion`은 해당 PR의 ID와 데이터 버전을 반환한다. 완료 확인에는 같은 버전과 요청 ID를 보내며, 서버는 데이터 반영과 Issue 상태를 확정한 뒤 재전송에 같은 영수증을 돌려준다. 상태 변경의 작성자와 활동 ID는 파일을 나중에 붙여도 유지된다.

기존 데이터 PR에 파일을 붙일 때는 `projects.pull.attachFiles`에 기존 PR·Issue ID, 요청 ID, push한 head와 화면의 데이터 버전을 보낸다. 데이터도 선택했다면 같은 요청에 `dataChanges`를 담는다. 서버는 승인 대상의 연결과 선택 변경·영수증을 한 트랜잭션으로 저장한다. 파일만 붙이면 데이터 버전이 유지되고 기존 데이터 승인은 새 head에 대해 이전 승인이 된다. 응답을 잃으면 같은 요청을 재전송한다(DR-04·05, DV-19).



08 완료 조건 2.3의 새 Issue 표는 `table.rows`와 `row.insert`에 같은 브랜치의 생성 변경을 `createdTable:{id,version,targetId}`로 지정한다. 서버는 원본의 이름 점유 여부를 확인하고 격리 PostgreSQL에서 해당 정의와 앞선 추가 행을 재생한다. 기기는 표 제안과 추가 행을 같은 `targetId`로 저장한다. Agent의 `row_insert`는 생성 판을 생략하면 같은 기기·Issue의 표 제안에서 이 참조를 얻는다. 명시한 참조가 오래됐으면 오류를 반환한다. 서버는 이 참조와 행 전체를 기존 Issue 실행 증명에 결속한다. 데이터 PR의 승인판에도 같은 생성 변경과 그에 의존하는 추가 행이 들어간다. 병합 시 같은 트랜잭션의 CREATE가 돌려준 실제 OID에 해당 행만 결속하고, 승인된 ID·값과 원본 OID를 History에 기록한다. 표 생성·행 추가·History·병합 영수증은 함께 확정된다. 오래된 생성 참조나 새로 생긴 동명 원본은 충돌로 남긴다.

새 Issue 표의 DB-06·13 제품 외래 키는 계산된 ID를 현재 구성원의 서명된 `work_system` 뷰에서 대상별로 일괄 확인한다. 새 행 미리보기, PR에 보내는 값, 승인된 판의 원본 적용이 같은 검사를 쓴다. 회수된 ID와 없는 ID는 같은 23503으로 거절한다. 격리 PostgreSQL은 항상 롤백되며 제품 외래 키의 검사만 지연한다. 원본 FK는 승인 적용에서 PostgreSQL이 다시 검사한다. 이미 기록된 값은 조회자에게 보이는 이름만 칩에 붙인다.

08 완료 3.1의 원본 행 미리보기는 승인된 표의 제품 FK, 기본값과 기존 행을 격리 PostgreSQL에 재현한다. 참조 값을 새로 쓸 때는 현재 회원의 제품 뷰에서 확인한다. 1440 이관은 timestamp 열이 있는 표의 수명 추적 함수를 추가한다. 기존 추적 함수와 영수증은 유지하며 새 영수증은 함수 정의와 설치 세대에도 결속된다. 승인 CREATE는 Owner가 추적을 활성화한 설치에서 새 OID와 승인된 FK를 대조해 같은 트랜잭션 안에서 추적을 준비한다. 추적을 켜기 전에도 CREATE는 가능하며 Owner가 기존 준비 경로로 그 표의 추적을 활성화할 수 있다. 원본 UPDATE는 같은 행 수명과 수정 전 값을 확인한 뒤, 제출한 제품 FK의 새 값만 현재 반영자의 서명된 제품 뷰에서 대조한다. 최종 쓰기에는 원본 PostgreSQL의 FK 제약도 적용된다. 기기에서 기존 행 편집에 새 nullable 열의 값을 합치면 같은 변경 ID의 새 버전을 열 추가 뒤에 둔다. 이전 승인판은 기록된 ID·버전·순번을 유지하고, 충돌 검사와 반영에서 필요한 열 추가를 먼저 실행한다. 값 채우기와 제약이 없는 열을 추가할 때만 같은 승인판의 후속 행에 대해 잠긴 원본의 튜플·키·추적기 일치를 대조해 행 수명을 보존한다.


새 Issue 표의 기기 행 수정·삭제는 `row.beginEdit`, `row.update`, `row.delete`에 원본 OID 대신 같은 `createdTable`과 Table 페이지의 키를 사용한다. 서버는 같은 회원이 그 기기 브랜치에 기록한 INSERT의 ID·판·키를 대조하고 격리 PG에서 계산한다. 기기는 수정 결과를 해당 INSERT의 다음 버전에 접는다. 삭제는 해당 INSERT를 제거한다. 같은 키에 새로 기록한 행은 이전 INSERT의 선택으로 수정하거나 삭제할 수 없다.

기기가 처음 보낸 원본 반영 요청이 HTTP 409 `review_required`로 거절되면 그 요청을 종료하고 선택했던 변경을 Issue로 옮길 수 있다. 같은 ID로 다시 보내면 저장한 거절을 돌려준다. 한 번이라도 재전송한 뒤 받은 거절은 다른 전송의 커밋 여부를 증명하지 못하므로 대기를 유지한다.

원본 반영의 응답을 잃은 기기는 저장했던 요청 본문을 `data.getApplyReceipt`로 보낸다. 현재 RDB 구성원에게 요청 ID·회원·RDB·본문 해시가 모두 일치한 커밋 결과만 반환한다. 조회는 리뷰 설정과 무관하게 새 반영을 만들지 않는다. `receipt: null`이면 기기는 대기를 유지하고, `applied`면 수락된 ID·버전만 정리하며, `conflicts`면 변경을 보존한다.

기본 RDB 채널은 `{rdb}`, Schema 채널은 `{rdb,schema}`로 같은 `dataChannel.get/ensure`와 `thread.create.data_channel`을 사용한다. 조회와 구조 등록은 채널을 만들지 않는다. 하위 공개 글의 첫 이벤트가 상위 채널에 기록될 때 필요한 상위 채널도 같은 트랜잭션에서 생긴다. `parents`는 가까운 순서이며 기록 전 ID는 null이다. `thread.listInChannel.subChannels`의 events·threads·hidden은 프로젝트 채널과 같은 페이지 규칙을 쓴다. 데이터 채널의 표시 설정은 채널 참여 및 미열람과 독립이다.

공유 Dialog는 `thread.shareTargets({threadId}).rdbs`에서 작성자가 참여한 RDB의 `id`, `display_name`, `has_viewers_without_access`를 받는다. 이 표시값은 해당 RDB 독자 중 원본을 볼 수 없는 사람이 있는지를 뜻한다. Schema·Table 검색은 선택한 RDB의 `schema.list`와 `table.list`를 쓴다. `thread.share`에 `data_channel: {rdb,schema?,table?}`과 `shareId`를 보내면 첫 공유와 채널 생성이 함께 커밋된다. 같은 요청의 재전송은 기존 공유 글을 반환한다. 공유 글을 읽을 때는 현재 독자의 원본 열람권을 다시 확인한다.

데이터 채널 글의 `thread.shareTargets` 응답은 요청자가 쓸 수 있는 프로젝트 채널에만 `channels[].has_viewers_without_access`를 제공한다. 해당 프로젝트의 활성 독자 중 현재 원글을 볼 수 없는 사람이 있으면 true다. 공개 프로젝트의 비참여 독자도 포함하며, 모든 목적지를 한 질의로 판정한다.

`projects.issue.regenerateTitle`은 읽고 수정할 수 있는 Issue에서 현재 문맥을 제목 생성 작업으로 담는다. 새 요청이 이전 시도를 대체하고, 새 작업은 제목과 생성 상태만 바꾼다. 수동 제목 편집은 같은 스레드·Issue·작업 행 순서로 잠그고 제목을 생성 대상에서 빼므로 늦게 도착한 응답은 수동 제목을 덮어쓰지 않는다.

데이터 채널 글을 프로젝트 Issue로 공유할 때는 같은 `thread.share`에 `channelId`, `shareId`, `issue: {}` 또는 기존 Issue 속성을 준다. 응답의 `issue.identifier`가 발급된 번호다. 공유 수, 공유 글, Issue와 번호가 함께 커밋되며 재전송은 번호를 추가로 발급하지 않는다. 제목 대체값은 덧붙인 글에서 만든다. 목적지 독자 모두가 원본을 볼 수 있을 때만 원본 문맥을 모델에 주며, 작업 실행과 결과 저장 때도 권한을 다시 본다. 덧붙인 글과 공개 가능한 원문이 모두 없으면 `Untitled issue`와 기본값을 쓰고 생성 작업을 넣지 않는다.

Table 채널은 저장한 RDB·Schema·Table 이름으로 찾고, DB-09 구조를 새로 읽을 때 마지막으로 관찰한 OID로 이름 변경을 따라간다. 채널 ID와 글은 유지한다. 여러 이름이 한 번에 바뀌면 빈 목적지부터 채널을 이동하고, 그 이동으로 비워진 이름을 이어 처리한다. 목적지 채널이 제자리에 남거나 이름이 순환 교환되면 각 채널은 기존 이름과 글을 유지한다. 표를 삭제해도 기존 링크에서 글을 읽을 수 있으며, 열람이 허용된 `channel.get`의 `tableTarget`에 현재 주소와 `rdbDisplayName`, `exists`가 들어간다. 같은 이름으로 표가 다시 생기면 기존 채널을 사용한다.

Table 댓글은 `dataChannel.get`에서 기록 없이 열고, 구성원이 첫 `thread.create`에 `data_channel: {rdb,schema,table}`을 보내면 채널과 원글이 함께 커밋된다. `dataChannel.ensure`는 같은 주소의 채널만 만든다. 행 고정은 `row_anchor: {columns:[{name,type}],values:[...]}`로 원본 기본 키 순서와 텍스트 값을 저장한다. 셸은 `table.rows`가 반환한 `row_anchor`를 그대로 게시·필터에 쓴다. 지연 검사 기본 키도 댓글을 고정할 수 있고 편집용 `rowKey`는 즉시 검사 키만 사용한다. 목록과 행의 댓글 수는 현재 독자가 읽는 최상위 글을 센다. 고정 상태는 조회 때 원본과 대조하며 제품의 원본 PK 수정은 같은 트랜잭션에서 댓글을 새 키로 옮긴다.



08 DE-06·DV-08의 `table.create`는 기본 RDB의 현재 참여자와 브랜치 쓰기 권한을 검사한 뒤, 읽기 역할의 DDL 가드 안에서 원본 이름·스키마 권한·참조 키·enum을 확인한다. 생성과 설명 설정은 별도 보조 PostgreSQL의 롤백 트랜잭션에서 이루어진다. 응답은 기기에서 기록할 `op:"structure", targetKind:"table", before:null, after:{name,description,columns}` 한 건이다. Column은 실제 NULL 허용 상태를 가지며 FK는 논리 Schema·Table·Column·삭제 동작으로 남는다. 이전에 같은 브랜치에서 계산한 새 Table은 순서대로 다시 만들어 참조와 이름 중복을 판정한다. PR/기기에 있는 다른 구조 명령은 그 정의의 재생 계약이 생겨야 함께 미리 볼 수 있다.

08 DR-03·05·06·12·13·20·21·23에서 `table.create`로 계산한 새 표는 기기가 Issue 브랜치를 확인하고 `branch`를 떼어 기록 정보를 붙인 뒤 기존 데이터 PR 생성·추가 명령에 보낸다. 서버는 `op=structure`, `targetKind=table`, `before=null`인 DE-06의 표 정의와 이름·구조 관찰 시각을 확인한다. 요약의 `structureChanged=true`와 행 수 0이 구조 제안을 표시하며 `dataDiff.get`이 독자 권한으로 정의를 돌려준다. 셸은 `includeTableCreates:true`를 보내 구조 정의와 관찰 시각을 함께 받는다. 이 입력을 생략한 기존 행 전용 Diff에는 구조 항목을 보내지 않는다. `pullRequest.getDataChanges(includeConflicts)`와 `pullRequest.checkData`는 승인 순서대로 새 표 정의를 읽기 전용 원본 카탈로그와 보조 PostgreSQL 롤백 트랜잭션으로 재검증해 이름 중복·참조 의존성·타입 변동을 사전 충돌(`conflictCount`·`mergeBlock:"conflicts"`)로 보고하고, 역할이 준비되지 않으면 `unavailable`을 유지한다. 승인된 판을 병합할 때는 잠근 현재 버전의 구조와 행 변경을 기존 순서대로 같은 트랜잭션에서 `applyOriginalTableCreate`와 행 적용기에 넘기며, 모두 성공한 경우에만 PR 병합 상태·History·구조 캐시 갱신과 이벤트를 확정한다. 충돌·권한·역할 미준비 실패 시 부분 반영 없이 전체를 되돌리고, 완료된 판의 동시·재전송 요청은 기존 영수증을 반환한다.

08 DE-07의 `comment.set`은 기존 Table의 설명을 계산한다. 원본 OID와 구조 해시, 이전·새 설명을 구조 변경에 보관하고 빈 설명은 PostgreSQL의 NULL로 정규화한다. `dataDiff.get`의 선택 입력 `includeTableEdits:true`로 해당 변경의 승인판을 읽는다. 병합은 기존 제한 writer에서 같은 OID·구조·설명을 다시 대조한 뒤 Table 설명과 History를 한 트랜잭션에 확정한다. 같은 반영 ID를 재전송하면 기존 결과를 반환한다.

기존 열의 설명을 바꿀 때는 `comment.set`에 `column`을 전달한다. 승인판에는 열 이름과 PostgreSQL 열 번호도 저장한다. 같은 표의 설명 변경을 승인 순서대로 대조하고, 같은 이름의 열을 새로 만든 경우 병합을 거절한다. `dataDiff.get`의 `includeColumnEdits:true`로 열 설명 변경을 읽을 수 있다.

`table.rename({…,table,newName})`과 `table.alter({…,table,column,newName})`는 현재 Issue 판과 기기 변경을 순서대로 읽어 이름 변경을 계산한다. DataChange의 before/after에는 표 OID, 구조 해시, 표 설명, 대상 이름과 열인 경우 열 번호를 둔다. `dataDiff.get`의 `includeRenames:true`로 해당 변경을 읽는다. 제한 writer가 병합 트랜잭션에서 원본과 새 이름 점유를 다시 확인하며, 목적지에 채널이 없으면 DB-09의 OID 대조로 원래 채널을 이동한다. 삭제된 목적지 표의 채널이 남아 있으면 새 이름의 Comments는 그 채널을 열고, 원래 채널과 고정 글은 기존 ID로 열 수 있다. 계산 입력에 `includeTargetId:true`를 주면 같은 Issue 판에서 이름 전이로 이어지는 기존 `targetId`도 제공한다.

08 DE-07의 기존 표 열 추가는 `table.alter({…,addColumn,includeTargetId?})`로 DE-06 열 정의를 받는다. 변경의 `before.column`은 null이고 `after.column`은 PostgreSQL로 확인한 타입·기본값·NULL/키·참조 정의다. 두 판은 같은 원본 표 OID·구조 해시에 묶인다. 기기는 계산된 열 정의를 그대로 저장하고 같은 표의 행 변경과 targetId를 공유해 함께 업로드한다. Issue의 선행 행 변경을 재생한 뒤 기존 행의 기본값과 제약을 검증한다. `dataDiff.get({…,includeColumnAdds:true})`로 승인할 정의를 읽고, 병합 시 제한 writer가 실제 Table에서 다시 검사한다. 열 추가와 History는 같은 트랜잭션에서 확정한다.

같은 명령의 `{column,alterColumn:{defaultValue?,nullable?}}`는 기존 열의 속성을 제안한다. 생략한 속성은 유지하고 빈 기본값은 DROP DEFAULT로 계산한다. `includeColumnAlterations:true`로 읽는 before/after는 원본 표 OID·구조 해시, 열 번호·이름·타입, 기본값·NULL 허용을 담는다. 최초 기본값은 PostgreSQL 표현식이고 새 기본값은 검증한 입력 식이다. 연속 편집은 앞선 승인 대상의 after를 다음 before로 사용한다. 병합 트랜잭션에서 현재 열과 기존 NULL, 제품 SET NULL 참조, 승인 버전을 재확인한다. 이미 저장된 값은 기본값 변경으로 다시 쓰지 않는다.

08 MT-07·완료 10.4의 Issue Metric View는 RDB와 이름으로 PR 대상을 묶는다. `metricView.save`에 `includeTargetId:true`를 보내면 기존 게시판이나 기기의 같은 정의에서 확인한 대상 ID를 돌려준다. `dataDiff.get({pullRequestId,rdb,metric_view})`는 저장한 판의 YAML 전후 값을 순서대로 제공한다. 병합은 현재 승인판과 원본 YAML을 대조하고, 제한 읽기 역할로 정의를 다시 검증한 뒤 정의와 History를 같은 트랜잭션에 기록한다.

08 EN-02~04·EN-10에서 `entity.save`는 기본 RDB 구성원이 지정한 PK·UNIQUE와 대표 열을 카탈로그에서 확인한 뒤 Entity UUID와 YAML을 계산한다. 기기의 변경 대상 ID는 별도로 유지한다. 데이터 PR의 `dataDiff.get({rdb,schema,entity,pullRequestId})`에서 schema는 변경 후 키 표의 스키마이며 before와 after의 yaml이 Diff 원문이다. 병합이나 DE-14 직접 반영은 같은 트랜잭션에서 원본 정의·History·재전송 영수증을 기록한다. `entity.list`는 현재 독자의 RDB 열람권과 키 표 OID·열 번호를 확인하고 실제 FK의 열을 Entity 키 순서로 돌려준다. 같은 이름의 교체 표는 Broken으로 표시한다. `entity.delete`는 현재 Entity UUID와 정의 전체를 삭제 전 값으로 결속한다. 현재 원본과 대조한 뒤 정의를 지우고 연결 표와 행은 유지한다. 삭제 YAML은 승인 Diff에서 `includeEntityDeletes:true`로 조회하고 History에는 적용한 삭제 변경을 남긴다.

`entity.link`와 `entity.unlink`는 같은 Entity UUID에 속한 정의의 전후를 계산한다. YAML의 `manual_links`는 표와 키 순서의 열 이름을 담고, 스냅숏에는 연결 표 OID·열 번호·PostgreSQL 타입 OID와 타입 수식자(typmod)를 함께 둔다. PR 병합과 직접 반영은 현재 카탈로그와 대조한다. `entity.list/get`은 `includeManualLinks: true`일 때 현재 유효한 수동 연결까지 읽고 같은 열 묶음에 자동 FK가 있으면 FK 한 건을 돌려준다. 수동 연결 해제는 표의 물리 외래 키에 영향을 주지 않는다. 수동 연결이 있는 정의를 `entity.save`로 고칠 때도 이 선택 입력을 보낸다.

08 EN-05·DC-09의 `entity.get({rdb,entity,entityId?,key,branch,local_changes})`는 정의의 키 순서로 전달한 PostgreSQL 텍스트 값으로 키 행을 찾는다. Entity 링크를 열 때는 목록의 UUID도 보내 같은 이름의 다른 정의로 연결되지 않게 한다. 키 행과 연결 행은 Table의 현재 독자·브랜치 조회를 사용한다. 하나의 표에서 여러 FK가 같은 행을 가리켜도 한 번 세고 표마다 최대 20행을 돌려준다. 행 스레드는 원본 행의 앵커로 현재 독자가 볼 수 있는 루트의 ID와 첫 줄을 읽는다. 설치 프레임에는 검증한 화면 범위를 적용한다.

DE-07의 첫 타입 편집은 `alterColumn:{type}`으로 정수 범위나 문자열 길이를 넓히는 변경을 제안한다. 선택한 열 번호·원본 타입, 값 보존 여부, 키·뷰 등 현재 의존성을 계산과 실제 반영 양쪽에서 확인한다. `dataDiff.get({…,includeColumnTypeChanges:true})`로 원본/승인 타입을 조회한다. 기기는 무손실 확대를 보관값 없이 기록한다. 문자열 축소에는 아래의 DV-20 보관값이 필요하다.

DE-07의 `schema.create({rdb,branch,local_changes,schema})`는 원본에 없는 이름을 확인하고 `op:structure`, `targetKind:schema`, `before:null`, `after:{name}`인 변경을 계산한다. 자식 Table의 계산에는 앞서 기록한 Schema의 `{id,version,targetId}`가 `after.createdSchema`에 들어간다. DR-01에서 자식 Table을 고르면 부모 Schema도 선택하고, 부모를 빼면 자식도 제외한다. PR은 부모와 자식의 대상 ID를 구별하고 저장한 부모 판과 순서를 검증한다. 승인된 판을 원본에 반영할 때 제한 writer가 한 트랜잭션 안에서 Schema 다음에 Table을 만든다. Schema의 Diff는 `dataDiff.get`에 `schema`와 `includeSchemaCreates:true`를 주고 `table`을 생략해 읽는다.

DE-07의 `index.create`와 `index.drop`은 기존 일반 표의 독립 비고유 B-tree 인덱스를 데이터 브랜치에 제안한다. 이름과 열 순서, 원본 표 OID·정의 해시, 삭제 시 인덱스 OID를 기록한다. 기기는 이 계산을 같은 물리 표의 targetId로 묶어 SQLite에 보존한다. 재시작 후 표를 선택하면 그 표의 행과 인덱스 변경을 함께 업로드한다. `dataDiff.get({…,includeTableIndexes:true})`로 승인할 변경을 읽는다. 병합은 표를 잠그고 이름 점유와 같은 물리 인덱스인지를 다시 확인한다. 제약에 속한 인덱스 및 표현식·부분 인덱스는 이 명령의 대상에서 제외한다.

DE-07·DV-20의 `table.drop`은 원본 표를 읽어 PR에 제안할 정의와 전체 행을 계산한다. 한도 안에서는 SQL NULL과 키 없는 중복 행도 보관한다. 한도를 넘으면 행 수만 남긴다. 병합할 때 원본 표를 잠그고 OID, 정의, 행 값과 identity 시퀀스를 승인판과 다시 대조한다. DH-03의 `includeTableDrops:true`로 요청한 역변경은 같은 RDB의 반영 이력에 묶인다. 원래 이름이 비어 있을 때 별도 승인으로 표와 값을 복원하고 DC-05 채널 및 행 스레드 ID를 유지한다. 현재 원본 쓰기는 재구성할 수 있는 일반 표의 기본 열·키·기본값 및 identity를 지원한다. 사용자 트리거, 외래 키나 복원할 수 없는 인덱스 등 정의를 온전히 재구성할 수 없는 표는 삭제 계산에서 거절한다.

`table.drop`에 `includeTableIndexes:true`를 주면 지원하는 독립 인덱스의 이름과 열 순서를 같은 표의 삭제 정의에 포함한다. Diff와 Revert에서 `includeTableDrops:true`와 이 옵션을 함께 쓰며, 복원은 표와 인덱스의 이름이 모두 비었을 때만 같은 트랜잭션에서 진행한다. 이전에 저장한 인덱스 없는 표는 기존 옵션으로 복원한다.

Owner가 기존 표에 설치한 제품 행 추적은 삭제 병합 때 검증한 경우에만 해당 History에 남긴다. 별도 복원에서는 적용된 PR·버전·RDB·원본 표·변경 ID로 그 증명을 다시 읽고, 같은 트랜잭션에서 생성한 새 OID에 제품의 고정 트리거 두 개를 설치한다. 이전 행 수명은 새 표로 복사하지 않는다. 신규 표의 추적을 처음 준비하는 권한은 Owner에게 있다.

DE-07·DV-20의 `table.alter({…,dropColumn})`는 기존 열의 정의와 값을 읽어 삭제를 제안한다. `dataDiff.get`의 `includeColumnDrops:true`로 승인 대상의 정의와 `keptValues`를 읽는다. 기존 행 변경과 합해 1만 행 이내면 기본 키와 그 열의 값을 기록한다. 한도를 넘으면 `not_kept`에 행 수를 기록한다. 병합은 원본을 잠그고 OID·정의·값을 다시 확인한다. DH-03의 `dataHistory.revert({…,includeColumnDrops:true})`는 원래 History와 변경 ID에 결속한 구조 역변경을 반환한다. 별도 승인판을 적용할 때 키와 행 버전을 다시 확인하고 교체된 행은 복원 대상에서 뺀다. 보관하지 않은 값이 있는 History는 항목 전체의 Revert가 차단된다. 기기는 삭제가 대체하는 이전 셀 편집과 삭제 기록을 하나의 SQLite 트랜잭션에서 교환한다. 전송 중인 셀 편집은 보존한다. 복원 기록은 원래 삭제의 이력 ID·변경 ID·건너뛸 행 번호를 유지해 별도 PR로 올린다.

문자열 길이를 줄이는 첫 경로는 `table.alter({…,column,alterColumn:{type},retainValues:true})`다. 독립된 text·varchar 열을 더 짧은 varchar(n)로 줄일 때 PostgreSQL의 명시적 캐스트를 사용한다. `includeRetainedTypeChanges:true`는 이 승인 Diff와 History 역변경을 요청한다. 표를 다시 쓰면 키가 같아도 행 버전이 바뀌므로 원본 writer가 반영 직후 확인한 행 버전을 같은 History에 남긴다. 복원은 승인 때의 원래 타입으로 넓히고 그때와 같은 행에만 보관값을 돌려놓는다. 기기는 축소 전 값과 복원의 History 식별자를 SQLite와 선택 업로드에 그대로 보존한다. 다른 셀 편집을 삭제하는 처리는 열 삭제에만 적용한다.


08 DB-06의 `work_system_ref`에는 구성원·프로젝트·채널·스레드·Issue의 ID만 둔다. 제품 행이 완전히 삭제되면 같은 트랜잭션에 정리 작업이 남는다. 별도 정리 역할은 새 트랜잭션에서 `SELECT work_system_internal.cleanup_next_reference_anchor()`를 한 번 호출하고 커밋한다. `done`이면 FK 반영과 작업 삭제가 함께 확정되고, `retry`면 제약 실패로 남은 작업을 30초 뒤부터 다시 처리할 수 있다. `empty`는 그 시점에 가져올 작업이 없다는 뜻이다. 사용자 SQL 역할에는 이 함수의 실행 권한이 없다. `ws_sql_writer`에는 논리 외래 키 생성용 `work_system_ref` 스키마 `USAGE`와 다섯 앵커 표의 `REFERENCES (id)`만 부여하며 앵커 표의 읽기·쓰기·스키마 `CREATE` 권한은 없다. `ws_sql_reader`와 `ws_sql_sandbox`에는 `work_system_ref` 스키마와 앵커 표에 대한 어떤 권한도 부여하지 않는다.

08 DB-06·T-22에서 삭제된 스레드는 살아 있는 자손이 하나라도 있으면 참조 앵커를 유지한다. 마지막 자손이 사라지면 1645 이관의 트리거가 삭제된 조상까지 기존 정리 큐에 넣는다. 제품 글의 삭제와 사용자 표의 `ON DELETE SET NULL`은 각각 게시 트랜잭션과 정리 트랜잭션에서 확정된다. `data.execute`가 지원하는 단일 표 UPDATE에서 제품 FK에 대입한 문자열은 실행 회원의 서명된 뷰에서 확인해 격리 사본에 공급한다. 원본의 다른 셀에 이미 있는 ID만으로는 새 참조를 쓸 수 없다.

1. **흐름 4 개발과 병행**해 기존 설치의 이전 시험을 준비한다. 커밋 `79f8645`에는 Drizzle 제품 테이블 45개와 별도 버전 테이블 `ws_schema_version`이 있다. 이전 PR 기준으로 목록을 다시 산출한다. 이름이 같은 구성원 테이블은 이동 대상에서 제외한다.
2. **운영 반영 전** 임시 Postgres와 일관된 백업 복제본에서 이관을 연습한다. 기존 버전 정의를 먼저 읽고, 부팅 잠금 안에서 테이블과 FK를 유지해 이동한 뒤 스냅샷의 스키마 참조를 맞춘다. Better Auth, 원시 SQL의 테이블 참조와 `root_path` 구버전 이관도 함께 검증한다. 기존 세션·초대, 채널·Private, 프로젝트·PR, 검색·파일 댓글을 시험하고 OID·행 내용·FK 및 재기동 결과를 대조한다.
3. **첫 사용자 Table 생성 기능을 열기 전** 이전을 배포한다. 중간 실패 시 트랜잭션 전체 복원과 승격 후 쓰기까지 보존하는 역이관을 먼저 검증한다. 배포는 운영 앱과 DB 단위로 진행한다. Mac mini나 터널을 재시작할 필요가 없다.
4. **흐름 5**에서는 모든 수정이 기기의 행 단위 변경으로 시작한다. RDB의 Require review 기본값은 켜짐이며, 꺼둔 RDB에서만 리뷰 없이 반영한다. 데이터만 바뀐 변경은 Work System의 데이터 PR로 처리한다(P-051~053, P-057).

### 구성원이 연결하는 외부 PostgreSQL

08 DX-01~DX-05에서 `rdb.testConnection({connection})`은 PostgreSQL 버전과 쓰기 가능 여부, 접근 가능한 Schema 이름을 반환한다. `rdb.connect`는 저장 직전에 같은 검사를 수행하고 연결한 회원을 Owner로 둔다. DNS가 반환한 주소를 검사한 뒤 승인한 주소로 접속하며, `verify-full`은 입력 호스트의 인증서를 확인한다. 외부 연결 정보는 설치 키에서 용도별로 파생한 키로 봉인한다. 서버 이관·복원 시 제품 DB와 같은 설치의 `auth.secret`을 함께 복원한다.

외부 종류를 읽는 클라이언트는 `rdb.list({includeExternal:true})`를 호출한다. 기존 클라이언트는 목록의 `kind`를 `builtin`으로 검사하므로 플래그가 없으면 기존 응답을 받는다. 외부 RDB의 `schema.list`와 `table.list`는 저장된 선택과 PG 역할의 현재 권한에 맞춰 카탈로그를 읽는다. 보관·재연결은 같은 RDB ID를 유지한다.

08 8.2의 외부 `table.describe`와 `table.rows`는 현재 연결에 저장한 PostgreSQL 역할로 원본을 읽는다. 공개 RDB의 비참여 회원도 그 역할에 SELECT가 있는 표를 열 수 있다. 스키마 선택과 제품 열람권은 결과를 전달하기 전에 다시 확인한다. 외부 행에는 기본 RDB의 편집 증명을 발급하지 않는다.

08 8.3의 게시 원글은 서버가 다시 읽은 블록의 `connection`과 SQL로 외부 RDB를 선택한다. 첫 실행 경로는 스키마 이름을 명시한 일반 표 한 개의 열, 별칭, 별표, `count(*)`, 열 정렬과 정수 LIMIT를 지원한다. 현재 역할로 DQ-12의 열·타입·집계 대상을 확인한 뒤 읽기 전용 트랜잭션에서 서버가 조립한 조회를 실행한다. `data.cancel`은 같은 회원의 실행을 취소한다. 문서 출처·열람권·연결 판을 다시 대조한 뒤 결과를 보낸다.

외부 표의 Issue 행 제안은 11.9의 RDB 참여, 현재 선택된 Schema, 연결 역할의 표 SELECT·INSERT 권한을 확인한다. 단일 정수 PK와 기본값이 없는 일반 열의 격리 사본에서 기존 Issue 변경을 재생하고 새 값을 계산한다. 원본에는 키 점유 여부만 조회하며, 기기에는 외부 RDB ID와 원본 표 OID, 키와 값의 타입을 보존한다. 승인 전 제안으로 RDB에 반영 영수증이나 History를 만들지 않는다.

08 12.5의 외부 `table.rows({rdb,schema,table,branch,local_changes})`는 Issue 독자가 볼 수 있는 게시판과 해당 회원의 기기 변경을 합친다. 이 표에 미반영 INSERT가 있을 때만 SELECT로 보이는 원본 행을 격리 PG로 가져와 같은 PK·열 정의로 재생한다. 추가 행은 `branch_status: "added"`로, 원본에서 이미 점유한 키는 `conflicts`에 변경 ID로 표시한다. 승인 전 원본을 조회하면 기존 행만 보인다.

08 DR-15·23의 여러 RDB 병합은 같은 PR·승인 버전에 저장한 변경을 RDB별로 준비한다. 기본 RDB는 원본 변경과 History, 반영 완료를 한 트랜잭션에 저장한다. 외부 PostgreSQL은 같은 반영 ID에 원격 트랜잭션과 행 위치를 기록한 뒤 커밋한다. 커밋 응답이 끊기면 같은 연결 대상에서 트랜잭션 결과, 현재 표 OID, 전체 값과 행의 생성 트랜잭션·위치를 대조한다. 미반영이 확인된 경우에만 다시 쓰며, 확인할 수 없는 경우 `failed`를 유지한다. History의 ID는 해당 RDB의 반영 ID다. GitHub 파일이 먼저 병합된 경우 `files_merged`에서 `pullRequest.applyData`로 남은 반영을 마친다.


### Structured Data SQL 실행 전 검사

SQL 편집기와 Agent의 서버 호출부는 `@work-system/db/sql-policy`의 `prepareStructuredSql(sql, access, checkObjects)`로 전체 입력을 검사한다(P-221, D4, 08 DP-07·DQ-04). 호출부가 권한 판정에서 얻은 `read` 또는 `write`를 넘긴다. checkObjects는 첫 정적 거절 앞까지의 AST를 한 번에 받는다. 정적 거절이 없으면 전체 묶음을 받는다. 실행과 같은 역할·search_path에서 실제 함수 오버로드와 암시적 호출, 뷰·연산자 등 대상 객체가 허용되는지 문장별로 확인한다. DQ-12 오류는 정적 판정과 객체 판정을 합쳐 원문 순서에서 처음 거절한 문장의 순번과 시작 줄을 반환한다. 이름만으로 내장 함수를 승인하지 않는다. 뒤 문장에서 앞 DDL의 결과를 해석해야 할 때도 미확정이면 거절한다. 모든 판정이 명시적으로 허용된 경우에만 PostgreSQL 파서가 구분한 문장들이 입력 순서로 돌아온다. 호출부는 같은 제한 역할·연결의 트랜잭션에서 이 문장들을 실행하고 마지막 결과를 사용한다. 문법이나 정책 오류가 있으면 어느 문장도 실행하지 않는다. 실행 중 오류와 DV-08 작업본 계산의 롤백은 호출부가 맡는다. 실제 관계·함수의 접근 권한과 열람자 판정은 DB 역할·뷰에서 강제한다.

DQ-12 읽기 사전 검사는 `userSql.run("read", conn => checkStructuredRead(conn, input))`으로 호출한다. 검사 시점의 실행 역할과 유효 Schema 순서에서 표·일반 뷰·저장된 구체화 뷰의 열 타입 및 실제 함수·연산자 후보를 확인한다. 단일 미지정 리터럴은 현재 경로에서 형 이름 변환과 경쟁 후보를 확인하고, PostgreSQL의 문자열 범주·선호형 판정으로 허용 내장 대상이 유일하게 확인되면 명시적 형 표기 없이 통과한다. 검사 성공값은 `void`이고 사용자 문장을 전송하지 않는다. 실제 실행 명령을 연결하려면 독립 DDL 연결도 포함해 검사 시작부터 실행 종료까지 대상과 의존 객체의 의미를 유지하거나 변경 시 실행 전에 거절하는 조건을 충족해야 한다.

기본 DB의 일반 DDL과 읽기를 직렬화할 때는 격리 읽기 트랜잭션에서 `withCheckedOrdinaryDdlRead(conn, input, read)`를 호출한다. 이 함수는 DB별 트랜잭션 공유 잠금을 확보하고 설치된 가드 판을 확인한 뒤 같은 연결에서 입력을 검사한다. 성공한 경우에만 `read(conn, input)`를 호출한다. 콜백은 그 입력의 결과를 모두 소비하고 반환하며, 커밋·롤백·세션 설정 변경은 풀에 맡긴다. DDL 선점은 `busy`, 가드 미지원은 `unavailable`이다. 명부를 비롯한 제품 뷰의 권한·서명과 허용 객체 판정은 별도로 필요하다.

이 잠금의 범위는 같은 DB에서 활성 `ddl_command_start`를 거치는 단일 트랜잭션 DDL이다. 독립 연결도 같은 가드를 통과한다. 운영자는 역할·멤버십 등 클러스터 공유 객체 변경, 가드 설치·교체·정지, 여러 트랜잭션으로 나뉘는 유지보수 전에 새 읽기를 차단하고 기존 읽기 종료를 확인해야 한다. 이 조건을 보장할 수 없는 DB에서는 임의 사용자 SQL 실행을 열 수 없다.

DQ-12는 공개 뷰 `members`, `projects`, `project_members`, `channels`, `threads` 각각에 대해 이관이 만든 정의와 직접 의존 목록을 비교한다. `project_members`가 참조하는 공개 `projects`와 내부 서명 검증 뷰까지 같은 카탈로그 스냅숏에서 대조한다. 모든 단계에 소유권·권한·security_barrier·열 이름·타입·순서와 PostgreSQL 18 정의 해시를 적용하고, 실제 원본 표에는 일반 표의 인덱스 검사를 적용한다. 부분·표현식 인덱스는 이관된 `ws_single_owner`, `channels_room_name`, `channels_default`, `channels_folder_main`의 전체 정의와 의존성이 일치할 때만 허용한다. 사용자 뷰에는 기존 재귀 검사를 적용한다.

승인된 일반 구성원 조회는 `userSql.withProductViewer(viewer, source, work, execution?)`에서 같은 세션과 읽기 트랜잭션에 명부용·프로젝트용 서명과 채널·글 열람용 서명을 각각 발급한다. 호스트가 확인한 `source`가 `member`일 때 이 뷰들을 조인할 수 있다. 화면 증명 없는 `plugin`은 0행이다. 기존 명부 전용 읽기는 `members-v1`만 발급한다. 실행 측은 `work(conn)` 안에서 `withCheckedOrdinaryDdlRead`를 호출하고 같은 연결에서 승인된 결과를 소비한다. 선택 인자 `execution.signal`은 풀 대기·서명 키 조회·카탈로그 검사에 같은 취소 신호를 전달한다. 소비자는 각 사용자 문장에도 같은 신호를 연결한다. DP-08의 30초는 PostgreSQL 문장마다 새로 시작한다.

DB-05의 `projects`와 `project_members`는 별도의 `projects-v1` 서명을 검증한다. 인증된 구성원이 참여한 프로젝트(보관 포함)와 같은 워크스페이스의 활성 공개 프로젝트가 보이고, 구성원 행은 보이는 프로젝트에만 속한다. 플러그인용 대상 범위가 입증되지 않은 호출은 두 뷰 모두 0행이다. 이관 이전 프로젝트의 생성·보관 시각은 알 수 없으면 NULL이며, 가시성은 실제 보관 플래그로 판정한다.

DB-05의 `channels`는 별도 `channels-v1` 서명을 사용한다. 파일 댓글 채널은 현재 구성원이 볼 수 있는 미삭제 글이 있을 때 열리고, DM·그룹 DM·나와 채팅은 참여 행이 있어야 한다. 프로젝트에 속한 채널은 프로젝트 열람 조건도 만족해야 한다. 채널 자체의 보관 여부는 읽기 권한을 바꾸지 않는다. DM 계열의 이름은 `channel.get`과 같은 참여자 이름·순서·탈퇴 계정 표기로 계산한다.

DB-05의 `work_system.threads`는 채널 열람권과 별도 `threads-v1` 서명을 확인하고, 답글의 비공개 조상과 삭제 여부를 검사한다. SD-34를 위해 서버는 본문을 저장하는 트랜잭션에서 Markdown 대화 링크의 위치와 대상을 기록한다. 기존 글은 기동 때 원문에서 같은 위치를 구한다. SQL 뷰가 현재 열람자의 권한으로 해당 위치의 글자를 바꾸므로 검색·집계도 치환된 본문만 읽는다. 본문과 위치의 해시가 맞지 않으면 위치를 복구할 때까지 본문 전체를 `Private conversation`으로 표시한다. DQ-12는 이 뷰의 채널·글·서명 의존 객체와 원본 표도 함께 검증한다.

DB-05의 `issues`와 `pull_requests`에는 프로젝트·채널·글 서명과 같은 구성원 트랜잭션의 `issue-pulls-v1` 서명이 필요하다. Issue 번호는 프로젝트 식별자와 결합하며 `completed_at`은 현재 Completed일 때만 종료 시각을 보여 준다. GitHub·작성자의 Private 초안·데이터 전용 PR은 같은 Issue 및 글 열람권으로 조회한다. GitHub가 직접 제공한 병합 시각만 저장하고, 옛 활동의 갱신 시각으로 병합 시각을 추정하지 않는다. 데이터 PR의 병합 시각은 해당 워크스페이스·PR·버전의 실제 적용 History에서 읽는다.

DP-12·PB-07의 설치 화면은 `plugin.hostCommand`를 통해 `data.query`를 호출한다. 서버가 발급한 세션별 화면을 확인한 후 같은 제한 역할의 읽기 트랜잭션에 설치·릴리스·화면 인스턴스·연결 대상을 별도 서명한다. File은 그 파일의 댓글, Thread는 해당 글과 자손, 독립 Preview와 게시 첨부는 공용 글만 사용자 열람권 안에서 읽는다. 중첩 Preview는 PB-14에 따라 가장 바깥 화면의 대화 읽기 범위를 상속한다. 글·답글·채널 목록, 검색과 스레드 링크 표시는 이 범위를 쓰며 파일·첨부 리소스와 위젯 결과는 요청한 화면의 기존 검증을 거친다. DB는 서명된 각 화면의 세션·설치·대상과 부모 인스턴스 연결을 확인하고, 모든 화면이 유효할 때만 바깥 범위를 적용한다. DM 계열 채널과 Private 조상은 SQL 조건·집계 전에 거르고 본문 링크도 같은 범위로 가린다. 호스트는 결과나 오류를 건네기 직전에 화면과 RDB 열람권을 다시 확인한다. 편집기와 미검증 호출은 각자의 기존 서명 계약을 사용한다.

기본 RDB의 `data.query`는 명령 디스패처에서 RDB 열람을 확인하고, 인증된 세션과 구성원으로 서명한 제한 역할의 연결에서 입력 전체를 검사한다. 검사한 각 문장은 그 연결에서 실행하고 마지막 문장의 열 이름·PostgreSQL 타입·행만 반환한다. 셀 값은 PostgreSQL의 텍스트 표현과 SQL NULL이다. DQ-07·DV-05에서 SQL 편집기는 선택한 Issue UUID 또는 `original`과 이 기기의 `local_changes`를 함께 보낸다. 서버는 현재 회원이 볼 수 있는 열린 PR의 변경과 그 회원의 기기 변경을 순서대로 재생하고 결과를 돌려주기 직전에 권한과 변경을 다시 확인한다. 변경이 없는 원본은 기존 여러 문장을 지원한다. 기존 단일 표에 기본값 없는 nullable 열을 추가했으면, 원본 OID·정의와 열 타입을 확인해 격리 사본에 열을 만든 뒤 행 변경을 재생한다. SQL은 이 사본에서 제한 reader로 검사·실행한다. 재현할 수 없는 구조 변경이나 여러 표를 함께 읽는 변경 조회는 오류를 반환한다. 플러그인은 호스트가 확인한 PB-07 원본 범위로 읽는다. `data.cancel`은 같은 워크스페이스·구성원의 UUIDv7을 사용하고 실행 전 취소는 1분간 유효하다. PostgreSQL의 30초 제한은 사용자 문장마다 새로 시작하고, 풀 대기와 앞 문장의 실행 시간은 다음 문장 예산에서 차감하지 않는다. 멤버십과 세션을 담은 요청에서 인증에 필요한 세션 행 갱신은 SQL 실행 전에 커밋한다.

DQ-04·DV-08의 `data.execute`는 현재 회원의 브랜치와 기기 변경을 확인한다. 기존 표 UPDATE를 계산할 때 원본 행의 잠금은 명령 트랜잭션에서 NOWAIT로 얻어 사본 생성부터 행 식별 확인까지 유지한다. 서명된 읽기 연결에서 복사하고, 격리된 writer에서 전체 입력을 먼저 검사한 뒤 차례로 실행한다. 성공하면 마지막 결과와 순서 있는 계산 변경을 반환한다. 기기는 받은 변경 전체를 같은 baseHash로 한 번에 기록한다. 원본 잠금 경합·문장 실패·취소는 기기 기록 전 오류로 끝난다. PR 본문의 문서 쿼리는 해당 PR ID와 게시 버전을 확인하고, 혼합 PR의 공유 SQL 파일은 그 Git head를 사용한다.

설치 수명주기 담당자는 서버 기동·재기동 시 읽기 차단 상태에서 시작한다. 역할·멤버십 변경, 트리거 교체, 다중 트랜잭션 유지보수, DB 전환 또는 서버 종료 전에는 해당 DB를 쓰는 모든 프로세스에서 `drainForMaintenance()`를 기다린다. 이 함수는 새 읽기를 차단하고 실행을 취소하며 제한 연결의 롤백·반환까지 기다린다. 처음 drain한 기동 세대는 영구 폐쇄한다. 모든 관리 작업이 끝나고 새 serve가 자식·DB·워크스페이스, 역할·가드, 독립 관리 연결의 통제를 재검증한 뒤 새 세대에서 한 번만 읽기를 연다. 부모 단절도 영구 폐쇄한다. 프로세스 하나의 잠금으로 외부 DBA의 역할 변경은 막을 수 없다. 전용 macOS 서비스 경로에서만 root 런처가 직접 부모 PID·서비스 UID에 결속한 자격 FD를 검사한다. 등록 파일, 소유권과 모드, ACL, 릴리스 위치를 확인하고 증거 FD를 닫는다. 부모 전용 소켓의 ready에는 실제 단일 워크스페이스와 postmaster PID·시작 시각이 담긴다. 부모의 activate가 그 값과 일치할 때 한 번만 연다. drain 응답은 임대 정리 완료 뒤에 보낸다. 일반 설치와 외부 DB에서는 이 채널을 열지 않는다. 독립 DBA를 배제하는 설치의 운영 인수는 배포 담당과 진행한다.

외부 기본 DB의 DB-15 읽기는 제품 트랜잭션과 제한 역할 트랜잭션 양쪽에서 같은 DBA 유지보수 잠금과 primary 세대를 확인한다. 첫 설치와 기존 설치 업그레이드에서는 검증된 릴리스의 DB 소유자가 세대를 처음 한 번 등록한다. 중지 또는 primary 전환 뒤에는 앱 재기동으로 등록을 덮어쓰지 않는다. 역할과 가드 검사는 조회마다 수행한다. DBA 중지·재개 명령은 `ops/README.md`에 있다.

DV-08·DV-20 행 변경 계산용 DB 단위는 새 임시 디렉터리에서 별도 내장 PostgreSQL을 시작한다. 원본 URL이나 자격을 인자로 받지 않는다. 서버가 확인한 정의·행을 제한 연결의 트랜잭션에 복원하고 행을 편집한 뒤 롤백한다. 복원한 identity도 그 클러스터에만 속한다. 이 인터페이스는 서버 내부의 계산 코드용이다. 사용자 문장 승인과 원본 스냅숏 구성은 호출 경로에서 확인해야 한다.

DB-03·DB-15의 `DATABASE_URL` 설치(검증된 릴리스 또는 단독 Docker 이미지)는 외부 DB에서도 DB-15 펜스(`externalReadGeneration`의 공유 lease, DBA 스탬프, primary·recovery 확인)를 읽기와 원본 쓰기(`withOriginalWriter`, `original-row-edits`, `fixedRowSource`, `trackOriginalTables`)에 모두 적용하고, 첫 미리보기 때 `/tmp` 아래에 `generationWriteOverlay`를 지연 생성해 서버 종료 시 닫고 정리한다. 역할·가드 변경과 primary 전환 전후에는 DBA가 `external-read-pause.sql`과 `external-read-resume.sql`로 모든 서버의 읽기·쓰기를 중지·재개한다. 비슈퍼유저 외부 DB에서는 `user-sql-roles.sql`이 DB 소유자에게 `ws_sql_reader`·`ws_sql_writer` 멤버십(`INHERIT TRUE, SET TRUE`)을 부여하며, 기존 행의 수정·삭제·Revert(P-279)는 DBA가 `original-row-tracking.sql`로 전역 DDL 감시(`ws_original_row_ddl`)를 설치한 뒤 열린다.

### Mobile content areas

An empty view or full-page error takes the space left by navigation, filters, the composer and the keyboard. Center the message and its action together inside that space. When large text no longer fits, let the view scroll from the top. Keep an empty reply list under its parent post and a pagination error next to the loaded rows.

| State | Behavior | Compiled client comparisons |
| --- | --- | --- |
| Thread unavailable | The retry button stays with the error below navigation. | [Before](assets/mobile-states/phone-unavailable-before.png) · [After](assets/mobile-states/phone-unavailable-after.png) |
| No earlier messages | The source stays below the tabs and above the empty area. | [Before](assets/mobile-states/phone-earlier-before.png) · [After](assets/mobile-states/phone-earlier-after.png) |
| All activity read | The unread filter stays active. A new mention replaces the empty state. | [Before](assets/mobile-states/android-read-before.png) · [After](assets/mobile-states/android-read-after.png) |
| No matches | The keyboard leaves the filters and feedback visible. | [Before](assets/mobile-states/android-search-before.png) · [After](assets/mobile-states/android-search-after.png) |
| iPad Git panel | Retrying a lookup preserves the neighboring conversation. | [Before](assets/mobile-states/ipad-split-before.png) · [After](assets/mobile-states/ipad-split-after.png) |

The phone comparisons use simulated system insets. The iPhone images show the web view below the native bar. The iPad example uses a split workspace with an isolated Git host.

## 디자인 체계와의 경계

- 디자이너 세션은 `packages/ui`에 표시 컴포넌트를 만든다. 표시 컴포넌트는 props만 받고 서버를 호출하지 않는다. Storybook에 상태별 예시가 있다.
- 엔지니어 세션은 `apps/web`의 기능 폴더에서 데이터를 읽어 표시 컴포넌트에 넘긴다.
- 필요한 표시 컴포넌트가 아직 없으면 엔지니어가 기능 폴더에 임시로 만들고 GitHub Issue에 `design` 라벨로 요청한다.

## 병렬 개발 규칙

- 서버 시작 시 `apps/server/src/modules/index.ts`의 `featureModules`에서 대화·프로젝트·검색·Context의 `register(registry)`를 호출한다. 각 서버 기능은 자체 입력·출력 계약을 `packages/protocol/src/<기능>.ts`에 두고, 테이블은 `packages/db/src/schema/<기능>.ts`에서 내보낸다. 계정과 인증은 서버 기반이 조립한다.
- 웹 셸은 `apps/web/src/features/index.ts`의 `featureModules`를 읽는다. 계정, 대화, 프로젝트, 로컬, 검색 기능의 진입점은 각각 이름 있는 `feature`를 내보낸다. 각 영역의 담당자가 이미 등록된 파일을 채운다. 새 기능 등록과 자기 스키마의 재수출만 공용 파일 수정의 예외로 둔다.
- 서드파티 코드의 출처는 코드를 들여오는 PR에서 `THIRD_PARTY_NOTICES.md`에 추가한다. 루트 catalog에 없는 패키지가 필요하면 소유한 패키지 매니페스트와 lockfile에서 먼저 추가할 수 있다.
- 세션마다 소유 경로를 정하고 지시문에 적는다. 소유 경로의 목록은 `docs/status.md`에 둔다.
- 다른 영역에 대한 요청과 버그는 GitHub Issue로 남기고 영역 라벨을 붙인다.

### 통합 Mac 서버의 공유 주소와 신원

통합본 서버만 `WORK_SYSTEM_INTEGRATED=1`을 받고, 서버가 실제 수신하는 HOST·PORT와 현재 네트워크 인터페이스로 LAN 주소를 계산한다. 런처가 제공하는 Bonjour 이름은 `WORK_SYSTEM_LAN_NAME`(예: `team-mac.local`)이다. 사용할 LAN이 없으면 LAN 이름과 IP 목록을 비운다. 호스트에 직접 접속한 Owner가 `server.getNetworkSettings`와 `server.setPublicAddress`를 사용한다. 주소 검사와 적용 모두 후보 HTTPS로 새 challenge만 보내고 같은 프로세스가 가진 독립 난수 응답을 확인한다. 검사 성공은 저장하지 않고, 적용은 검증 후 설정 파일을 원자 교체한다. 새 링크는 외부 주소, LAN 이름, LAN IP 순서로 만든다. `server.getInfo({includeShareOrigin:true})`에서 통합본만 `shareOrigin`을 제공한다. 주소가 없으면 null이다.

A-61 `Allow local network access`는 `server.setLanAccess({enabled})`(호스트 Owner 전용, Agent는 승인 필요)로 바꾸고 `shared-address.json`의 `lanAccess`(없으면 true)에 저장한다. 끄면 LAN 주소를 공유용으로 내지 않고, 서버의 `connection` 단계에서 피어 소켓 주소(`::ffff:127.0.0.1` 포함)가 루프백이 아닌 연결을 바로 닫으며 이미 열린 LAN 연결(WebSocket 포함)도 닫는다. 헤더로는 판정하지 않는다. 와일드카드 HOST로 수신하면 `WORK_SYSTEM_URL`은 루프백 주소로 출력해 런처가 호스트 판정을 받는 루프백으로 접속하게 한다. 다른 기계의 역방향 프록시는 LAN 피어로 취급되어 끄면 끊긴다.

A-03·A-60의 호스트 판정은 런처가 기동마다 생성한 32바이트 난수를 사용한다. 서버는 `WORK_SYSTEM_HOST_PROOF_FD=3`으로 지정된 전용 파이프에서 base64url ASCII 43바이트(개행 없음)를 읽고 닫는다. 네이티브는 자신이 띄운 서버의 직접 루프백 요청에만 `X-Work-System-Host-Proof`를 넣는다. 서버는 요청 문맥에 검증 결과만 남긴다. 증명이 없으면 소유자 첫 설정에는 설정 코드가 필요하고 서버 관리는 거절된다. Agent의 설정 미리보기·승인·실행·재전송은 현재 소유자와 같은 호스트 판정을 통과해야 한다.

A-63 최초 등록 시 신뢰한 연결에서 `GET /.well-known/work-system/identity`의 Ed25519 공개키(SPKI DER, base64url)를 보관한다. 새 주소에 쿠키·토큰 없이 `GET /.well-known/work-system/identity/proof?nonce=<새 32바이트 base64url>`를 호출한다. 응답의 `origin`, `nonce`가 요청값과 일치하고 저장한 키로 UTF-8 `work-system/address/v1\n{origin}\n{nonce}`(구분자 LF)의 서명이 검증될 때만 기존 등록을 연결할 수 있다. proof는 현재 공개 주소 또는 현재 LAN 주소에만 발급한다. 설정의 주소 검사, 공개키 단독 조회와 리디렉션은 등록 이전의 증명이 아니다.

A-62의 GitHub 확인 상태는 `projects.github.status({includeAddressStatus:true})`에서 Owner·Admin에게만 `addressStatus.callback`과 `addressStatus.webhook`으로 제공한다. 각각 현재 공개 HTTPS의 URL(없으면 null)과 verified를 가진다. 콜백은 같은 설정 세대에 발급한 state로 현재 주소에서 실제 응답을 받고, 같은 코드의 GitHub 교환과 제품 트랜잭션이 성공해야 확인된다. 웹훅은 현재 설정·설치에 대한 서명 처리 커밋을 근거로 삼는다. 공유 주소를 바꿨다가 되돌려도 이전 확인을 재사용하지 않는다. 이전 요청 형식과 보완 조회 주기는 기존 계약을 따른다.

08 DV-07·DV-13의 `local.data.discard`는 확인창을 연 시점의 등록·RDB·브랜치, 스냅숏 해시와 선택한 변경 ID·버전을 받는다. 행·구조는 한 항목, 표와 전체는 그때 표시한 항목 목록으로 보낸다. 기기는 같은 SQLite 트랜잭션에서 일치하는 항목만 지우고 요청 ID별 남은 개수를 기록한다. 다른 판이나 미확정 업로드·반영에 포함된 항목은 409로 돌려준다. Issue 지정 해제 뒤에도 작성자가 Diff에서 버리거나 옮길 수 있다.

08 DV-13·DV-14의 `local.data.move`는 같은 등록·RDB에서 출발지의 확인 해시와 ID·버전 목록, `destinationBranch`와 `destinationHash`를 받는다. 기기는 `dataBranch.checkMove`에서 목적지 접근과 DV-09 최종 행 수를 확인하고 두 판과 대기 중 전송을 다시 대조한다. 출발지 정리, 목적지 합치기, 요청 ID별 영수증은 한 SQLite 트랜잭션이다. 같은 요청을 재전송하면 출발지에 남은 개수 `{changeCount}`를 다시 받는다. Agent 변경의 브랜치·순번·표 ID를 옮길 때는 회원 세션의 `data.attestMovedRecordings`로 원래 실행의 귀속과 양쪽 최종 순서를 결속한다. 표 ID를 바꿀 때에는 같은 물리 표의 기존 목적지 행이 근거다. 기기는 두 판과 근거 행·버전·서명을 커밋 직전에 다시 확인하고 변경·증명·이동 영수증을 함께 저장한다. 새 증명이 없는 Issue의 예전 서명은 해당 판과 함께 보존한다.

08 DE-04·DV-08의 Table 행 추가는 현재 등록의 RDB·Issue 스레드 UUID(또는 `original`)로 `local.data.getChanges`를 읽는다. 웹은 그 변경 전체와 입력값을 `row.insert`로 보내고, 응답의 계산된 변경을 같은 등록·브랜치의 첫 스냅숏 해시와 UUIDv7 요청 ID로 `local.data.record`에 기록한다. 빈 기본값 열은 생략하고, 기본값이 없는 nullable 열의 빈 입력은 SQL NULL로 보낸다. Table의 원본 목록은 `table.rows`, 기기 변경 목록은 현재 RDB 참여와 Issue 열람권을 확인한 뒤 읽은 등록별 SQLite 스냅숏이다.

기존 물리 Table의 편집 화면은 현재 등록의 SQLite 스냅숏을 `table.rows({includeEditSource:true,branch,local_changes})`에 보낸다. DOM의 선택 행에서 받은 페이지의 `relationOid`, 행의 `rowKey`·`editStamp`와 같은 스냅숏으로 `row.beginEdit`를 호출한다. 서버는 회원·세션·작업판과 읽은 값·행 수명을 다시 확인하고, 성공한 뒤에 기존 편집용 witness를 반환한다. 제안 열이 있는 구조 재생은 별도 지원 범위이며, 구 서버가 선택 입력을 거절하면 기존 목록은 열람용으로만 쓴다. 새 표의 편집은 기존 `createdTable` 참조를 사용한다.


08 DE-14의 원본 반영은 같은 기기의 `local.data.apply`에서 시작한다. 처음에는 원본 브랜치의 등록 범위, UUIDv7 `requestId`, 확인한 스냅숏의 `baseHash`와 `targetIds`를 보낸다. 기기는 선택한 변경을 SQLite에 저장한 뒤 `data.apply`를 호출한다. 재시작한 화면은 `local.data.getChanges`의 `pendingApplies`에서 요청 ID와 대상 ID를 읽고 같은 범위·요청 ID로 재시도한다. 새로 편집한 변경은 그 재시도에 포함되지 않는다. 충돌은 변경을 보존하고, 반영 성공 시 보낸 전체 ID·버전이 확인된 뒤에만 그 판을 지운다. 이미 확인된 요청도 다시 열 때는 저장한 입력으로 서버에 재전송해 현재 구성원 권한과 검토 설정을 확인한다.

08 DE-05의 충돌 상세는 등록 범위·원본 브랜치와 변경 ID·버전을 받아 `local.data.getApplyConflict`로 연다. 기기는 해당 직접 반영 요청의 SQLite 전송본 전체를 원래 순서로 서버에 보내고 현재 상세와 요청 ID를 돌려준다. 화면이 `local.data.resolveApplyConflict`에 표시한 stamp와 선택을 보내면 기기는 서버 원본과 기기 변경을 다시 확인한다. Keep original은 그 판 하나를 제거한다. 같은 행의 값 충돌에서 Keep mine은 바뀐 열의 이전 값만 갱신한 새 회원 편집판을 저장한다. 원래 행 수명·변경 ID·내 값은 유지되며, 원본 쓰기는 사용자가 다시 반영을 선택할 때 일어난다. DR-14의 키 점유는 최초 조회와 선택 직전 재조회 모두 서버에 `includeKeyConflict: true`를 보내 확인한다. 다른 행의 점유가 확인되면 열 값은 비어 있고 Keep original만 가능하다. #1614 서버가 이 필드 하나만 인식하지 못해 거절하면 같은 조회를 기존 입력으로 한 번 호출한다.

Check apply status는 `local.data.getApplyReceipt`에 원본 등록 범위와 기존 requestId만 보낸다. 기기는 보존한 전송본으로 `data.getApplyReceipt`를 조회한다. 영수증이 없으면 pending을 유지하고, 수락 영수증은 일치하는 버전만 정리한다. 충돌 영수증은 pending만 끝내고 그 사유와 기기 편집을 보존한다. 원본 반영 명령은 사용자가 별도로 선택할 때만 보낸다.

INSERT 영수증에 행 수명 식별자가 있으면 기기는 아직 남아 있는 정확한 INSERT 버전을 확인하고 같은 대상의 후속 회원 편집에 그 식별자를 기록한다. 이 작업과 INSERT 정리는 한 SQLite 트랜잭션으로 끝난다. 후속 편집의 반영은 서버가 그 행의 수명을 다시 확인한다. 증명이 없는 후속 편집은 기기에 남고, 최초 INSERT는 다시 전송 대상이 되지 않는다.

04 9-7의 기기 설정 도구는 실행이 시작된 워크스페이스와 회원으로 하네스·Agent 등록·프로젝트 동기화·폴더·대화를 조회하고 수정한다. Agent가 등록을 편집할 때 기존 권한과 행동 승인은 보존한다. 폴더 변경에는 데스크톱에서 고른 폴더의 일회용 ID가 필요하다.

서버 연결이 끊기면 로컬 MCP는 서버 도구 호출에 `unavailable` 도구 오류를 반환한다. 실행 중 단절과 오프라인 시작에 같은 응답을 쓰며, 서버의 인증·권한 거절과 원글 동기화 대기는 기존 사유를 보존한다.

04 9-10·9-12의 로컬 MCP 읽기는 실행이 속한 등록의 `local.data.getChanges`와 같은 조회를 사용한다. 서버에는 회원·RDB·Issue 권한과 체크아웃 관계만 묻고 기기의 변경값은 보내지 않는다. 확인한 브랜치의 허용 기록은 등록별 SQLite에 남긴다. 단절 중 처음 보는 범위는 조회할 수 없고, 확인된 회수는 재시작 뒤에도 적용된다.

원본 또는 명시한 Issue의 행을 기록하는 MCP 도구는 현재 등록과 브랜치에서 계산한 행을 DV-04에 따라 합친 뒤, 실행 전용 위임으로 최종 변경을 증명한다. 기록 버전과 증명은 SQLite에 함께 커밋한다. 증명 응답을 기다리는 동안 편집이 바뀌거나 실행이 취소되면 그 결과를 저장하지 않는다. 직접 반영 요청에는 선택한 Agent 기록의 증명만 복사한다. 회원이 실행 종료 뒤 같은 요청을 재전송하면 작업본의 최신 행 대신 처음 제출한 버전과 증명이 전송된다. Issue의 PR 생성·추가에도 제출 시점의 행과 실행 증명을 요청 ID에 결속해 보관한다. 사람 기록만 올릴 때는 기존 본문을 사용한다.


08 DR-13·DR-23의 기본 RDB 행 추가는 `@work-system/db/apply-original-inserts`의 `applyOriginalInserts(tx,{workspaceId,memberId,rdbId,changes})`로 적용한다. 호출자는 같은 제품 트랜잭션에서 PR과 RDB별 반영 기록을 잠그고 현재 버전의 승인을 확인한다. 이미 적용됐으면 그 결과를 반환하고, 처음이면 잠근 PR에서 읽은 행 추가를 넘긴 뒤 History와 applied를 기록한다. 함수는 별도 커밋을 하지 않는다. 활성 RDB 구성원과 단일 워크스페이스를 확인하고, 현재 OID·전체 열·키·권한을 검사한 사용자 표에 한해 제한 역할로 값을 삽입한다. 원본에 대한 일반 SQL 실행 명령은 없다.

DR-14의 추가 충돌에서 `observeInsertConflictTarget(tx, scope, target, selectedKey, insertAfter, expected?)`는 사용자가 고른 현재 행의 키와 저장된 추가 값을 받는다. 같은 표 잠금 아래 실제 PK 또는 UNIQUE에서 겹치는지 확인해 해당 행의 `{originalRowId,before}`를 반환한다. 확인 후 PR의 새 수정 판을 만들 때 같은 트랜잭션에 이 두 값을 다시 전달해 수명과 전체 값을 대조한다. PR 버전·권한·충돌 및 새 수정의 제약 검사는 호출자가 맡는다.

검증된 전용 IDENTITY는 CACHE 1이고 순환하지 않으며 쓰기 역할이 시퀀스를 소유해야 한다. 승인한 값을 그대로 삽입하고, 다음 발급 위치와 같은 진행 방향·간격 안에서 필요한 때에만 RESTART를 실행한다. 테이블과 시퀀스 잠금은 상위 트랜잭션 종료까지 유지된다. 제한 역할을 사용할 수 없는 외부 설치, 미검증 정의, OID·열·키 변경 및 원본 제약 충돌은 그대로 실패한다. DB 역할·권한을 확대하는 이관은 없다.

06 FM-07의 원격 문서 링크는 호스트 명령 `plugin.resolveDocumentLink({viewId,markdown})`가 처리한다. 부모 문서에서 같은 선언을 확인하고 그 문서를 읽은 커밋의 Git 트리와 읽을 수 있는 Markdown 원문에서 이름·별칭을 찾는다. 성공하면 found, uri, filePath, name, kind를 돌려주고 고정 URI에는 부모의 ref가 남는다. 열기는 부모의 refOrigin을 재사용한다. 없는 대상과 허용 범위 밖 대상은 같은 found:false이며 일반 링크는 새 뷰를 발급하지 않는다. 원격 위키 링크와 임베드는 부모 문서와 같은 폴더를 우선한 뒤 짧은 경로·사전순으로 후보를 검사한다. 열람 가능한 첫 파일명 또는 별칭이 일치하면 후순위 blob을 요청하지 않는다.

원격 Markdown의 `<picture>`에서 선택한 프로젝트 이미지는 `plugin.resolveRemoteFileEmbed`가 부모 Git 판의 실제 선언 원문과 후보 번호를 대조해 상대 파일로 해석한다. 자식 Preview를 열거나 다시 사용할 때 같은 선언·부모 권한을 확인한다. Media 주소는 그 자식이 연 이미지의 URI로만 발급한다.

06 FN-09의 `thread.create`와 `thread.update`는 파일 멘션의 원문 순번에 선택 경로와 줄을 저장한다. 새 위키 별칭은 읽을 수 있는 프로젝트의 기본 브랜치 커밋에서 Markdown 원문으로 확인한다. 같은 별칭을 두 번 써도 각 순번의 선택은 독립적이다. 별칭이 바뀐 뒤에도 같은 원문과 저장된 선택을 재전송하거나 편집하면 기존 경로를 유지한다. 다른 기기가 글을 열 때는 현재 구성원이 볼 수 있는 프로젝트의 선택만 돌려준다. 선택 없는 이름은 짧은 경로부터, 길이가 같으면 사전순으로 확인한다. 파일명 또는 별칭이 일치하면 그 뒤의 문서 본문은 읽지 않는다.

데이터 전용 PR 작성기는 Issue 스레드 UUID로 `projects.pull.list({issueId, includeDataPull:true})`를 호출한다. 응답의 `dataPull`은 현재 읽을 수 있는 열린 데이터 PR의 `{threadId,state,dataVersion}` 또는 `null`이다. 필드가 생략되면 서버의 지원 여부를 확인할 수 없다. PR URL과 History는 현재 프로젝트·Issue·PR 접근으로 복원하며, 비공개 RDB의 변경 내역은 별도로 열람권을 검사한다(08 DR-02·DR-05·DR-21).

08 DR-12·20의 일반 공개 리뷰는 프로젝트 쓰기 권한으로 제출한다. `pullRequest.getDataChanges({pullRequestId,includeReviewState:true})`는 현재 버전과 작성자별 최신 공개 판정, 제출 가능한 판정, 현재 계정의 병합 자격을 함께 돌려준다. 변경 요청은 같은 사람이 새 판정을 낼 때까지 유지되고 Comment는 판정을 바꾸지 않는다(03 RV-07). 유효 승인은 제출 당시 RDB 구성원이었고 지금도 자격이 있는 작성자 이외의 리뷰어가 현재 버전에 남긴 승인이다. 병합 명령은 현재 권한·버전을 다시 읽고 원본 제약을 실제 반영 트랜잭션에서 확인한다. 이전 클라이언트가 보낸 요청에는 새 필드를 싣지 않는다.

08 DR-05·21의 데이터 PR 업데이트 활동은 `pullRequest.getDataChanges({pullRequestId, updateActivity:{cursor?,limit?}})`로 요청한다. 응답의 `updateActivity.entries`는 버전 내 대상당 한 줄이며 키는 `dataVersion`과 0부터 시작하는 `targetIndex`다. 서버는 요청 영수증에 기록한 대상 RDB와 지금의 열람권으로 `message`를 만들고 `actorId`와 `createdAt`을 돌려준다. 셸은 `table-2` 아이콘을 쓰고 다음 페이지가 있으면 `nextCursor`를 그대로 보낸다. 같은 요청을 다시 보내면 같은 영수증을 사용한다. 첫 PR 생성과 일반 스레드 본문에는 이 활동을 넣지 않는다.

혼합 PR에서도 같은 활동을 읽는다. 한 작성자가 같은 RDB·Schema·Table에서 연속된 PR 버전에 걸쳐 해결한 충돌은 활동 한 줄로 묶고 마지막 버전을 페이지 경계로 쓴다. Summary의 파일 요약은 Git head별 공용 캐시를 쓰며, RDB별 대상과 행 변경 수는 현재 독자에게 반환한 데이터 판에서 표시한다. 읽을 수 없는 RDB들은 이름과 대상 수 없이 한 줄로 표시한다(03 PR-16, 08 DR-21·완료 11.3).

08 DR-13·14에서 데이터 PR의 `pullRequest.checkData`는 현재 원본과 PR 순서로 충돌 수를 계산한다. `dataDiff.get({…,includeConflicts:true})`는 열린 판의 행별 충돌을 준다. 해결 활동은 `pullRequest.getDataChanges({…,resolutionActivity:{beforeVersion?}})`로 읽고, 현재 RDB의 열람권에 맞춰 대상 문구를 만든다. `pullRequest.resolveDataConflict`는 같은 판의 `changeId`, `expectedDataVersion`, `stamp`, `choice`를 받고 프로젝트·RDB 참여와 현재 원본을 다시 검사한다. 동일 행의 비교는 DE-05와 같은 함수로 수행하고 제약은 격리 Table 재생으로 확인한다. 해결 활동과 새 PR 판은 한 트랜잭션으로 기록한다. 원본 반영은 새 버전에 대한 리뷰와 병합 경로에서 수행한다.

08 DR-14의 추가 충돌에서 프로젝트·RDB 구성원이 현재 원본 행 키를 선택하면 `pullRequest.prepareInsertConflictTarget`이 충돌한 PR 판, 실제 PK·UNIQUE 충돌과 선택한 행의 값을 확인한다. 응답의 `insertTarget`에는 선택 키·원본 행 ID·전체 이전 값과 이를 구성원 및 PR 판에 결속한 확인값이 담긴다. `canKeepPullRequest`는 그 행을 수정으로 바꿔 같은 게시 순서로 격리 재생한 결과다. `pullRequest.resolveDataConflict`에 이 대상과 `keep_pull_request`를 함께 보내면 현 권한·판·행 수명·값·제약을 다시 확인하고 PR 변경과 활동만 새 판으로 저장한다. 원본 반영은 재승인 후 병합에서 수행한다. 선택한 행의 값이 모두 같고 저장된 수정에 GENERATED ALWAYS 식별자가 포함되면, 격리 재생과 병합은 행을 대조해 확인하고 식별자를 다시 쓰지 않는다.

`metric.query`는 한 뷰의 지표를 선택한 차원으로 그룹화하고 실행 SQL과 같은 순서의 열·행을 반환한다. 인증된 읽기 연결에서 DQ-12로 최종 SQL을 검사한다. DQ-12가 확인한 단일 원본 표에 기기·Issue 행 변경이 있으면 기존 격리 행 재생 후 읽기 역할로 전환한 사본에서 다시 검사하고 집계한다. `query_id`는 `data.cancel`과 같은 회원·워크스페이스 범위다.

08 MT-03의 `metricView.preview`는 현재 등록의 실제 `local_changes`와 편집 중인 `name`, `yaml`을 따로 받는다. 저장과 같은 RDB·Issue 자격과 Metric 이름을 확인하고, `metric.query`와 같은 SQL·열·행을 반환한다. 월별 집계는 시간순이며 숫자는 PostgreSQL의 문자열 정밀도를 유지한다. 명시한 `base`가 Issue에서 만든 표이면 서버가 생성 변경의 ID·판·대상과 행을 대조해 격리 사본에 재생한다. 이 사본에서 제한된 읽기 역할로 정의의 모든 식과 최종 SQL을 검사한다. 기기 기록은 Save를 누를 때 이루어진다.

게시 본문의 Metric 카드는 docQuery.runMetric으로 저장된 원글 ID와 Metric 이름을 보낸다. 서버가 현재 독자에게 보이는 본문의 big_value 선언을 공통 파서로 확인하고, 워크스페이스 고유 이름의 Metric View와 RDB에서 합계를 읽는다. 일반·Issue 글은 원본을, PR 글은 그 PR의 게시 버전만 읽는다. 같은 이름 카드의 숫자는 SQL 텍스트 정밀도를 보존하며, 응답 전 원글·권한·정의·게시 버전을 다시 확인한다. PR에서 처음 만든 표도 같은 5분 캐시를 쓴다. 캐시 적중 여부는 인증된 원본 연결에서 확인하고, 재계산이 필요할 때만 격리 사본에 게시된 표와 행을 재생한다. 이 명령의 입력에는 SQL, RDB 이름, 기기 변경이 없다.

원격·고정 Git Markdown File의 Metric은 `plugin.hostCommand`에서 현재 File 티켓, `revision`과 저장 원문을 확인해 실행한다. 호스트가 확인한 프레임은 Metric 정의 검사와 실제 집계에 같은 PB-07 서명 범위로 전달된다. 조회 결과를 돌려주기 전에도 같은 원문 판과 권한을 확인한다.

기기 작업본의 Metric은 등록에 결속된 Runtime의 `plugin.runLocalDocumentMetric`으로 읽는다. 서버는 현재 File·URI·기기와 Issue의 프로젝트를 확인해 해당 등록의 행 변경을 적용한다. 고정 ref의 Metric은 원격 Git File 경로에서 읽는다. 작업본 결과는 문서 결과 캐시에 저장하지 않으며, Runtime이 응답을 표시할 때도 해당 편집 판을 확인한다.
날짜 단위는 일·주·월·분기·년을 지원한다. 기간은 시작일 포함·종료일 제외이며, 필터는 선언된 Dimension과 값의 비교다.

08 EV-03·04의 앱 명령 `docQuery.run`은 구성원이 읽을 수 있는 프로젝트 글에 실제로 선언한 이름 있는 SQL을 실행한다. 일반 글은 원본, PR 글은 해당 PR의 Issue에 게시된 변경을 읽는다. 스레드에서 기기 변경이나 임의 브랜치를 제출할 수 없다. DQ-12 읽기 연결에서 얻은 열의 DB 타입·표시 타입과 결과 시각을 반환하고, 보내기 전에 같은 글과 브랜치 권한을 다시 확인한다.

서버와 편집기는 `@work-system/markdown/document-queries`의 같은 컴파일러를 사용한다. 서버는 현재 원문의 선언과 입력 변수로 SQL을 다시 계산한다. 공유 SQL은 선택한 블록에서 실제로 참조한 파일만 읽는다. GitHub PR은 해당 head, 기본 브랜치를 쓰는 글은 조회 시 확인한 커밋, 지정 커밋 File은 그 문서의 커밋을 사용한다. 원격 File의 공유 파일과 부모 본문도 같은 커밋에서 대조한다.

설치 Markdown File의 `plugin.hostCommand`에서 `docQuery.run`은 블록 이름과 `{etag, revision}`을 받는다. 서버는 세션에 연결된 File의 실제 Git 판과 선언을 재확인하고 PB-07의 범위로 쿼리를 계산한다. 원격·지정 커밋의 데이터는 원본이다. 같은 File의 드롭다운은 `plugin.hostCommand`로 `docQuery.listDropdownOptions`에 입력 ID와 읽은 판을 보낸다. 옵션은 그 판의 선언과 현재 File의 PB-07 범위에서 읽고, 반환 직전 문서 판과 권한을 다시 확인한다. 결과는 5분 이내에 같은 회원·세션·화면·문서 판에서만 재사용한다. 읽기 연결에서 다른 트랜잭션의 개입을 배제할 수 없거나 새로 고침을 요청하면 다시 계산한다. 공개 범위나 권한 변경 후 원격 File을 다시 읽다가 SQL 두 자리가 모두 사용 중이면 게시 본문과 같이 1초와 2초 뒤에 재시도한다. 프레임이 닫히거나 권한·원격 파일 판이 바뀌면 이전 요청의 대기와 결과를 폐기한다.

혼합 PR 생성에서 기기는 작성기의 UUIDv7 시도 ID로 저장된 Git push 영수증과 최종 SHA를 확인한다. 같은 등록·Issue에서 선택한 SQLite 변경과 기록 증명을 별도 데이터 요청 ID로 고정해 한 PR에 제출한다. 응답을 잃으면 최초 입력으로 재전송하고, PR ID·Git SHA·수락한 변경 ID와 버전이 일치할 때만 해당 기기 변경을 정리한다.

08 DR-04·05에서 기존 데이터 PR에 첫 파일을 붙일 때는 `projects.pull.attachFiles`가 같은 PR ID, Git head와 예상 데이터 버전을 확인한다. 파일만 고르면 데이터 버전을 유지한다. 파일과 기기 변경을 함께 고르면 `local.data.upload`의 `attach_files_to_pull_request`가 같은 요청 ID로 선택한 변경과 기록 증명을 함께 보낸다. 기기는 응답의 PR ID, head, 새 데이터 버전과 수락 목록을 확인한 뒤 해당 ID·버전만 정리하고 GitHub 번호를 포함한 응답을 보관한다.

DE-07의 기기 Schema 생성은 Table과 별도 대상 ID를 가진다. 미게시 Schema의 자식 Table을 선택하면 같은 등록·RDB·Issue에서 확인한 부모 ID와 버전을 함께 올린다. 부모만 올린 뒤 자식을 추가하면 서버가 이미 발행한 부모와의 결속을 해당 PR의 다음 버전에서 확인한다.

DE-07·DV-20의 기기 Table 삭제는 서버가 계산한 원본 표 OID·정의·데이터 해시, 열별 원래 값 또는 미보관 행 수를 SQLite에 기록한다. 같은 물리 표의 기기 행 편집을 하나의 트랜잭션에서 삭제 제안으로 대체하며 업로드 응답이 대기 중인 행은 보존한다. 새 표의 미게시 제안 취소는 해당 기기 변경을 Discard한다. 삭제와 그 History의 복원은 각각 선택 업로드와 별도 승인을 거친다.
기기 Runtime은 자신이 연 기기 설치 File 또는 같은 데스크톱 등록으로 인증한 기본 제공 Markdown File에서 `plugin.runLocalDocumentQuery`로 관찰한 본문·판·데이터 브랜치를 보낸다. 서버는 회원 세션, 설치·릴리스·기기 ID, 연결 URI, Issue의 프로젝트를 확인하고 반환 직전에도 화면과 권한을 다시 확인한다. 작업본은 요청 안에서만 재생하며 결과 캐시에 넣지 않는다. 지정 커밋은 원본 브랜치와 빈 작업 변경으로만 읽는다. Runtime은 답을 전달하기 전에 같은 등록의 문서와 SQLite 판을 다시 확인한다.

기본 제공 Markdown의 일반 `plugin.open` File은 부모가 실제 로그인 뒤 `bind.documentDevice`로 넘긴 키로 서버 `plugin.verifyView`의 원문 URI 읽기를 먼저 확인한다. 키는 해당 Runtime 수명 동안만 사용한다. 이전 세션이나 다른 등록에서는 로컬 본문과 기기 변경을 보내지 않는다.

두 File의 `local.plugin.runDocumentQuery`는 프레임에서 마지막으로 읽거나 저장한 etag를 받는다. 편집 중이면 동일 revision에서 `local.plugin.noteDocumentEdit`으로 받은 원문 SHA-256을 확인한다. 저장 ACK 뒤 같은 revision 또는 undo 후 더 높은 revision이 clean일 때는 digest를 생략하고 저장된 원문을 읽는다.

08 EV-05에서 기기 File의 공유 SQL은 선택 블록을 공통 컴파일러가 해석하며 실제 요청한 프로젝트 상대 경로만 읽는다. 같은 등록의 `local.files.read` 권한 검사와 Git 출처를 사용하고, 지정 커밋이면 SQL도 같은 커밋에서 읽는다. 서버에는 각 경로와 UTF-8 원문을 보내고, 응답을 내기 전에 부모 편집판과 각 참조 파일 판을 다시 확인한다.

Markdown File의 `Open in SQL editor`는 마지막으로 실행한 블록의 SQL·RDB·브랜치로 새 초안을 연다. 호스트가 File별로 실행 결과를 보관하고, 게스트는 메뉴를 누르면 블록 이름과 해당 결과의 토큰을 보낸다. 파일 출처나 접근 권한이 바뀌면 호스트가 토큰을 폐기한다. SQL은 사용자가 편집기에서 Run을 눌렀을 때 실행한다.

기본 제공 Markdown의 로컬 File은 새 데스크톱 세션을 발급한 인증 요청(첫 Owner, 초대 수락, 로그인)에 네이티브가 보낸 등록 지문을 사용한다. 서버는 지문을 세션에 한 번 기록하고 해당 세션에서 처음 연 File의 서명에 넣는다. Runtime은 원 URI와 기기 키로 `plugin.verifyView`의 `documentDevice`를 먼저 확인한 뒤에만 편집판과 기기 변경을 보낸다. 세션 갱신은 같은 결속을 유지하고 로그아웃은 결속을 삭제한다. 기존 등록은 재인증 뒤 새 File을 열어야 한다.

로컬 Markdown File의 드롭다운은 셸이 읽은 URI·etag·revision과 입력 ID, 선택한 검색어를 `local.plugin.listDocumentDropdownOptions`에 보낸다. 편집 중에는 같은 판의 digest로 확인한 원문을 쓴다. Runtime은 원문에 선언된 입력만 `plugin.listLocalDocumentDropdownOptions`로 요청한다. 서버는 기존 File의 등록·권한을 확인하고 게시 원글과 같은 옵션 계산을 현재 데이터 브랜치에서 실행한다. 작업본에 기기의 미반영 행을 포함하려면 RDB 참여가 필요하다. 고정판은 원본만 읽으므로 공개 RDB의 비참여 회원도 조회할 수 있다. Runtime은 결과를 내주기 전에 다시 권한과 문서·SQLite 판을 대조한다.

게시 원글의 드롭다운은 `docQuery.listDropdownOptions`에 스레드 ID와 입력 ID를 보낸다. 서버가 저장된 선언의 표·값 열·표시 열을 확인하고 같은 원글의 쿼리와 동일한 회원·RDB·데이터 브랜치에서 선택지를 읽는다. 서로 다른 값·표시 쌍을 표시값과 값 순서로 최대 1만 개 제공하며, 검색어는 이 목록의 표시값을 대소문자 구분 없이 찾는다. 셀 한도에서 잘린 값은 선택지로 보내지 않는다.

혼합 PR의 DR-09~11·DR-21 데이터 코멘트는 리뷰에 판·PK·셀 값과 순서를 저장하고, 개별 주소를 갖는 하위 스레드를 연결한다. 같은 원격 리뷰를 재수신해도 코멘트 UUID는 같다. 그 스레드의 답글은 RDB 범위를 계승하며 직접 읽기, 검색, 알림, `work_system.threads`가 모두 현재 독자의 권한을 적용한다. GitHub에는 기존 리뷰 본문과 데이터 코멘트 수·PR 링크가 전달되고, 데이터 코멘트와 답글은 앱의 해당 토론에 머문다. 타임라인의 `includeDataComments:true`는 현재 권한에 따라 코멘트와 Outdated 상태 또는 리뷰별 가림 개수를 돌려준다. 1700 이관은 구 서버의 일반·읽기 전용 시작을 차단한다. 구 판으로 돌아가려면 1700 적용 전 정지 백업을 복원한다.

DX-06·DX-08에서 서버는 시작 시점과 이후 매분 활성 외부 RDB를 확인한다. 여러 인스턴스가 같은 DB를 쓸 때 짧은 제품 트랜잭션에서 검사할 연결을 선점하고, 원격 관찰이 끝나면 그 검사와 등록 판이 아직 유효할 때만 결과를 기록한다. 상태가 바뀌면 같은 트랜잭션에서 RDB 독자에게 `rdb.updated({rdbId,status,can_write})`를 발행한다. 보관하면 상태는 `archived`이고 자동 확인에서 빠진다. 보이는 연결의 설정을 고쳐 다시 연결하면 같은 ID가 `available`로 돌아온다.

외부 PostgreSQL의 Owner는 등록의 owner_id에서, Admin과 Member는 RDB별 참여 기록에서 읽는다. 비공개 연결의 목록·열린 표·실시간 이벤트는 같은 워크스페이스에서 활동 중인 참여자만 볼 수 있다. rdb.leave와 rdb.removeMember는 같은 트랜잭션에서 참여를 끝내고 비공개 RDB를 떠난 회원에게 ID만 담은 rdb.accessRevoked를 발행한다. 공개 연결은 떠난 뒤에도 읽을 수 있다.

DX-10은 구성원 비활성화와 같은 트랜잭션에서 외부 RDB를 ID순으로 잠그고, 활성 Admin·Member 순으로 가장 먼저 참여한 사람에게 소유권을 넘긴다. 참여 시각이 같으면 구성원 ID 순이다. 기존 Owner는 Member로 남는다. 후보 없는 비공개 등록은 그대로 두며, 공개 등록은 Owner가 비활성인 동안 첫 참여자가 잠긴 등록에서 승계한다. 보관 여부와 저장 자격은 이 전이와 독립이다.

08 EN-05의 Show all은 `table.rows`에 `entityLink: {entity, entityId, key}`를 보낸다. 서버는 해당 독자와 브랜치에서 키 행과 대상 표의 연결을 확인한다. 한 연결의 열은 Entity 키 순서로 모두 일치해야 하며 여러 연결 가운데 하나라도 맞는 행을 한 번 센다. 일반 필터와 정렬·페이지를 이 결과에 적용한다. Entity나 키 행이 사라졌거나 대상 표에 유효한 연결이 없으면 `not_found`다. 커서는 조회한 Entity와 키 및 연결 그룹에 결속된다.
