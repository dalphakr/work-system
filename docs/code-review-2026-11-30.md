# 외부 코드 리뷰 판정 (2026-11-30)

외부 도구가 main 9dfbe545(운영 0.1.968)를 정적 분석해 보낸 코드 리뷰의 지적을 하나씩 확인한 결과다. 원문은 볼트 `docs/PM/외부 코드 리뷰 원문 (2026-11-30).md`에 있다. 수정을 반영할 때마다 이 문서의 조치와 PR 열을 갱신한다.

- 확인 기준: origin/main b1fdd424. 코드를 읽어서만 확인했고 실행하지 않았다. 행 번호는 이 커밋 기준이다.
- 명세: 볼트 `docs/v0.1`의 04(9-7, 9-8, 12, 13-10, 13-17)와 07(PA-01, PX-03, PX-06, PX-14, PB-11, PE-04).
- 심각도: 리뷰어의 등급을 따르지 않고 우리 배포 조건으로 다시 매겼다. 운영 서버가 인터넷에 열려 있고, 오픈소스로 공개할 예정이며, 구성원이 만든 플러그인이 서버와 기기에서 실행된다.
- 판정 합계(1~3절, 5~7절 103건): 사실 76, 사실 아님 18, 이미 고침 1, 명세가 정한 동작 8. 4절은 일부만 확인해 따로 적었다.

## 반영 묶음

| 묶음 | 시점 | 건수 |
|---|---|---|
| 가 | 흐름 3·4 인수보다 먼저 고친다 | 16 |
| 나 | 흐름 3·4 인수와 함께 고친다 | 26 |
| 다 | 흐름 4 인수 뒤에 한다. 지금은 계획만 적는다 | 29와 4절 8 |
| PM 결정 후 | 구성원이 보는 동작, 권한, 승인 절차가 바뀌어 PM 결정을 받은 뒤 한다 | 9 |

Agent 호출 판정(2.1-a~e, 2.1-g, 2.1-l)은 명령을 하나씩 막지 않고 서버가 Agent의 호출을 한 표로 판정하는 구조로 고친다. 명령마다 자동, 승인, 불가 가운데 하나를 정하고, 표에 없는 상태 변경 명령은 불가다. 로컬 프록시의 이름 목록이나 응답 형식에 기대지 않고 서버가 강제한다. 표의 값은 새 04 판이 오기 전까지 지금 04의 9-7과 9-8을 따른다.

## 판정 표

| ID | 지적 | 판정 | 근거 | 심각도 | 묶음 | 조치 | 담당 | PR |
|---|---|---|---|---|---|---|---|---|
| 2.1-a | Agent가 projects.issue.remove를 승인 없이 부름 | 사실 | protocol projects.ts:464 agentReadable, server issues.ts:586-608에 agentId 검사 없음. commands.ts:115는 delegatedActionName(agent-runs.ts:364, 4개)만 승인 경로로 보냄. 04 9-8은 삭제를 도구로 제공하지 않음 | 높음 | 가 | #1181에서 지금 04대로 닫았다. 새 04(11월 30일 15:20)의 9-7에서 승인으로 바뀌어 표 값을 옮긴다. | 서버 | #1181 |
| 2.1-b | projects.issue.ensureBranch로 GitHub 브랜치 생성 | 사실 | projects.ts:471 agentReadable, issues.ts:684-724 Agent 검사 없이 GitHub refs POST. 04 9-7 표에 없고 9-8이 Git 변경을 제외 | 보통 | 가 | #1181에서 닫았다. 새 04의 9-7 값으로 옮긴다. | 서버 | #1181 |
| 2.1-c | projects.pull.create로 공개 PR 생성 | 사실 | projects.ts:882 agentReadable, pulls.ts:1156-1340 Agent 검사 없이 GitHub PR POST와 공개 PR 글 작성. 04 9-7은 Private PR(pullRequest.createFromThread)만, 9-8은 공개 글 생성 불가. 반대로 projects.pull.createPrivate(projects.ts:854)는 agentReadable이 아니어서 명세가 허용한 Private PR은 Agent가 만들 수 없음 | 긴급 | 가 | #1181에서 닫고 createPrivate를 열었다. 새 04의 9-7에서 승인으로 옮긴다. | 서버 | #1181 |
| 2.1-d | projects.review.submit으로 리뷰 게시 | 사실 | projects.ts:986 agentReadable, pulls.ts:931-1030 submitReview는 privateComponents가 없으면 GitHub 리뷰를 게시하고 공개 글(postThread)을 만든다. Agent 경로에서는 항상 이 분기. 04 9-7은 Private 리뷰만 허용. review.savePrivate 등(projects.ts:628-659)은 agentReadable이 아님 | 긴급 | 가 | #1181에서 닫고 Private 리뷰 명령을 열었다. 새 04의 9-7에서 승인으로 옮긴다. | 서버 | #1181 |
| 2.1-e | projects.pull.requestReview로 리뷰어 지정 | 사실 | projects.ts:999 agentReadable, pulls.ts:1656-1684 Agent 검사 없이 GitHub requested_reviewers POST/DELETE. 04 9-7 표에 없음 | 보통 | 가 | #1181에서 닫았다. 새 04의 9-7 값으로 옮긴다. | 서버 | #1181 |
| 2.1-f | fileChannel.ensure를 승인 없이 실행 | 명세가 정한 동작 | 04 9-7의 06행 "fileChannel.ensure … Private 글을 만든다. 승인 없음" | 낮음 | 해당 없음 | 판정표에 자동으로 기록 | 서버 |  |
| 2.1-g | 로컬 프록시가 이슈 별칭 4개만 가로채고 projects_pull_change는 그대로 전달 | 사실 | run-mcp.ts:13-18. 다만 승인은 서버가 강제한다(actions.ts:254-270, 승인 기록 없으면 approval_required). 결과는 우회가 아니라 공개 PR의 Draft 변경에 승인 카드가 뜨지 않아 항상 거절되는 기능 결함 | 보통 | 가 | 서버 판정표의 "승인" 명령 목록을 로컬이 tools/list에서 받아 카드로 처리 | 로컬 | #1182 |
| 2.1-h | SSE 응답이면 tools/list 가공을 건너뜀 | 사실 아님 | 서버 MCP는 enableJsonResponse: true(mcp.ts:109-112)라 SSE를 보내지 않음. 가공을 건너뛰어도 승인은 서버가 강제(actions.ts:269) | 낮음 | 해당 없음 | 조치 없음. 판정표 도입 후 로컬 가공 의존을 없앰 | 로컬 |  |
| 2.1-i | actionAccess가 없으면 원본 위임 토큰을 하네스에 직접 전달 | 사실 | agents.ts:1504-1538. actionAccess는 기기 전송이 연결될 때 설정(runtime.ts:294). 서버가 승인을 강제하므로 권한 상승은 없지만, 이때 하네스 환경에는 인터넷에서 쓸 수 있는 서버 위임 토큰이 들어간다(2.1-j와 결합) | 보통 | 가 | actionAccess가 없으면 MCP 없이 실행하거나 실행을 보류 | 로컬 | #1180 |
| 2.1-j | Claude 실행에서 WORK_SYSTEM_RUN_TOKEN이 Bash 환경으로 넘어감 | 사실 | claude.ts:83-90 env에 토큰 주입, 셸 제외 설정 없음. codex.ts:141은 shell_environment_policy.exclude로 제외. Claude는 --permission-mode default(claude.ts:52-55)라 Bash는 구성원 허락을 거치지만 허락된 스크립트(테스트, 빌드)도 환경을 읽음. 2.1-i 상황이면 서버 위임 토큰이 외부로 유출 가능 | 높음 | 가 | 토큰을 env 대신 --mcp-config의 헤더 값으로 직접 넣거나 Claude settings의 env 제외를 적용, 로컬 프록시 토큰만 쓰게 강제 | 로컬 | #1179 |
| 2.1-k | Bearer wsrs_ 토큰이 principal·모델 검사를 건너뜀 | 명세가 정한 동작 | commands.ts:71-74 → result-sync.ts:227-290. pluginToolResult.create와 agentRun.update 두 명령만, 토큰 해시·실행·답글·카탈로그를 매번 재검사. 04 13-17의 종료 뒤 결과 동기화 자격 | 낮음 | 해당 없음 | 회귀 테스트 유지 | 서버 |  |
| 2.1-l | projects.pull.refresh가 Agent에게 열려 GitHub 조회와 DB 갱신·이벤트를 일으킴 | 사실 | projects.ts:903 agentReadable, pulls.ts:1401-1405. 04 9-7 표에 없음 | 낮음 | 가 | 판정표에서 자동(읽기 성격) 또는 불가로 명시 | 서버 | #1181 |
| 2.2-a | macOS sandbox-exec 프로필이 모든 TCP/UDP 아웃바운드 허용 | 명세가 정한 동작 | sandbox.ts:48. 07 PX-03 "네트워크는 제한하지 않는다". 그러나 PA-01로 구성원 누구나 서버 플러그인을 추가하고, 운영 Mac mini의 ngrok 인스펙터 127.0.0.1:4040이 응답한다(확인 시 /api/tunnels 200). 인스펙터는 지나간 요청의 헤더(세션 쿠키 포함)를 보관하므로 플러그인이 다른 구성원 세션을 읽을 수 있음. PX-03의 "서버 데이터와 자격 증명은 읽을 수 없다"와 충돌. DB는 scram 비밀번호(connection.ts:90-98)라 직접 접속은 막힘 | 긴급 | 가 | P-150 확정. 서버 플러그인의 루프백 접속을 막고(#1184), 12월 1일 터널을 한 번 다시 시작해 ngrok 인스펙터를 끈다. macOS 샌드박스는 링크로컬 주소 범위를 막지 못한다. 리눅스(OCI)에서 차단 네트워크를 지정하지 않으면 거절하는 기본값은 사용자 확인 전이다. | 서버 | #1184 |
| 2.2-b | node가 아니거나 macOS가 아니면 샌드박스 없이 실행 | 사실 아님 | sandbox.ts:116-147. sandbox-exec 조건이 안 맞으면 OCI 이미지와 실행기가 있어야 하고, 없으면 plugin_unavailable로 거절(fail closed) | 낮음 | 해당 없음 | 조치 없음 | 서버 |  |
| 2.2-c | OCI 실행에 --network=none이 없음 | 명세가 정한 동작 | sandbox.ts:157-186. PX-03이 네트워크를 제한하지 않음. 리눅스 배포에서는 기본 bridge로 호스트와 클라우드 메타데이터에 닿음 | 보통 | 가 | P-150. 리눅스(OCI)는 운영자가 지정한 차단 네트워크에서만 실행하고 미지정이면 거절한다(#1184). 이 기본값은 사용자 확인 전이다. | 서버 | #1184 |
| 2.2-d | 기기 플러그인 실행 허락이 [command, args] 해시만 서명 | 명세가 정한 동작 | device-tools.ts:154-162. 07 PX-14 "새 릴리스에서 mcp.json의 명령이나 인자가 바뀌면 다시 묻는다". cwd(bundle.server.cwd)와 env 키는 명세가 정하지 않음 | 보통 | 나 | P-147 확정. #1191에서 설치형 기기 플러그인(device-tools.ts)의 허락 서명에 cwd를 넣고 패키지 루트(!cwd)의 기존 [command, args] 허락을 승계·갱신했으며, #1208에서 화면 Allow 표시에 cwd를 연결했다. #1432에서 같은 원인인 개발 모드 플러그인(dev-widgets.ts)의 dev_agent_consent 서명·기존 루트 허락 승계·status.cwd 응답까지 맞췄다. env 키는 서명에서 제외한다. | 로컬 | #1191, #1208, #1432 |
| 2.3-a | 모델이 하나라도 있으면 member가 compatible·ollama·lmstudio Base URL 등록 | 명세가 정한 동작 | model.ts:386-388, 1010. 04 12-7 "구성원 누구나 API Key와 로컬 LLM으로 공용 모델을 등록", 12-3 "서버가 확인 요청을 보낸다" | 보통 | 나 | P-161이 P-148의 둘째 문장을 대체했다. 주소를 적는 공용 모델(Local LLM, OpenAI 호환 주소)도 구성원 누구나 등록하고 클라우드 메타데이터 주소만 막는다(apps/server/src/modules/account/model-provider.ts). #1232가 #1190의 주소형 공용 모델 역할 제한을 되돌렸다. 서버 기본 모델 지정(aiModel.setWorkspaceDefault, 코드 키 commands.setDefault)은 Owner·Admin만이다. 개인용 모델은 누구나. | 서버 | #1190, #1232 |
| 2.3-b | 모델 요청이 리다이렉트를 따라감 | 이미 고침 | model-provider.ts:62-68 redirect: "error" (리뷰 원문도 인정) | 낮음 | 해당 없음 | 조치 없음 | 서버 |  |
| 2.3-c | 모델 요청이 사설·루프백·메타데이터 주소를 막지 않음 | 사실 | model-provider.ts:59-75. 사설·루프백은 Local LLM 정상 사용(04 12-2 기본값 localhost). 응답은 상태 코드와 모델 목록만 돌려줘 정보 노출은 제한적이나 포트 탐색은 가능 | 보통 | 가 | 메타데이터 주소(169.254.169.254, fd00:ec2::254 등)만 차단. 사설 주소는 유지 | 서버 | #1183 |
| 2.3-d | GitHub App privateKey·clientSecret과 구성원 OAuth token·refreshToken 평문 저장 | 사실 | db schema projects.ts:181-190, 192-209, 404-416. github.ts:193-201은 갱신 토큰을 그대로 update. 같은 서버의 웹훅 비밀(github-webhook-secret.ts:40)과 모델 자격 증명(model.ts:433)은 sealed-value로 암호화. 07 PX-06은 원격 MCP 토큰을 암호화하도록 정함 | 높음 | 나 | #1269에서 sealed-value(sealed:v1: 접두어)로 봉인해 저장하고, 서버 시작 때 이전 평문 행을 한 트랜잭션으로 봉인한다. 접두어 없는 값은 평문으로 읽는다. 이전 릴리스로 내릴 때의 복호화 도구는 만들지 않았다. | 프로젝트 | #1269 |
| 2.3-e | auth.secret 하나를 AES 키와 여러 HMAC에 재사용 | 사실 | start.ts:43, sealed-value.ts:2-27, auth.ts:55, retry.ts:45, model.ts:74-81, 935. 일부 HMAC은 용도 접두어가 있음 | 낮음 | 나 | #1348에서 HKDF-SHA256으로 용도별 32바이트 키를 파생한다(sealed-value v2+AAD로 모델 자격 증명·GitHub 웹훅·GitHub 비밀을 분리하고, 초대·재시도 위임·결과 동기화·개인 구독 HMAC도 각 용도 키를 쓴다). 기존 암호문·초대 링크·재시도·개인 구독 키는 하위 호환으로 읽고, Better Auth 세션 쿠키는 기존 로그인 유지를 위해 auth.secret을 유지한다. | 서버 | #1348 |
| 2.3-f | 로그인 실패를 소켓 주소로 세서 프록시 뒤에서 한 주소로 묶임 | 사실 | public.ts:28-93(10회 실패 시 60초 차단, state.address 기준). start.ts:94-97 address = socket.remoteAddress. 외부 요청은 모두 ngrok 에이전트(127.0.0.1)에서 들어옴. X-Forwarded-For는 어디서도 읽지 않음 | 높음 | 가 | 공개 주소가 설정되고 피어가 루프백일 때만 X-Forwarded-For의 마지막 값을 쓰고, 계정 단위 제한을 함께 둠 | 서버 | #1183 |
| 2.3-g | setupCode 시도 제한 없음 | 사실 | public.ts:141-146, start.ts:46-50(36자 8자리, 약 2.8×10^12). 첫 설정 전에만 유효하고 루프백+localhost는 면제(auth.ts:149-157) | 낮음 | 가 | 2.3-f의 실패 제한을 같이 적용 | 서버 | #1183 |
| 2.4-a | ChartStyle이 config 키와 색을 style에 그대로 보간 | 사실 | chart.tsx:82-113. EvidenceChart는 색을 var(--chart-n)으로 고정하고 series.key만 보간(evidence-components.tsx:259-264). style 요소의 innerHTML은 RAWTEXT로 파싱돼 HTML 탈출은 안 되고 CSS 주입만 가능. apps에서 ChartContainer·EvidenceChart 사용처 없음 | 낮음 | 나 | #1275에서 key를 CSS 사용자 속성 이름 글자로 바꾸고 선언을 끝낼 수 있는 색을 버린다. | 셸 | #1275 |
| 2.4-b | highlighter가 in으로 언어를 찾아 prototype 키가 통과 | 사실 | highlighter.tsx:53-65, 79. constructor 등은 loadLanguage 오류로 그 코드 블록 표시 실패 | 낮음 | 나 | #1330에서 languages와 aliases 조회에 Object.hasOwn을 쓰고, 같은 원인의 data-diff·chart도 Object.hasOwn으로 고쳤다. | 편집기 | #1330 |
| 2.4-c | embedBind·embedClaim을 targetOrigin "*"로 전송 | 사실 | embed-widget.tsx:254, plugin-embed.html:13. 대상은 이미 고른 조상 창 객체이고 수신 측이 증명을 검사 | 낮음 | 나 | #1275에서 embedClaim·embedBind를 location.origin으로 보낸다. 불투명 출처 게스트로의 중계는 대상 출처를 지정할 수 없어 유지. | 셸 | #1275 |
| 2.4-d | work-system/navigate가 포커스·입력 확인 없이 실행 | 명세가 정한 동작 | bridge.ts:1816-1822는 그 프레임 내부 경로만 바꿈. 07 PE-04. PB-11의 입력·포커스 조건 목록에 navigate는 없음 | 낮음 | 해당 없음 | 조치 없음 | 셸 |  |
| 2.4-e | work-system/clipboard.write가 입력 확인 없이 최대 1MB 기록 | 사실 | bridge.ts:1834-1839. 07 272행은 블록 복사에 "호스트가 실제 입력으로 원래 파일의 위치를 확인"을 요구. 다른 쓰기 요청(1279, 1508 등)은 focused()를 확인 | 보통 | 나 | PM 결정. 블록 복사뿐 아니라 모든 클립보드 쓰기에 실제 입력 확인을 적용한다. #1275에서 실제 클릭·키 입력 1.5초와 포커스를 확인한다. | 셸 | #1275 |
| 2.4-f | run-privacy의 비밀 키 목록이 session-display보다 좁음 | 사실 | run-privacy.ts:3-6에 secret, token, passphrase, credential, otp 없음. session-display.ts:9에는 있음 | 보통 | 나 | secret-names.ts 한 목록을 run-privacy(키 전체 일치)와 session-display(연속 단어 일치)가 함께 쓴다. tokenUsage 같은 사용량 키는 남긴다. | 로컬 | #1251 |
| 2.4-g | 프로젝트 Agent 지시문에 전역 대화 캐시 경로를 넣음 | 명세가 정한 동작 | agents.ts:1580-1581, 2205-2206. 04 13-10 세션 캐시, 8절 Context 예시(495행 cache 속성). 캐시는 그 구성원이 볼 수 있는 대화만 담음 | 낮음 | 해당 없음 | 조치 없음 | 로컬 |  |
| 2.4-h | updates.rs가 window.eval에 snapshot을 보간 | 사실 아님 | updates.rs:116-119. snapshot은 serde_json::Value의 JSON 직렬화라 JS 식으로 안전하고 문자열 탈출 경로가 없음 | 낮음 | 해당 없음 | emit으로 바꾸는 정리만 | 배포 |  |
| 3.1-a | 명령 전체를 한 DB 트랜잭션으로 감싸고 풀은 max 8 | 사실 | commands.ts:132, connection.ts:117 | 보통 | 다 | 외부 호출 분리 계획만 판정 표에(다 묶음) | 서버 |  |
| 3.1-b | emit마다 workspaces.sequence 행을 UPDATE해 워크스페이스 단위 직렬화 | 사실 | context.ts:9-23 | 보통 | 다 | 다 묶음(이벤트 순번 구조) | 서버 |  |
| 3.1-c | 모델 등록·갱신이 workspaces FOR UPDATE를 잡고 외부 검증 요청 | 사실 | model.ts:209-214, 359→407, 464→521, 603. 요청 제한 30초(model-provider.ts:65) | 보통 | 다 | 검증을 잠금 밖에서 먼저 하고, 잠금 뒤 행이 바뀐 경우만 다시 검증 | 서버 | #1296 |
| 3.1-d | 서버 ChatGPT 로그인 완료가 잠금 안에서 Codex RPC | 사실 | logins.ts:274-300 | 낮음 | 다 | 계정·모델 목록 조회를 잠금 밖에서 하고, 잠금 뒤 홈이 바뀐 경우만 다시 조회 | 서버 | #1302 |
| 3.1-e | Context 요약이 savepoint 안에서 LLM을 부르고 예외를 null로 삼킴 | 사실 | summaries.ts:74-98, jobs.ts:47-79(채널마다 20초 기한). null은 04 8-10의 대체 동작에 쓰이나 DB 오류도 함께 숨김 | 보통 | 다 | 야간 작업은 계획·저장을 짧은 트랜잭션으로 나누고 저장 시 행 판을 비교. 예상 밖 예외는 이름·SQLSTATE 로그. 명령 경로는 그대로 | 서버 | #1300 |
| 3.1-f | 원격 플러그인 호출마다 새 MCP 세션과 tools/list | 사실 | remote.ts:132-154. 도구 목록 변경 감지(release_changed)에 쓰임 | 낮음 | 다 | 다 묶음 | 서버 |  |
| 3.1-g | 실행 캐시 키에 비결정적 IV가 든 encryptedEnv를 써서 캐시가 안 맞음 | 사실 아님 | remote.ts:120의 p.encryptedEnv는 DB에 저장된 암호문이라 같은 행에서는 값이 고정 | 낮음 | 해당 없음 | 조치 없음 | 서버 |  |
| 3.1-h | OAuth 토큰 갱신 뒤 명령이 실패하면 회전된 refresh_token이 롤백으로 사라짐 | 사실 | github.ts:172-203(FOR UPDATE 안에서 갱신 요청 후 같은 트랜잭션에 저장). 이후 단계가 throw하면 commands.ts:132 트랜잭션이 롤백되고 GitHub는 이미 옛 refresh token을 폐기 → 구성원이 GitHub를 다시 연결해야 함 | 높음 | 나 | #1261에서 만료 때만 CommandContext.commitNow의 별도 트랜잭션에서 잠그고 다시 확인한 뒤 갱신·저장한다. | 프로젝트 | #1261 |
| 3.1-i | installationToken을 캐시 없이 매번 발급 | 사실 | github.ts:152-162 | 낮음 | 다 | #1263에서 appId·installationId별로 expires_at 1분 전까지 메모리에 두고, 그 토큰으로 받은 401이면 버린다. | 프로젝트 | #1263 |
| 3.1-j | 여러 PR 병합 중 뒤 PR이 실패하면 앞 PR은 GitHub에서 병합되고 DB는 롤백 | 사실 | pulls.ts:714-727(mergeRemote 반복), commands.ts:132. 이후 동기화로 PR 상태는 따라오지만 Issue는 Completed가 안 되고, 클라이언트가 같은 확인값으로 다시 보내면 695-697에서 pull_request_changed | 보통 | 나 | #1253에서 확인한 head로 이미 병합된 PR은 같은 확인값의 재전송을 성공으로 받아 Issue 완료로 수렴시킨다. #1358은 이 완료가 병합한 PR을 요청 ID와 함께 외래 키 없는 표에 따로 커밋해 두고, 같은 구성원이 같은 요청 ID로 다시 보낼 때만 받아들인다. 재전송 전에 동기화가 그 PR을 merged로 바꿔도 받아들인다. GitHub에서 따로 병합한 PR이나 새 요청 ID는 03 ST-07대로 pull_request_changed다. | 프로젝트 | #1253, #1358 |
| 3.1-k | 글 작성·수정 트랜잭션 안에서 GitHub Git Trees API 호출 | 사실 | file-mention-records.ts:40-57(요청마다 installationToken 발급 포함) | 보통 | 다 | 트리 캐시 사용 | 대화 |  |
| 3.2-a | WebSocket 연결마다 450ms 주기로 트랜잭션 | 사실 | realtime.ts:58-136(새 이벤트가 없어도 세션·이벤트 조회) | 보통 | 다 | emit에서 pg_notify, 서버가 LISTEN으로 해당 워크스페이스 소켓만 깨움. 세션 만료 확인은 2초 주기로 남김 | 서버 | #1304 |
| 3.2-b | 데스크톱 host가 5초마다 me.get을 서버로 보냄 | 사실 | host.mjs:98-110, 443-458. upstream이 공개 주소면 실행 중인 데스크톱 하나가 시간당 720건을 외부 주소로 보냄. 실패하면 forget()으로 로컬 런타임을 내림 | 높음 | 가 | 주기 확인을 실시간 연결의 인증 실패 이벤트로 대체. ngrok 요청 한도 작업(PM 1번)에 포함 | 배포 | #1185 |
| 3.2-c | 백그라운드 워크스페이스마다 /ws를 열어 둠 | 사실 | registrations.mjs:146-149 | 낮음 | 다 | 배경 등록의 안 읽음 수를 실시간으로 갱신하는 연결이라 유지한다. 이벤트마다 보내던 me.get을 연결마다 한 번으로 줄였다. 서버 쪽은 3.2-a에서 줄인다 | 배포 | #1257 |
| 3.2-d | 미디어 스트림 96KB마다 새 트랜잭션으로 권한 재확인 | 사실 | media.ts:193-198, 266-269. 주석대로 권한 회수 즉시 차단을 위한 의도된 구조 | 낮음 | 다 | 받지 않는다. PM 결정으로 07 PB-15의 회수 즉시 끊음을 유지하고 96KB마다 확인하는 지금 구조를 둔다. | 서버 |  |
| 3.2-e | trackTransactions가 savepoint 롤백을 격리하지 않음 | 사실 아님 | packages/db/src/index.ts:6-7 주석대로 실패한 명령·savepoint 뒤에도 관측을 남기려는 의도 | 낮음 | 해당 없음 | 조치 없음 | 서버 |  |
| 3.2-f | finally의 observe 예외가 원래 오류를 덮음 | 사실 | index.ts:19-23. 성공한 트랜잭션도 observe 실패 시 실패로 응답 | 낮음 | 다 | observe 예외는 로그만. 실패한 observation 뒤의 observation도 실행 | 서버 | #1294 |
| 3.2-g | 부팅 마이그레이션이 파괴적 DDL을 정규식으로 막음 | 사실 | connection.ts:128-158. 의도된 안전장치 | 낮음 | 다 | 다 묶음(버전 관리 마이그레이션) | 서버 |  |
| 3.2-h | 업로드 시작마다 만료 첨부를 전역 DELETE | 사실 | attachments.ts:276-279 | 낮음 | 다 | 주기 작업으로 옮김 | 대화 |  |
| 4.1-a | workspace_id 타입이 테이블마다 uuid와 text로 섞여 테넌트 FK가 없음 | 사실 | account.ts·plugins.ts는 uuid, conversations.ts·projects.ts·github-webhooks.ts는 text. 쿼리에 ::text 캐스팅이 있음 | 보통 | 다 | 스키마 정리 계획에 포함. 기존 행 이전 설계 필요 | 서버 |  |
| 4.1-b | project_issues 등의 thread_id에 threads(id) FK가 없음 | 사실 | projects.ts:76, 243의 thread_id는 text 기본 키이고 threads를 참조하지 않음. 같은 파일 안의 참조(projectIssues.threadId)만 있음 | 낮음 | 다 | 고아 행 점검 쿼리부터 만들고 FK 추가는 이전 계획과 함께 | 서버 |  |
| 4.1-c | ON DELETE 정책이 테이블마다 다름 | 미확인 | 이번 확인 범위 밖 | 낮음 | 다 | 흐름 4 뒤 확인 | 서버 |  |
| 4.1-d | 플러그인 번들과 첨부를 Base64로 DB 컬럼에 저장, ws_model.workspace_default 부분 유니크 인덱스 없음, ws_event TTL 없음 | 미확인 | workspace_default는 account.ts:214의 boolean이고 uniqueIndex 선언이 같은 파일에 없음. 나머지는 이번 확인 범위 밖 | 낮음 | 다 | 흐름 4 뒤 확인 | 서버 |  |
| 4.2-a | threads.path에 GIN 인덱스가 없음 | 사실 | packages/db/src/schema 전체에 gin 인덱스가 없음. 유일한 using()은 file-comments.ts:52의 hash | 보통 | 다 | 실제 데이터에서 EXPLAIN으로 측정한 뒤 추가 | 서버 |  |
| 4.2-b | 전문 검색 인덱스(tsvector, pg_trgm)가 없음 | 사실 | 스키마에 tsvector와 pg_trgm 선언이 없음 | 보통 | 다 | 검색 구조 개선 계획에 포함 | 서버 |  |
| 4.2-c | ws_session, channel_members, 알림, agent_run 등의 조회 인덱스 누락 | 일부 사실 | account.ts에는 uniqueIndex만 있고 일반 index 선언이 없음. 나머지 테이블은 이번 확인 범위 밖 | 낮음 | 다 | 운영 DB의 pg_stat_statements로 느린 쿼리를 확인한 뒤 추가 | 서버 |  |
| 4.3 | 요약·미확인 집계, 실시간, 검색, 실행 로그의 N+1 쿼리 | 미확인 | 이번 확인 범위 밖 | 보통 | 다 | 흐름 4 뒤 측정 후 판단 | 서버 |  |
| 5.1-a | threadId가 null인 승인 요청이 남은 채 실행이 끊기면 이후 기동마다 로컬 런타임 초기화가 실패 | 사실 | apps/local/src/run-events.ts:200 expire()가 nativeThreadId를 z.string()으로 검증. append(run-events.ts:128)와 run-log.ts:16은 null 허용. issue-actions.ts:213-229 event()가 this.thread.sessionId를 기록하고 승인 요청은 issue-actions.ts:331. sessionId는 Claude init 처리 뒤(claude.ts:117-125 → agents.ts:1561), Codex는 agents.ts:2197에서야 채워지는데 IssueActions와 MCP 브리지는 그 전에 agents.ts:1512에서 생성. 재현 조건: MCP 도구 호출이 Claude stdout의 init 줄 처리보다 먼저 도착해 승인 요청이 기록되고, 실행이 끝나기 전에 앱이 꺼짐. 이후 private-store.ts:134-146 생성자의 복구 루프가 expire()에서 ZodError를 던짐. agents.ts:1366 finish()도 같은 트랜잭션에서 expire()를 불러 실행 종료 기록까지 실패 | 높음 | 가 | expire()의 nativeThreadId를 nullable로 받고, 이미 기록된 null 행을 기동 시 정리하는 회귀 테스트 추가 | 로컬 | #1177 |
| 5.1-b | 앞선 큐 Q1이 waiting이거나 edit·cancel 대기 중일 때 Q2가 먼저 claim됨 | 사실 아님 | Q1이 서버에 등록돼 있으면 서버 blocked()가 같은 스레드의 뒤 큐 claim을 waiting으로 막음(apps/server/src/modules/agent-runs/queue.ts:179-192, 218-219). 로컬은 waiting 응답에서 claim op만 지움(apps/local/src/run-queue.ts:326-333) | 낮음 | 해당 없음 | 없음 | 로컬 |  |
| 5.1-c | 같은 경로 중 Q1의 enqueue가 서버에 아직 없을 때(부모 동기화 대기) Q2가 먼저 실행될 수 있음 | 사실 | apps/local/src/run-queue.ts:201-254의 flush가 부모 동기화 대기인 Q1을 continue로 건너뛰고, 서버 blocked()는 등록 전인 Q1을 알 수 없음 | 보통 | 나 | #1193에서 고쳤다. run-queue.ts:214 heldThreads가 건너뛴 앞선 큐의 스레드를 기억해 같은 스레드의 뒤 큐 claim을 멈춘다. | 로컬 | #1193 |
| 5.1-d | reply 준비 중 비동기 단계 때문에 같은 스레드에 실행이 둘 생길 수 있음 | 사실 | apps/local/src/agents.ts:823에서 active.has를 검사한 뒤 await this.toolOffer() 등을 거쳐 startRun의 active.set(agents.ts:1434)까지 다시 검사하지 않음. 재검사는 direct 경로(agents.ts:955)뿐. reply 두 번, 또는 reply와 startQueued(agents.ts:1453)가 겹치면 발생 | 보통 | 나 | #1193에서 고쳤다. agents.ts:925-932가 startRun 직전 트랜잭션 안에서 active.has를 다시 확인해 앞선 await 동안 생긴 두 번째 실행을 409로 거절한다. | 로컬 | #1193 |
| 5.1-e | steer가 harness_error 외 예외에서 sending으로 영구 고착 | 사실 | apps/local/src/run-steer.ts:87-105는 harness_error만 refused로 바꿈. 같은 promptId 재전송은 영구히 steer_unconfirmed 409(run-steer.ts:57-61). 기동 정리 없음. 확인 경로는 Codex userMessage의 clientId뿐(agents.ts:1856). 명세 04(304행)는 같은 프롬프트 ID의 중복 전송을 막으라고 정하므로 접수 미상 상태 보존 자체는 의도. 실행은 막히지 않으며 웹은 steer_unavailable만 처리(apps/web/src/features/conversations/composer.tsx:700-710) | 낮음 | 나 | PM 가안. 실행이 끝날 때까지 접수 확인이 없으면 대기 프롬프트 목록으로 되돌리고 Not delivered로 표시한다. 자동으로 다시 보내지 않는다. | 로컬 |  |
| 5.1-f | 이벤트 100개 초과 실행의 재시도가 409 sync_pending으로 막힘 | 사실 아님 | apps/local/src/sync.ts:316-333이 flushOnce마다 delivery.ready()를 돌고 진전이 있으면 delay 0으로 이어 처리. run-retry.ts:122-139는 before.done이 0이 아니게 될 때를 기다림. sync_pending은 run-delivery.ts:88-99(done=0, bound=1)와 sync.ts:140-145(503)에서 나며 원인이 다름 | 낮음 | 해당 없음 | 없음 | 로컬 |  |
| 5.1-g | 배치마다 seq 1부터 전체 이벤트를 재파싱(O(N²)) | 사실 | apps/local/src/run-delivery.ts:341이 매번 seq 1부터 log.apply | 보통 | 나 | #1193에서 고쳤다. run-delivery.ts:43 projections가 실행별 투영과 seq 커서를 보존하고 308-314에서 이어서 적용한다. | 로컬 | #1193 |
| 5.1-h | 프로토콜 상한 절삭 누락으로 긴 답변의 실행 전달이 영구 거절 | 사실 | workLog 항목은 packages/protocol/src/agent-run-projection.ts:124 projectRunLog가 자르지만 답변 body는 로컬에서 자르지 않음(apps/local/src/agents.ts:1481 displayAnswer). agentRun.update body 상한 100000(packages/protocol/src/agent-runs.ts:537). 넘으면 c.update.input.parse가 ZodError를 내고 apps/local/src/sync.ts:344-349가 "This run exceeds the server contract."로 그 실행을 영구 거절. 256 KiB unknown detail(agent-runs.ts:47-52)을 projection이 지키는지는 확인하지 않음 | 높음 | 나 | PM 가안. 답글 본문은 서버 상한까지 올리고 끝에 "This reply was shortened. Open it on {기기 이름} to read all of it." 한 줄을 붙인다. 원문은 실행한 기기에 남기고 작업 기록은 그대로 올린다. | 로컬 |  |
| 5.2-a | plugin-assets.sqlite에 WAL, busy_timeout, 0600 권한이 없음 | 사실 | apps/local/src/plugins/asset-journal.ts:26-44는 foreign_keys=ON과 secure_delete만 설정 | 낮음 | 나 | asset-journal의 assetDatabase가 WAL, busy_timeout 3000ms, 0600으로 연다. | 로컬 | #1245 |
| 5.2-b | images.op에 ON DELETE CASCADE가 없어 고아 행 발생 | 사실 아님 | operations 행을 지우는 코드가 없고 images는 명시적으로 지움(asset-journal.ts:84, 200, apps/local/src/plugins/document-assets.ts:64) | 낮음 | 해당 없음 | 없음 | 로컬 |  |
| 5.2-c | private-store에 foreign_keys=ON, synchronous=NORMAL이 없음 | 사실 아님 | apps/local/src/private-store.ts:113-115에 WAL, busy_timeout=3000, 0600이 이미 있음. REFERENCES가 없어 foreign_keys는 무관. WAL의 기본 synchronous FULL은 결함이 아님 | 낮음 | 해당 없음 | 없음 | 로컬 |  |
| 5.2-d | registration lease와 workingCopyLock이 busy_timeout 없이 즉시 실패 | 사실 아님 | 둘 다 즉시 충돌 판정을 의도한 잠금. apps/local/src/registration-work.ts:55 lease는 busy_timeout=0, apps/local/src/plugins/file-transaction.ts:177-189는 conflict 반환 | 낮음 | 해당 없음 | 없음 | 로컬 |  |
| 5.2-e | registration-work의 작업 트랜잭션이 busy_timeout 없이 BEGIN | 사실 | apps/local/src/registration-work.ts:162 | 낮음 | 나 | 작업 트랜잭션 연결에 busy_timeout 3000ms를 건다. 등록 잠금의 busy_timeout=0은 즉시 실패가 의도라 유지한다. | 로컬 | #1245 |
| 5.2-f | ROLLBACK이 활성 트랜잭션을 확인하지 않아 원 오류를 가릴 수 있음 | 사실 | apps/local/src/private-store.ts:150-158, asset-journal.ts:45-55, run-delivery.ts:59, 162, 595 | 낮음 | 나 | private-store, asset-journal atomic, run-delivery 세 곳이 isTransaction일 때만 ROLLBACK하고 원 오류를 다시 던진다. | 로컬 | #1245 |
| 5.2-g | writeAssets가 409나 일시 오류에서도 준비된 이미지 BLOB을 폐기 | 사실 | apps/local/src/plugins/document-assets.ts:374-378 catch가 오류 종류와 무관하게 ids 전부를 discard. 뷰어가 바이트를 다시 보내는지는 확인하지 않음 | 보통 | 나 | 4xx(401·408·429 제외) 거절에서만 준비 이미지를 버리고 일시 오류는 보존, 재시도 테스트 추가 | 로컬 | #1282 |
| 5.2-h | document-image가 잠금 없이 경로 확인 뒤 link해 TOCTOU | 사실 | apps/local/src/document-image.ts:180-242 | 낮음 | 나 | 작업본 잠금 안에서 문서 경로 재확인·폴더 확인·link 수행 | 로컬 | #1282 |
| 5.2-i | replaceFiles 롤백 루프 중 하나가 실패하면 나머지 복구와 임시 파일 정리가 중단 | 사실 | apps/local/src/plugins/file-transaction.ts:334-366 롤백 루프의 await에 try가 없음 | 보통 | 나 | 롤백을 항목별로 끝까지 수행하고 실패를 원래 오류와 묶어 보고, 임시 파일 정리도 항목별로 계속 | 로컬 | #1282 |
| 5.2-j | CODEX_HOME을 realpath로 정규화하지 않아 정상 이미지를 거부할 수 있음 | 사실 | apps/local/src/agent-attachments.ts:96-105 cwd만 realpath | 낮음 | 나 | 생성 이미지 폴더를 realpath로 정규화한 뒤 비교 | 로컬 | #1282 |
| 5.2-k | 전역 pending 큐가 git clone과 파일 조작을 한 줄로 직렬화 | 사실 | apps/local/src/runtime.ts:523-585 this.pending | 보통 | 다 | 복제 전송은 별도 대기열(Projects.cloneFolder), 폴더 등록만 공용 대기열에서 실행. 복제 중 다른 명령 완료 테스트 추가 | 로컬 | #1290 |
| 5.2-l | host.mjs의 1:1 매칭 가정과 main.ts의 비직렬 처리 불일치 | 사실 아님 | apps/desktop/native/host.mjs:429-441의 pending 체인이 요청을 직렬화 | 낮음 | 해당 없음 | 없음 | 배포 |  |
| 5.2-m | 업데이트 재시작이 Host 정리를 기다리지 않아 새 앱과 .leases 잠금 경합 | 사실 | apps/desktop/src-tauri/src/updates.rs:455-457 request_restart와 exit. Host::drop은 main.rs:725-733, host.rs:192-203(최대 300ms 대기 뒤 kill). .leases는 busy_timeout=0. 정적 확인이며 Tauri 종료 순서는 실행으로 검증하지 않음 | 보통 | 나 | 재시작·종료 직전에 host를 세션에서 빼고 최대 6초 종료를 기다린다. host는 sidecar가 끝난 뒤 종료한다. 서명 앱 갱신 인수는 다음 후보 | 배포 | #1254 |
| 5.2-n | Claude 파싱·세션 오류 시 proc 미종료 | 사실 아님 | actions.finish를 거쳐 apps/local/src/agents.ts:1384-1389 a.stop()이 claude.ts:292-297에서 kill | 낮음 | 해당 없음 | 없음 | 로컬 |  |
| 5.2-o | device-tools의 void this.stop 미대기 | 사실 | apps/local/src/plugins/device-tools.ts:66 | 낮음 | 나 | 종료 실패를 sidecar 로그에 남기고 나머지 플러그인 종료 계속 | 로컬 | #1287 |
| 5.2-p | Codex.close 등이 프로세스 그룹 SIGKILL로 올리지 않음 | 사실 | apps/local/src/codex.ts:268-271 SIGTERM만 보냄 | 낮음 | 나 | 하네스를 자기 프로세스 그룹으로 시작하고 닫을 때 SIGTERM 뒤 2초 후 그룹 SIGKILL | 로컬 | #1287 |
| 5.2-q | 스킬 링크만 보낼 때 컨텍스트·프로젝트 디렉터리 프리픽스 탈락 | 사실 | apps/local/src/prompt-skills.ts:147-167(Claude), 128-132(Codex). agents.ts:1579-1580에서 붙인 프리픽스가 빠짐 | 보통 | 나 | 스킬만 있는 프롬프트에도 문맥 머리말 적용(Codex text+skill, Claude /스킬 머리말) | 로컬 | #1287 |
| 5.2-r | edit-resend에서 aiModelId 누락 | 사실 | apps/local/src/edit-resend.ts:8-19, agents.ts:610-627 입력에 aiModelId 없음. connectionId가 있어 agents.ts:857-862의 이전 실행 승계도 적용되지 않음. 공용 모델 바인딩과 사용량 기록이 빠짐 | 보통 | 나 | 모델이 같을 때 원 실행의 aiModelId 승계 | 로컬 | #1287 |
| 5.2-s | dev 툴 이름 접두사 불일치로 dev 툴 호출 404 | 사실 아님 | MCP tools/call 이름에는 mcp__ 접두사가 없음(apps/local/src/run-mcp.ts:151-175). isDevName의 접두사 제거는 알림 항목용 | 낮음 | 해당 없음 | 없음 | 로컬 |  |
| 5.2-t | custom-file에 check-ignore와 255바이트 파일명 검사가 없음 | 사실 | apps/local/src/plugins/custom-file.ts:50-178. apps/local/src/file-operations.ts에는 둘 다 있음. ignore된 폴더에 만든 파일은 트리(06 FS-07)에 보이지 않음 | 낮음 | 나 | P-149·P-158·PD-68. #1333에서 커스텀 파일 생성의 255바이트 검사("Name is too long."), `local.files.checkIgnored`, `NewCustomFileDialog`의 Git 무시 폴더 안내("This folder is ignored by Git. The file won't appear in pull requests.")와 웹 연결을 반영했다. #1433에서 `local.files.checkIgnored`에 `--no-index`와 scoped 프로젝트 루트 검사를 넣어 추적 파일이 든 무시 폴더도 안내되게 하고, `custom-file.ts`·`file-operations.ts`가 `assertPathNamesWithinLimit`를 공유하며, `custom-file-dialog.tsx`가 트리에 없는 무시 초기 폴더를 `folders`에 유지하도록 보완했다. 디자인 보강은 #1367. | 로컬 | #1333, #1433 |
| 6-a | plugin-changed 이벤트에 발행자가 없어 History 재검사와 앱 선택 메뉴 닫기가 동작하지 않음 | 사실 | 발행은 "work-system:plugin-access-changed"뿐(apps/web/src/session.ts:141-156, apps/web/src/features/plugins/view-access.ts:7). "work-system:plugin-changed" 구독은 apps/web/src/use-history-permissions.ts:28, apps/web/src/features/plugins/catalog-data.ts:53-55, apps/web/src/features/plugins/app-picker.tsx:187 세 곳 | 보통 | 가 | session.ts에서 plugin.changed 수신 시 plugin-changed를 detail과 함께 발행 | 셸 | #1186 |
| 6-b | 같은 원인으로 카탈로그 무효화도 동작하지 않음 | 사실 아님 | apps/web/src/session.ts:157-160이 plugin 쿼리를 직접 무효화 | 낮음 | 해당 없음 | 없음 | 셸 |  |
| 6-c | workspace keydown effect에 의존성 배열이 없어 매 렌더 리스너 교체 | 사실 | apps/web/src/workspace.tsx:556-661 | 낮음 | 다 | #1280에서 useEffectEvent로 최신 값을 읽고 한 번만 등록한다. | 셸 | #1280 |
| 6-d | 스크롤마다 상태 갱신과 전체 레이아웃 직렬화 | 사실 | 스크롤마다 edit()로 재렌더(apps/web/src/frame.tsx:454-480). 저장은 workspace.tsx:375-381에서 100ms 디바운스, serialize는 apps/web/src/layout.ts:257 structuredClone. 직렬화가 매 스크롤마다 도는 것은 아님 | 낮음 | 다 | #1280에서 스크롤 위치를 ref에 두고 200ms 멈춘 뒤나 기록을 떠날 때 반영한다. | 셸 | #1280 |
| 6-e | 분할 리사이즈에 span 0 이하 방어가 없음 | 사실 | apps/web/src/workspace.tsx:1294-1305. span 0은 0.5로 고정되지만 음수 span은 처리하지 않음 | 낮음 | 다 | #1280에서 span이 0 이하이면 무시한다. | 셸 | #1280 |
| 6-f | complete-issue effect가 매 렌더 재실행되고 pulls가 비어도 pullId "" 조회 | 사실 | apps/web/src/features/projects/complete-issue.tsx:53-77. effect는 조기 반환하지만 매 렌더 실행. 45-52행의 1초 merging 조회는 프로젝트 담당이 주기 조회 수정에서 처리 중 | 낮음 | 다 | pulls가 비면 enabled false, 의존성 안정화 | 프로젝트 | 1초 merging 조회는 #1185 |
| 6-g | timeline markRead effect가 불안정한 p에 의존 | 사실 아님 | apps/web/src/features/conversations/timeline.tsx:800-834. 재실행돼도 ref로 중복 호출을 막음 | 낮음 | 해당 없음 | 없음 | 대화 |  |
| 6-h | projects/live.ts가 4401 인증 만료에도 무한 재연결 | 사실 | apps/web/src/features/projects/live.ts:71-76 close code를 보지 않고 최대 15초 간격 재연결. 외부 주소 요청 수에도 더해짐 | 보통 | 나 | #1250에서 4401이면 재연결을 멈추고 work-system:unauthenticated로 세션 만료 처리에 넘긴다. | 프로젝트 | #1250 |
| 6-i | conversations WebSocket이 메시지 종류와 무관하게 전체 쿼리 트리를 무효화 | 사실 | apps/web/src/features/conversations/data.ts:110-131 모든 메시지에서 key(p) 전체를 32ms 디바운스로 무효화 | 보통 | 다 | 이벤트 종류별로 해당 쿼리만 무효화 | 대화 |  |
| 6-j | conversations WebSocket 종료 시 핸들러 미해제 | 사실 아님 | apps/web/src/features/conversations/data.ts:143-151에서 해제 | 낮음 | 해당 없음 | 없음 | 대화 |  |
| 6-k | Markdown 뷰어 show()의 파일 전환 경합 | 사실 | plugins/markdown/viewer.tsx:161-260. 184행 await flush 뒤 세대 토큰이 없어, 빠르게 전환하면 앞선 호출의 sync.load()가 dispose된 sync에서 돌 수 있음 | 보통 | 나 | #1330에서 fileTransition으로 호출마다 세대 번호를 두고 await flush 뒤 최신이 아니면 중단한다. | 편집기 | #1330 |
| 6-l | 이미지 링크에서 Apply 활성 조건과 적용 조건 불일치 | 사실 | packages/editor/src/markdown-editor.tsx applyLink(1050-1056)는 safeUrl(value, kind==="image"), Apply disabled(1337)는 safeUrl(value). packages/markdown/src/syntax.ts:286-305 safeUrl은 image일 때 mailto를 거부. 이미지에 mailto를 넣으면 버튼은 켜지고 눌러도 반응 없음 | 낮음 | 나 | #1330에서 applyLink와 Apply disabled가 같은 canApplyLinkInput(safeUrl의 image 인자 포함)을 쓰도록 맞췄다. | 편집기 | #1330 |
| 6-m | editorProps 콜백이 초기 editor 변수를 캡처 | 사실 아님 | packages/editor/src/markdown-editor.tsx:566 useEditor는 deps 없이 호출. @tiptap/react 3.35 EditorInstanceManager.onRender가 deps 길이 0이면 compareOptions로 매 렌더 새 editorProps를 감지해 setOptions. 생성 직후 첫 프레임은 editor가 null이지만 콜백이 editor 확인 뒤 false를 반환 | 낮음 | 해당 없음 | 없음 | 편집기 |  |
| 6-n | localStorage.setItem 예외 미처리 | 사실 | apps/web/src/features/conversations/composer.tsx:164, 478, 954, apps/web/src/features/projects/pull-composer.tsx:150, apps/web/src/features/local/files-sidebar.tsx:137, 185, 333 | 낮음 | 다 | #1423에서 apps/web/src/storage.ts 공용 함수(readStorage·readStorageJson·writeStorage·removeStorage)로 apps/web/src의 localStorage·sessionStorage 읽기·쓰기·삭제와 JSON.parse 예외를 삼키고 메모리 상태로 계속 동작하게 고쳤다. | 대화 | #1423 |
| 6-o | timeline과 data-grid에 가상 스크롤이 없고 선택 확인이 O(N×M) | 사실 | timeline.tsx에 가상화 없음. packages/ui/src/patterns/structured-data/data-grid.tsx:252, 333 selectedRowKeys.includes. 가상화는 file-tree에만 있음 | 낮음 | 다 | 흐름 4 뒤 측정 후 판단. 선택은 Set으로 | 대화 |  |
| 6-p | visible-replies가 스크롤·리사이즈마다 getBoundingClientRect로 강제 리플로우 | 사실 | apps/web/src/features/conversations/visible-replies.ts:25-50 측정, 62-65 scroll·resize·focus 등록 | 낮음 | 다 | IntersectionObserver로 교체 검토 | 대화 |  |
| 7-a | 1,000줄 이상 거대 파일 | 사실 | 줄 수가 리뷰와 일치: apps/web/src/features/plugins/view.tsx 2494, apps/local/src/agents.ts 2270, timeline.tsx 2142, apps/web/src/features/plugins/bridge.ts 1959, apps/server/src/modules/projects/pulls.ts 1750, apps/server/src/modules/account/model.ts 1334, apps/server/src/modules/plugins/bridge.ts 1244 | 낮음 | 다 | 흐름 4 인수 뒤 분해 계획만 기록. #1284에서 아래 7-a~c 계획 절에 적었다. | 셸 | #1284 |
| 7-b | 플러그인 권한·브리지 로직이 서버·로컬·웹 세 곳에 분산 | 사실 | apps/server/src/modules/plugins/bridge.ts, apps/web/src/features/plugins/bridge.ts, apps/local/src/plugins | 낮음 | 다 | 권한 판정 규칙을 protocol 공용 모듈로 모으는 계획만 기록. #1284에서 아래 7-a~c 계획 절에 적었다. | 셸 | #1284 |
| 7-c | 웹의 중복 구현(WebSocket 루프 4개, 하이라이터 2종, PDF 보기 2종) | 사실 | new WebSocket이 apps/web/src/session.ts, features/account/live.ts, features/projects/live.ts, features/conversations/data.ts 네 곳. shiki(packages/ui/src/lib/highlighter.tsx)와 lowlight(packages/markdown/src/highlight.ts). apps/web/src/features/local/pdf-preview.tsx(builtin-media.tsx에서 사용)와 plugins/pdf/viewer.tsx. 파일 아이콘 로더 중복은 이번에 확인하지 않음 | 낮음 | 다 | pdf-preview는 P-121 내장 보기 제거 릴리스에서 정리, 나머지는 계획만 기록. #1284에서 아래 7-a~c 계획 절에 적었다. | 셸 | #1284 |
| 7-d | PersonalModels가 키체인 저장만 하고 실행기에 연결되지 않음 | 사실 | apps/local/src/models/personal.ts:149-207은 connect, save, remove, catalog만 처리하고 저장한 자격 증명은 catalog에서만 읽음. apps/local/src/agents.ts와 하네스에는 keychain이나 API Key를 읽는 경로가 없음. 명세 04(695, 697행)는 개인용 모델과 등록 기기의 공용 모델 Key를 로컬 Agent에 쓰도록 정함 | 보통 | PM 결정 후 | 모델 조합을 사용자와 정할 때 함께 정한다. 그 전에는 지금대로 둔다. | 로컬 |  |
| 7-e | 서버 test 스크립트가 1개만 실행하고 나머지 23개 테스트 파일은 어디서도 실행되지 않음 | 사실 | apps/server/package.json test는 test/account.integration.mjs 하나, check는 tsc와 biome뿐. tests/e2e/run.sh는 Playwright만 실행. 서버 테스트 파일 24개 중 빠진 23개는 아래 목록. plugin.integration.mjs는 3497줄이고 샌드박스 환경 변수 노출과 읽기·쓰기 거부를 검사하므로 빠진 상태로는 플러그인 격리 회귀를 놓침 | 높음 | 가 | test를 두 경로의 glob으로 바꾸고 실패하는 테스트는 목록으로 남김. darwin 외 skip(plugin.integration.mjs:197)과 PG 필요 여부를 함께 정리 | 서버 | #1187 |
| 7-f | protocol에 test가 없고 db, plugin-runtime의 check가 test를 빼먹음 | 사실 | packages/protocol/package.json에 test 없음. packages/db, packages/plugin-runtime은 test 스크립트는 있으나 check에 포함되지 않음. 루트 pnpm test(재귀)로는 실행됨 | 낮음 | 다 | db, plugin-runtime의 check에 test 포함. protocol은 테스트가 없어 그대로 | 서버 | #1295 |
| 7-g | apps/desktop의 check가 test를 빼먹음 | 사실 아님 | apps/desktop/package.json check 끝에 node --test --test-concurrency=1 test/*.mjs 포함 | 낮음 | 해당 없음 | 없음 | 배포 |  |
| 7-h | .github 워크플로가 없음 | 사실 | origin/main에 .github 디렉터리 없음 | 보통 | 다 | .github/workflows/check.yml을 추가했다. macos-latest·Node 22.18에서 frozen install 뒤 각 패키지 check를 정렬 없이 돈다(packages/ui와 packages/editor가 서로 의존해 루트 pnpm check는 ERR_PNPM_TASK_CYCLE). apps/local의 플러그인 격리·이미지 해석 테스트가 macOS 도구를 써서 Ubuntu에서는 실패한다. 저장소가 비공개인 동안은 수동 실행만 하고, 수동 실행 46463313470이 통과했다 | 배포 | #1256, #1272 |
| 7-i | 단일 macOS LaunchAgent 호스트, APFS 복제, ngrok 감지에 의존한 배포 | 사실 | ops/service.py:392 /bin/cp -cRp. 현재 Mac mini 자체 호스팅 운영 방식 그대로 | 낮음 | 다 | 계획만 기록한다. 흐름 4 인수 뒤 공개 배포 문서에 LaunchAgent 없이 서버 릴리스를 실행하는 경로(릴리스 디렉터리, 데이터 디렉터리, WORK_SYSTEM_PUBLIC_URL)를 적고, service.py의 데이터 복제는 APFS가 아니면 일반 복사로 하며, 공개 주소는 ngrok 4040 감지 대신 설정값으로도 받게 한다. 지금 Mac mini 운영 방식은 그대로 둔다 | 배포 | #1272 |

## 7-e 실행되지 않는 서버 테스트

`apps/server/package.json`의 test는 `test/account.integration.mjs` 하나만 실행한다. 나머지 23개는 다음과 같다. 연결할 때 실패하는 테스트는 이 목록에 결과를 적는다.

- apps/server/test/github-manifest.integration.mjs
- apps/server/test/github-webhook.integration.mjs
- apps/server/test/model-stream.integration.mjs
- apps/server/test/public-pull-marker.test.mjs
- apps/server/test/search.integration.mjs
- apps/server/src/modules/context/context.integration.mjs
- apps/server/src/modules/conversations/attachments.integration.mjs
- apps/server/src/modules/conversations/folder-main.integration.mjs
- apps/server/src/modules/conversations/github-replies.integration.mjs
- apps/server/src/modules/conversations/plugin-origin.integration.mjs
- apps/server/src/modules/conversations/publication.integration.mjs
- apps/server/src/modules/conversations/reply-order.integration.mjs
- apps/server/src/modules/conversations/sharing.integration.mjs
- apps/server/src/modules/conversations/unread.integration.mjs
- apps/server/src/modules/file-comments/postgres.test.mjs
- apps/server/src/modules/plugins/plugin.integration.mjs
- apps/server/src/modules/projects/issue-generation-sources.integration.mjs
- apps/server/src/modules/projects/pull-binary-blobs.test.mjs
- apps/server/src/modules/projects/repository-access-events.integration.mjs
- apps/server/src/modules/projects/sync.test.mjs
- apps/server/src/modules/projects/thread-link-counts.integration.mjs
- apps/server/src/modules/projects/webhook-polling.integration.mjs
- apps/server/src/modules/projects/webhook-sync.integration.mjs

### 연결 결과 (2026-11-30)

`apps/server`의 test는 `test/*.integration.mjs`, `test/*.test.mjs`, `src/**/*.integration.mjs`, `src/**/*.test.mjs`를 순서대로 하나씩 실행하고, check는 tsc와 biome 뒤에 test를 실행한다. `*.fixture.mjs`는 통합 테스트가 불러 쓰는 파일이라 직접 실행하지 않는다. Node 22.18, macOS에서 24개 파일, 하위 테스트 60개가 약 2분에 통과했다.

- PostgreSQL: model-stream, public-pull-marker, pull-binary-blobs, sync를 뺀 20개 파일이 `openDatabase(dir)`로 embedded-postgres를 띄운다. 외부 DATABASE_URL은 필요 없다.
- 플랫폼: plugin.integration.mjs:197의 실제 샌드박스 검사는 macOS이거나 `WORK_SYSTEM_PLUGIN_IMAGE`가 있을 때만 돈다. 그 밖의 환경에서는 skip으로 보고된다.
- public-pull-marker.test.mjs: 실패 2건. #995가 `readPublicPullMarker` 결과에 `fileReceipt`를 더했는데 기대값이 그 전 모양이었다. 제품 코드는 그대로 두고 기대값에 `fileReceipt: undefined`를 더했다.
- webhook-polling.integration.mjs: 실패 1건. 서명 push 전달이 204 대신 502(github_error, GitHub returned HTTP 404)를 받는다. push 동기화가 이후 `/repos/{repo}/git/commits/{sha}`를 읽게 됐는데 이 테스트의 GitHub 대역에 그 경로가 없다. 대역 보완은 프로젝트 담당 몫이라 `--test-skip-pattern`으로 이 테스트만 빼 두었다. 보완 뒤 패턴을 지운다.

## 7-a~c 계획 (셸)

흐름 4 인수 뒤에 한다. 지금은 순서와 경계만 적는다. 줄 수와 위치는 origin/main 61dbb853 기준이다.

### 7-a 거대 파일 분해

- 원칙: 동작을 바꾸지 않고 함수와 컴포넌트를 옮기기만 하는 PR로 나눈다. 한 PR에 한 파일만 다루고, 옮긴 뒤 기존 check와 테스트를 그대로 통과시킨다. 같은 파일을 고치는 다른 PR이 열려 있으면 그 PR이 병합된 뒤에 한다.
- apps/web/src/features/plugins/bridge.ts(2017줄): `handle(...)` 등록을 요청 묶음별 모듈로 나눈다. 열기와 메뉴(work-system/open, contextMenu, navigate), 댓글(comments.*), 피커, 파일과 리소스(openai/resources/*, customFile.create, assets.paste), 임베드(embed.create, embedLeases), 클립보드와 편집 상태다. 실제 입력 증거(rowInput, inputAt, composeInput)와 focused(), viewAccess는 한 객체로 만들어 각 모듈에 넘긴다.
- apps/web/src/features/plugins/view.tsx(2672줄): PluginSurface의 열기와 권한 구독, 머리줄과 배너(릴리스, 폴더 연결, 크기 초과), 위젯 iframe과 크기 보고를 파일별로 나눈다.
- apps/web/src/workspace.tsx(1363줄): 단축키 처리, 분할과 끌기, 레이아웃 저장을 훅으로 뺀다.
- 그 밖의 파일은 소유자가 같은 원칙으로 한다. timeline.tsx(2142줄)는 대화, apps/local/src/agents.ts(2245줄)는 로컬, apps/server/src/modules/projects/pulls.ts(1805줄)는 프로젝트, apps/server/src/modules/account/model.ts(1329줄)와 apps/server/src/modules/plugins/bridge.ts(1252줄)는 서버다.

### 7-b 플러그인 권한 판정 공용화

- 지금 세 곳이 같은 규칙을 따로 판정한다. 서버는 apps/server/src/modules/plugins/bridge.ts의 viewStatus, verifyFileView, localFileScope, 로컬은 apps/local/src/plugins/file-scope.ts, 웹은 apps/web/src/features/plugins/view-access.ts의 assertAllowed다.
- 공용으로 옮길 규칙은 입출력이 없는 판정이다. 뷰 상태(active, revoked), 쓰기 가능 여부와 read_only 응답, canComment, 뷰의 원래 파일과 그 아래 경로만 허용하는 범위, ref가 있으면 읽기 전용, 서버 미리보기 경계다. 미리보기 경계는 이미 packages/protocol/src/server-preview.ts로 공용이 됐다.
- 순서
  1. 세 곳의 규칙을 표로 대조해 다른 부분을 찾는다. 다르게 판정하는 부분은 명세(07 PB, CF-26)에 맞춰 어느 쪽이 맞는지 먼저 정한다.
  2. packages/protocol에 순수 함수 하나를 둔다. 입력은 viewStatus 결과와 요청(메서드, URI, 쓰기 여부), 출력은 허용 또는 오류 코드(forbidden, read_only, not_found, local_folder_required)다. 표를 그대로 옮긴 테스트를 함께 둔다.
  3. 서버, 로컬, 웹 순서로 이 함수를 쓰게 바꾼다. DB 조회, git, realpath 같은 입출력은 각자 그대로 둔다. 바꾸는 PR마다 기존 플러그인 통합 테스트(apps/server plugin.integration.mjs, apps/local pinned-plugin-views 등)를 돌린다.

### 7-c 웹의 중복 구현

- PDF 보기: apps/web/src/features/local/pdf-preview.tsx는 builtin-media.tsx의 useBuiltinMedia가 쓰고, 그 사용처는 files.tsx와 attachment-file.tsx다. P-121 내장 보기 제거 릴리스에서 builtin-media.tsx와 함께 지우고 plugins/pdf로 연다.
- WebSocket 루프: apps/web/src/session.ts, features/account/live.ts, features/projects/live.ts, features/conversations/data.ts가 각자 연결, 재연결, 종료 정리를 한다. 재연결 간격, 4401이면 멈추고 세션 만료로 넘기는 처리(#1250), 종료 시 핸들러 해제를 공용 함수 하나로 모으고 기능마다 메시지 처리만 남긴다. 연결을 하나로 합칠지는 서버 엔드포인트가 넷으로 나뉘어 있어 서버 담당과 따로 정한다.
- 하이라이터: shiki(packages/ui/src/lib/highlighter.tsx)는 읽기 표시, lowlight(packages/markdown/src/highlight.ts)는 문서 편집기가 쓴다. 지원 언어 목록과 색 토큰을 먼저 맞추고, 한쪽으로 합칠지는 편집기와 디자인 담당과 함께 정한다.


## PM 결정 (11월 30일)

결정된 내용은 판정 표의 조치 열에 옮겼다. P-147(2.2-d), P-148(2.3-a), P-150(2.2-a, 2.2-c)은 사용자 확정이고, 2.4-e는 PM 결정, 5.1-e, 5.1-h, 5.2-t는 PM 가안이다. 7-d는 모델 조합과 함께 정한다. P-142(브라우저를 클라이언트에서 뺌)로 대상에서 빠지는 항목은 없다. 웹 코드 지적은 모두 데스크톱 앱이 같은 코드로 실행한다. 아래는 처음 올린 질문이다.

### 처음 올린 질문

1. Agent 판정표의 값(2.1-a~e, 2.1-l). 지금 04로는 issue.remove, ensureBranch, pull.create, review.submit, requestReview가 모두 불가다. 반대로 04가 허용한 Private PR과 Private 리뷰 명령(projects.pull.createPrivate, projects.review.savePrivate 등)과 thread.create, thread.update는 지금 Agent에게 열려 있지 않다. 불가만 적용하면 Agent가 PR과 리뷰를 전혀 만들 수 없으므로, 허용 명령을 함께 연다.
2. 권한 방식의 서버 기록. permissionMode(ask, full-access)는 기기의 실행 설정에만 있고 서버는 모른다. Full access에서 승인을 생략하려면 실행을 시작할 때 서버에 기록하는 필드가 필요하다.
3. 서버 플러그인의 루프백·링크로컬 접근(2.2-a, 2.2-c). 07 PX-03은 네트워크를 제한하지 않지만, 운영 Mac mini의 ngrok 인스펙터(127.0.0.1:4040)가 지나간 요청의 헤더를 보관해 플러그인이 다른 구성원의 세션 쿠키를 읽을 수 있다. 이는 PX-03의 자격 증명 읽기 금지와 충돌한다. 인터넷은 열어 두고 루프백과 링크로컬만 막는 안을 제안한다. 인스펙터를 끄려면 터널을 다시 시작해야 한다.
4. 기기 플러그인 실행 허락의 재요청 조건(2.2-d). PX-14는 명령과 인자만 정한다. 명령과 인자에 cwd를 더하고 코드 변경으로는 다시 묻지 않는 안을 제안한다.
5. 공용 모델 등록 권한(2.3-a). PM이 사용자에게 묻는 중이다. 결정 전에는 클라우드 메타데이터 주소 차단(2.3-c)만 한다.
6. 플러그인 화면의 clipboard.write 입력 확인(2.4-e). 07은 블록 복사에 실제 입력 확인을 요구한다. 일반 글자 복사에도 적용할지 정해야 한다.
7. 긴 Agent 답변(5.1-h). 서버 상한 100,000자를 넘으면 지금은 그 실행 전체가 서버에 올라가지 않는다. 잘라서 올릴 때 원문을 기기에만 남길지와 잘렸다는 안내를 정해야 한다.
8. 접수 여부를 모르는 steer 지시(5.1-e)를 실행이 끝난 뒤 어떤 상태로 보일지.
9. Custom File을 git이 무시하는 폴더에 만들거나 이름이 255바이트를 넘을 때(5.2-t) New Dialog의 오류로 막을지와 문구.
10. 개인용 모델과 공용 모델의 Keychain 자격 증명을 하네스에 넘기는 방식(7-d). Codex와 Claude Code가 받을 수 없는 제공자의 모델을 어떻게 다룰지.
