# v0.1 개발 현황

2026년 12월 2일 13시 26분에 macOS 앱 0.1.1221을 게시했다. 운영 서버는 안 읽은 대화의 타임라인 오류를 고친 `749256fb`다. 이 조합으로 흐름 2의 42개 항목, 운영 로그인, 재실행 뒤 두 탭과 포커스 복원을 확인했다.

## 엔지니어링 진행 현황

12월 4일(KST) 마감까지 독립된 구현과 인수는 병렬로 진행한다. 선행 계약이나 병합이 필요한 작업은 그 결과를 받아 이어 간다.

1. 병합된 외부 PR의 첫 동기화와 구성원 쓰기를 함께 검사하는 #1487은 격리 검사 6건을 통과해 병합했다. Linux OCI 플러그인 실행 수정(#1472)은 PR과 같은 커밋에서 Linux 기동, Compose 기본 네트워크 차단과 명시적 허용을 확인하고 병합했다. Gemini 디자인 PR 일곱 건은 담당 Opus 디자이너가 이어받는다.
2. 전진 전용 DB 이관 실행기(#1465), 내부 스키마 이관(#1474), 사용자 SQL 읽기 풀(#1495), 공통 SQL 검사기(#1494)를 병합했다. 읽기 풀은 원본 DB의 쓰기 미리보기를 연결 전에 거절한다. 공통 검사기는 여러 SQL 문장에서 처음 거절되는 문장의 순번과 줄을 반환하며, 하나라도 거절되면 실행할 SQL을 넘기지 않는다. 격리 검사에서 정상 묶음의 마지막 결과와 실행 중 오류가 난 묶음의 전체 롤백을 확인했다. 읽기 사전 검사기(#1502)를 병합했다. 격리 PostgreSQL에서 쓰기 문장에 포함된 사용자 정의 함수는 `invalid_input`, 허용 내장 함수를 쓴 쓰기와 기본 테이블·열·인덱스 생성은 `read_only`로 구분했다. 사전 검사 중 사용자 SQL 전송은 0건이었다. DB-06의 제품 ID 앵커 이관(#1497)은 격리 DB 검사 24건을 통과해 병합했다. 같은 ID의 재생성과 정리가 겹친 두 순서 모두 새 앵커가 보존됐다. 자동 정리 작업자(#1500)도 병합했다. 격리 서버에서 제약 실패 후 30초 재시도, 종료 시 진행 중인 건의 커밋, 재기동 시 다음 건 회수를 확인했다. 외부 Postgres는 DBA가 전용 역할을 만들고 서버에 자격을 공급해야 한다. 쓰기 차이 계산은 시퀀스까지 독립된 DB 또는 오버레이에서 구현한다.
3. Agent가 새로 만든 초대의 응답에만 링크를 담는 #1490을 병합했다. 사람을 고른 뒤 바로 Add하는 화면(#1509)과 기존 ‘새 글만’ 참여자도 공개된 이전 글과 공용 Context를 함께 보는 서버(#1514)를 병합했다. 다른 작성자의 Private 글은 계속 보이지 않는다. 기존 대화를 다시 열 때 선택한 행에만 진행 표시가 뜬다(#1512). DM·그룹 DM·나와 채팅의 팀 멘션(#1511)은 격리 서버와 Chromium 작성기에서 수신자를 확인했다.
4. P-156의 3·5번 잔여 작업과 6~9번은 각 의존성에 맞춰 진행한다. 순서 9의 v0.1 통합본은 LAN과 소유자가 입력한 공개 주소를 지원한다. 내장 터널은 후속 범위다. 주소를 추가하거나 교체해도 기존 등록의 로그인·탭·폴더 연결을 유지하는 방향은 기획 02가 구체화할 PM 가안이다.

다음 서명 후보에는 #1434~#1442와 서버 시각 수정이 포함돼야 한다. Gatekeeper에서 열기를 누른 뒤 첫 창, 비교 탭의 Open with(CF-21), 커스텀 파일 폴더 안 SQLite 보조 파일의 터미널 Git 상태(07 22.5)를 실기기에서 확인한다. PM과 기획·PM 보조는 Astra(각각 ultra·max), 리드는 Astra xhigh, 엔지니어는 P-219에 따라 Astra·Sol high, 디자이너는 Opus 5.5 high를 쓴다(P-220). 상세 규칙은 [저장소 지침](../AGENTS.md)에 있다.

### Structured Data 읽기 결선

- 기본 Workspace RDB에서 원본 스키마와 표·뷰 목록을 조회할 수 있다(#1532). 빈 스키마의 표 수는 0이고, 통계를 수집하지 않은 표의 추정 행 수는 null이다. 구조 캐시가 남아 있어도 비공개 프로젝트 참여를 회수하면 다음 조회의 프로젝트·참여자 행 수에 반영된다. 두 계정 Chromium에서 Workspace의 Schema 선택, 실제 표·뷰와 빈 목록, 새로고침 뒤 같은 위치 복원, 비공개 RDB에서 나간 계정의 열린 화면 가림을 확인했다. [화면 입력 #1529](https://github.com/jin-su-choi/work-system-app/issues/1529), [웹 결선 #1531](https://github.com/jin-su-choi/work-system-app/pull/1531)
- 두 로그인에서 원본 구조를 새로고침해 최초 조회 때 이벤트가 없고, 구조가 바뀌면 현재 독자가 갱신을 받는 것을 확인했다. 비공개 전환 뒤 비참여자의 새로고침은 404였다. HTTP·WebSocket·History 두 검사가 통과했고, 후속 웹과 서버 합본에서는 공개 비참여자도 RDB 메뉴의 Refresh를 사용할 수 있었다. Owner가 Refresh를 누르자 다른 계정이 열어 둔 Schema에 새 표가 나타났고, 새로고침 뒤에도 같은 주소와 표가 보였다.
- 기본 Workspace RDB의 목록·상세 조회를 병합했다(#1520). Owner와 공개 비참여자는 같은 RDB를 열고, 목록과 상세에서 각자의 역할을 받는다. 사용자 SQL 권한을 회수해도 상세는 열리며 `sql_setup_required`에 준비 상태가 표시된다. 비공개 RDB의 비참여자와 다른 워크스페이스 구성원이 상세를 요청하면 404다.
- 두 계정 모두 Structured Data 사이드바에서 `Workspace`를 선택하고 새로고침해 같은 RDB 상세를 다시 열었다(#1519). 기본 RDB에 참여하거나 나간 뒤 목록·상세·구성원 명부에 현재 역할과 인원수가 반영된다(#1525). 같은 요청을 반복해도 인원수와 이벤트 수가 늘지 않는다.
- 공개 RDB의 `Join database` 클릭과 재참여, 두 계정의 열린 상세에서 인원수 갱신을 Chromium에서 확인했다(#1524). 비공개 기본 RDB를 실제 명령으로 나간 뒤 본인의 열린 상세와 목록에서 RDB가 사라졌다. 구성원 Dialog의 내 행에서 `Leave database`를 누르는 흐름(08 11.8)은 디자인 연결 뒤, 비공개 외부 RDB에서 나가는 흐름(11.9)은 외부 연결이 준비된 뒤 인수한다.
- DB-05의 첫 뷰 `work_system.members`를 병합했다(#1510). 같은 DB 연결을 재사용해도 A 워크스페이스의 세션에는 A의 두 구성원, B에는 B의 한 구성원만 보였다. 닫힌 DB 사본을 복원한 뒤에도 기존 세션으로 같은 명부를 읽었다. DQ-12 사전 검사도 연결했다(#1517). 두 이관 뷰의 정의와 원본 네 표의 인덱스가 정책과 일치해야 한다. 이관된 부분 고유 인덱스는 정의와 의존성을 대조한다.
- DB-05의 `work_system.projects`와 `work_system.project_members`는 세 로그인에서 프로젝트 찾아보기·상세와 같은 행을 보였다(#1523). 이관 뒤의 생성·보관 전이 시각을 기록하고, 이전 프로젝트에서 알 수 없는 시각은 NULL로 둔다. 세 제품 뷰의 DQ-12 사전 검사와 같은 연결에서의 서명 결선을 병합했다(#1528). 격리 검사에서 계정별 조인 결과가 제품의 열람 범위와 일치했고, 호스트 대상이 확인되지 않은 플러그인은 세 뷰 모두 0행이었다. 풀·서명·카탈로그 대기 중 취소한 뒤 다시 조회할 수 있었다.
- 일반 DDL이 먼저 잠금을 잡으면 사용자 SQL 전송은 0건이고, 읽기가 먼저면 다른 연결의 일반 DDL은 트랜잭션 종료까지 기다린다(#1518). 명부와 이 보호 장치를 결합한 격리 검사에서 같은 연결의 목록·집계는 A 2명, B 1명, 문맥 없음 0명이었다.
- 전용 macOS 설치의 `data.query`와 감독 프로그램을 병합했다(#1522·#1535). 폐기형 Mac에서 `lower('A')`와 `lower('A'::text)`가 같은 서버에서 각각 text 값 `a`를 반환했다. 백업 요청은 실행 중인 조회를 취소했고, 두 백업이 끝난 뒤 새 서버가 읽기를 재개했다. 감독 프로그램이 강제 종료되면 남은 서버는 조회에 503을 반환했다. 시험용 Owner를 미리 생성했고, 빈 설치의 최초 Owner 생성과 장기 백업 수동 복구는 미검수다. [macOS 인수 기록](https://github.com/jin-su-choi/work-system-app/actions/runs/46839242150)
- 실행 파일 등록은 실제로 확인한 정규 경로를 저장한다. 폐기형 Mac에서 일반 사용자 소유 링크를 거절했고, 허용된 링크를 지운 뒤에도 저장된 경로의 Node와 pnpm이 실행됐다. 같은 판에서 조회·취소·백업·재기동 검사를 다시 통과했다. 기존 운영 설치와 외부 PG의 사용자 SQL 실행은 닫혀 있다. [최종 설치 검사](https://github.com/jin-su-choi/work-system-app/actions/runs/46840467972)
- 채널 뷰 `work_system.channels`와 DQ-12 검사도 병합했다(#1533·#1534). 실제 네 로그인에서 `data.query` 결과를 여섯 채널 유형의 `channel.get`과 대조했다. DM과 비공개 프로젝트 참여를 회수한 뒤 다음 조회에서 해당 행이 사라졌다. 이전 보관 시각을 알 수 없는 채널은 NULL로 표시한다.

### 추가 인수 항목

- 08 완료 조건 17은 쓰기 단계에서 두 구성원의 기기 변경, 데이터 PR 병합, History 역변경 PR 병합까지 확인한다. 복합 UNIQUE의 이전·새 키, 동시 변경, 같은 키로 다시 삽입된 행의 보존이 대상이다. 격리 PostgreSQL에서 키 없는 표의 UPDATE 대상은 미리보기 때 2행이었고 같은 조건의 행이 추가된 뒤 3행이었다. 결과값만으로 찾은 역변경 후보는 4행이었다. 두 로그인 HTTP에서는 추적을 준비한 표의 복합 UNIQUE 행을 선택해 수정·삭제하고, 각 역변경을 별도 PR로 승인·병합했다. 같은 키·값으로 복원한 새 행은 다른 생애 ID를 받았고 이전 행에 승인해 둔 삭제·역수정의 병합은 모두 충돌했다. 기기 재시작, 승인 버전과 History 비교는 `tests/e2e/original-row-pull.test.mjs`에 있다.
- P-224의 첫 대상은 사용자가 쓰던 개인 Dot이다. Slack에서 멘션 한 건에 약 23초 뒤 같은 원글로 Dot 답글 한 건이 게시됐다. Work System은 격리 환경에서 시험 계정의 원글 결속·중복 처리·권한 범위를 확인했다. 기존 Dot의 사용자 지정 MCP 쓰기 자격과 실제 Dot 신원의 직접 게시는 미확인이다. 서버의 `thread.replyToAgentMention({requestId, body})`은 서버가 확정한 수신 Agent와 원글을 기준으로 한 번만 게시한다. 격리 검사에서 다른 구성원이 같은 답글 ID와 작성자를 읽었다. 일반 로그인과 기기 위임에는 외부 Agent 신원이 부여되지 않는다.

- P-222 순서 5에서 실제 Codex 하네스의 GPT 6.1 Terra(12월 2일 모델 목록의 `gpt-6.1-terra`)로 자동 압축을 일으켜 하네스 이벤트와 같은 실행의 앱 작업 기록을 대조한다. 인수 때도 목록에서 식별자를 다시 확인해 영수증에 화면과 함께 남긴다.
- P-222 순서 6에서 Sign in with ChatGPT의 공식 plan usage로 구독 동의, 토큰 교환, 공개 모델 API 호출을 확인한다. 12월 2일 사전 확인에서 공식 OAuth 요청은 HTTP 530, 빈 Chrome은 로그인 전 확인 화면(403)에서 멈췄다. 구독자 동의·토큰 발급·모델 호출은 미확인이다. PM에게 기존 연결 유지와 대화형 재시험 선택지를 전달했다.
- P-165·P-227의 원기기 Work System 하네스는 등록한 ChatGPT 계정의 플랜 사용 동의를 받고 공개 `GET /v1/models`의 표시 모델을 조회한다. 선택한 모델을 `aiModelId`에 결속해 pi가 `POST /v1/responses`를 호출하며 같은 스레드를 재개할 때는 SQLite에 남은 질문과 답글을 함께 보낸다. 구독 응답은 공급자의 `response.completed`와 완료 상태를 확인한 경우에만 완료로 저장한다. 중간 EOF, 미완료, 실패는 실패한 실행으로 남긴다. 기기 등록·조회·재개는 격리 대역에서 확인했고 실구독의 Terra 목록과 첫 답글은 인수 대기다. [공식 등록 절차](https://developers.openai.com/siwc/token-sharing-open-source/sign-in) · [모델 목록과 호출](https://developers.openai.com/siwc/token-sharing-open-source/models-and-inference)
- 05 완료 조건 4.14는 같은 GitHub 대역 팀에 연결된 B·C로 확인했다. 글별 알림은 일반 채널에서 각각 1건, A–B DM과 C가 없는 그룹 DM에서는 B 1건·C 0건, 나와 채팅에서는 전원 0건이었다.
- P-216 서버는 구버전의 `share_history` 두 값과 생략을 모두 받는다. 다음 서명 후보에서 예전 참여자가 과거 공개 글을 여는 흐름을 재확인한다. 웹은 새 활동 행에 짧은 추가 문구를 표시하고 예전 활동 행 두 종류는 당시 문장을 유지한다(#1516).

### 내부 스키마 이관 인수

격리한 백업 복제본에서 91ce93da의 95표 상태로 직접 이관을 시도하면 기준선 검사가 거절했다. f2dc07d3로 복제본을 기동해 98표 기준선을 갖춘 뒤에는 #1474로 직접 이관하거나 #1465를 거쳐 이관하는 두 경로 모두 제품 표 98개와 외래 키 123개의 OID를 보존했다. 후보 재기동 후 이관 기록은 두 건이었다. 후보와 전환 전 DB를 복구한 이전 서버에서 같은 구성원으로 로그인했다.

운영 서버는 749256fb다. 이 이관을 배포한 뒤 이전 서버로 돌아가야 한다면 `breaking` 이관의 비상 복구 절차를 따른다. 이전 서버와 전환 전 DB를 함께 복구하므로 복구본에는 전환 뒤에 기록한 데이터가 없다. [이관 검수와 복구 범위](https://github.com/jin-su-choi/work-system-app/pull/1474)

### 다음 서명 앱에서 확인할 데스크톱 변경

| 변경 | 실기기에서 확인할 동작 |
|---|---|
| 워크스페이스 이름 변경 (#1464) | 서버에서 이름을 바꾸면 앱의 등록 목록에 새 이름이 표시되고, 같은 등록으로 다시 열린다. |
| 콜드 스타트 직후 등록 제거 (#1469) | 링크로 앱을 연 직후 제거 창을 열면 첫 로컬 변경 집계가 진행 중인 세션 연결을 기다렸다가 재시도 없이 끝난다. |
| 외장 볼륨 접근 대기 (#1471) | macOS의 볼륨 접근 확인 창을 띄운 채 기존 시간 제한을 넘겨 기다린 뒤 허용한다. 실행 중이던 host와 sidecar가 연결을 이어 가는지 확인한다. |

## 실행 환경

| 항목 | 상태 |
|---|---|
| 서버 접속 | [외부 고정 HTTPS](https://raisa-unconstrued-gangly.ngrok-free.dev/) · [같은 LAN](http://192.168.31.182:60629/). Mac mini의 터널은 등록된 고정 도메인을 사용한다. 브라우저 첫 접속 안내가 뜨면 Visit Site를 누른다. |
| 시험용 계정 | 운영 소유자 `owner@work-system.test`와 초대 구성원 `member@work-system.test`의 로그인을 확인했다. 비밀번호는 Mac mini의 `~/Library/Application Support/Work System/Server/owner-access.json`에 있다. `ops/accounts.py`는 로컬 주소로 실행한다. |
| MacBook 설치본 | [Apple Silicon DMG 0.1.1221](https://raisa-unconstrued-gangly.ngrok-free.dev/downloads/releases/f2dc07d3e067/Work-System-macOS-arm64.dmg) · [LAN 다운로드](http://192.168.31.182:60629/downloads/releases/f2dc07d3e067/Work-System-macOS-arm64.dmg). 빌드 `f2dc07d3e067`. 앱과 DMG 모두 Developer ID 서명과 Apple 공증을 받았다. 두 주소의 SHA-256은 `fac74774ca5e4151752adc20373c0cefdd2142a3df358bc57dae79751c1db178`이다. |
| GitHub App 연결 | `addit-develop`의 App 설치와 `jin-su-choi`(Owner)·`dev-addit`(Member)의 연결을 확인했다. 두 계정 모두 연결됐으며 상태 변화는 폴링으로 받는다. |
| 디자인 미리보기 | [Storybook](https://work-system-storybook.jinsu-choi24317.chatgpt.site). Sites 비공개 배포라 소유자 계정으로 로그인해야 열린다. Codex 자동화 "Work System Storybook 미리보기 갱신"이 30분마다 `packages/ui/scripts/build-preview.mjs`로 main 변경을 확인하고, 바뀌었으면 다시 빌드해 배포한다. |

**MacBook 첫 실행.** 0.1.1030부터 설치본은 Developer ID로 서명하고 Apple 공증을 받는다. Mac mini(macOS 27.0.1)에서 Safari로 받은 것과 같은 격리 표시를 붙인 사본으로 확인했다. DMG와 앱 모두 `spctl`이 `accepted`, `source=Notarized Developer ID`로 판정했고 `syspolicy_check distribution`도 통과했다.

1. 받은 DMG를 연다. 확인 창 없이 열린다. Work System을 응용 프로그램 폴더로 옮긴다.
2. 응용 프로그램 폴더의 Work System을 처음 열면 "'Work System'은(는) 인터넷에서 다운로드된 앱입니다. 열겠습니까?" 창이 한 번 뜬다. 본문에 Apple이 악성 소프트웨어를 확인했다는 문구가 있다. **열기**를 누른다. 그다음부터는 바로 열린다.

이전 판의 "열지 않음" 창, 시스템 설정의 **그래도 열기**, `xattr`로 격리 표시를 지우는 절차는 더 필요하지 않다. 받은 파일이 온전한지 확인하려면 `shasum -a 256` 결과를 위 SHA-256과 비교한다.

**이미 설치한 Mac에서 옮기기.** 서명 주체가 바뀌어 0.1.1028 이하에서는 0.1.1030으로 자동 갱신되지 않는다. 위 DMG로 한 번 다시 설치해 기존 앱을 덮어쓴다. 새 판은 키체인의 별도 서비스에 등록을 저장하므로 처음 열면 워크스페이스 주소를 다시 추가하고 로그인한다. 같은 계정으로 로그인하면 연결한 폴더는 그대로 이어진다. 이후 판은 같은 Developer ID로 자동 갱신된다. 빌드 절차는 [ops/README.md](../ops/README.md)의 "Developer ID 서명과 공증"에 있다.

## 앱의 버전과 갱신

운영 주소를 브라우저에서 열면 앱으로 이동하는 안내 페이지가 나온다. 설치본은 갱신 파일의 서명과 해시를 확인하고 Restart now 또는 정상 종료 때 적용한다. 앱과 서버의 버전·빌드는 Settings의 About에서 볼 수 있다. [갱신 화면](https://github.com/jin-su-choi/work-system-app/issues/408)

운영 빌드 `749a4cd30fe0`에서 이전 세 빌드의 폴더 연결 모듈을 HTTPS로 받아 모두 JavaScript MIME과 원본 바이트를 확인했다. 등록되지 않은 파일 경로는 404, 홈은 HTML로 응답한다. 여러 릴리스를 건넌 오래된 탭과 만료 경계는 네 빌드 전환 검사로 확인했다. 서버가 배포하는 자동 갱신 설치본은 `server.getInfo.desktop`에서 확인한다. [화면 파일 보존](https://github.com/jin-su-choi/work-system-app/pull/417) · [서버 릴리스 정보](https://github.com/jin-su-choi/work-system-app/pull/420) · [서명된 설치본 게시 계약](https://github.com/jin-su-choi/work-system-app/issues/411)

사용자 결정 P-117에 따라 11월 28일 05:03에 운영 주소를 고정 도메인으로 전환했다. 로컬·LAN·공개 HTTPS의 상태 응답, 같은 Origin의 Member 로그인과 Secure·HttpOnly 세션 쿠키, me.get, WSS 101을 확인했다. 0.1.401은 등록한 워크스페이스 주소에서 갱신 정보를 조회하고 같은 주소에서 DMG를 받는다. 0.1.510으로 갱신할 때 Restart now와 일반 종료 뒤 재실행 모두에서 로그인, 탭 2개, 프레임 2개, 방문 이력 4개와 활성 채널이 복원됐다.

서명 설치본 0.1.401의 등록 창에서 고정 주소를 추가하고 QA Member로 로그인했다. 작업 화면이 열렸고 같은 앱 호스트에서 로그인과 me.get은 각각 200, 실시간 연결은 101을 반환했다.

**이전 주소를 쓰던 Mac에서 연결하기.** 기존 등록을 보존한 채 **Add workspace**에서 새 주소를 추가하고 같은 계정으로 로그인한다. 프로젝트에서 이미 쓰던 로컬 폴더를 다시 선택한다. 게시본 0.1.401에서 앱을 종료하지 않고 원래 등록으로 바로 돌아오면 직전에 열어 둔 채널 탭을 다시 열어야 할 수 있다. [설치 창 재현 #637](https://github.com/jin-su-choi/work-system-app/issues/637)

**GitHub 새 연결과 재연결.** Work System의 등록 콜백을 고정 도메인의 `/github/callback`으로 갱신했다. 기존 App·설치 ID를 보존했고 운영 Member의 OAuth 요청도 새 주소를 사용했다. GitHub App 관리자가 같은 도메인의 Callback URL·Setup URL(`/github/callback`)과 Webhook URL(`/github/webhook`)을 저장하면 Owner와 Member의 Connect 및 시험 PR 동기화를 확인한다. [GitHub App 관리](https://github.com/organizations/addit-develop/settings/apps/work-system-work-system)

GitHub App의 Webhook은 **Active를 끈 상태**로 둔다. 서버가 manifest 변환 때 웹훅 비밀을 저장하고 서명된 이벤트를 수신할 수 있게 될 때까지 PR은 주기적으로 조회한다. 전환 당시 운영 빌드 `2077f3d`에서 확인한 조회 간격은 60초였다. [GH-08 조회 주기](https://github.com/jin-su-choi/work-system-app/issues/624) · [웹훅 수신 구현](https://github.com/jin-su-choi/work-system-app/issues/674)

0.1.401 설치 창에서 격리된 두 주소에 같은 계정으로 로그인했다. 새 주소에서 macOS 선택기로 기존 Git 폴더를 다시 연결한 뒤 커밋과 작업 트리의 clean 상태를 확인했다. 원래 등록을 선택하면 키체인에서 계정이 복원됐고 양쪽 폴더 연결도 유지됐다. 이때 원래 주소의 채널 탭은 복원되지 않았다. 게이트웨이 단독 검사에서는 셸 상태를 직접 저장한 뒤 두 등록의 탭을 복원했고 다른 주소로 전달된 쿠키는 0개였다. [설치 창과 호스트 검사의 차이](https://github.com/jin-su-choi/work-system-app/issues/637)

## 흐름 1 실서비스 확인

0.1.580에는 Private AI 스레드를 동기화한 뒤에도 프롬프트 아래에 Agent 답글을 표시하는 수정과, 첫 날짜가 Shares·Issues 탭을 가리던 문제의 수정이 들어갔다. 0.1.510이 이미 동기화한 즉시 실행은 원래 기기에 남은 기록으로 순서를 복원한다. 내 AI 스레드에서 Write로 이어 쓰면 같은 세션과 강도를 사용하고, Write with AI는 독립 사이드 채팅을 연다. [답글 순서](https://github.com/jin-su-choi/work-system-app/issues/625) · [날짜 구분](https://github.com/jin-su-choi/work-system-app/pull/719) · [사이드 채팅](https://github.com/jin-su-choi/work-system-app/pull/729)

0.1.510에서 일반 종료 후 갱신하면 개인 Agent를 다시 추가하지 않고 원래 대화에서 같은 모델과 강도로 답글을 보낼 수 있었다. Restart now로 자동 기동한 첫 창에서도 새 게이트웨이 포트에 원래 대화와 모델 선택이 복원됐다. 이 경로의 답글 전송은 같은 데이터에 시험용 CLI를 다시 연결해 확인했다. [Agent 등록 복원](https://github.com/jin-su-choi/work-system-app/pull/764)

실제 GitHub의 프로젝트 생성부터 리뷰·병합까지와 개인 ChatGPT 구독의 파일 변경·승인·질문 응답을 확인했다. 흐름 1의 마지막 화면 인수는 서명 후보 0.1.510(`eb027c2134cc`)에서 마쳤다. 같은 Private AI 스레드의 동기화 전후를 따라가며 #496의 아홉 항목을 확인했다. 이 화면 검사에는 명령·파일 승인 요청을 재현하는 stdio 대역을 사용했다. [흐름 1 화면 기준](https://github.com/jin-su-choi/work-system-app/issues/496#issuecomment-7224759661) · [설치 후보 인수](https://github.com/jin-su-choi/work-system-app/issues/496#issuecomment-7227637386)

11월 27일 20:28, 운영 Owner가 제품의 `projects.create` 명령으로 비공개 [work-system-test-202800-e24c](https://github.com/addit-develop/work-system-test-202800-e24c)를 만들었다. GitHub가 반환한 저장소 ID는 `1474348005`, 기본 브랜치는 `main`, 제품 프로젝트 식별자는 `T85C6`다. 기존 조직 저장소 7개는 검증에 사용하지 않았다.

Member를 이 프로젝트에 추가하자 두 번째 계정에서 프로젝트가 열렸다. 프로젝트에서 제거한 뒤에는 같은 계정의 제품 조회가 거절됐다. 조직의 기본 저장소 권한이 `write`여서 GitHub의 유효 권한은 추가 전·참여 중·제거 후 모두 `write`였다. 직접 collaborator 항목과 대기 초대는 각각 0건이었다. 상속 권한 보존(P-055)을 실측했고, 초대 수락(PJ-10의 PATCH 204)은 P-073에 따라 계약 검사로 확인한다.

| 순서 | 사용자 행동 | 환경과 확인 결과 |
|---|---|---|
| 1 | Owner가 새 저장소로 프로젝트 만들기 | 브라우저. 운영에서 신규 비공개 저장소와 기본 채널 생성을 확인했다. |
| 2 | Member가 프로젝트에 참여 | 브라우저. 비공개 프로젝트에서 Owner가 추가한 뒤 Member 계정으로 프로젝트를 열었다. |
| 3 | 프로젝트의 로컬 폴더 연결 | 최신 DMG. 터널을 워크스페이스로 등록한 뒤 MacBook에서 clone하거나 기존 clone을 선택한다. |
| 4 | 프로젝트 채널의 스레드를 Issue로 지정 | 브라우저. 스레드 메뉴에서 지정하고 프로젝트 Issues에서 확인한다. |
| 5 | 현재 Issue 지정 | 최신 DMG. 로컬 폴더가 연결된 프로젝트에서 Issue 브랜치로 전환한다. |
| 6 | Write with AI로 파일 작업 | 최신 DMG와 MacBook의 로그인된 로컬 하네스. 현재 입력창에서 모델을 고른다. 설치본에는 실행 기능이 포함됐다. |
| 7 | 선택한 변경으로 PR 작성 | 최신 DMG. MacBook의 Git push 자격 증명이 필요하다. 설치본 인수에 이어 로컬 Git 모듈로 선택 파일 하나를 push하고 운영 Owner로 실제 Draft PR을 만들었다. |
| 8 | 다른 구성원이 Diff 리뷰 | 브라우저. 운영 Member의 변경 요청과 수정 커밋 승인을 GitHub 리뷰에서 확인했다. 인라인 코멘트는 별도 격리 환경에서 검증했다. |
| 9 | Squash and merge | 브라우저. Owner가 승인된 SHA를 확인해 squash했고 Member에게 Issue가 Completed로 표시됐다. |

권한 회수 검사 후 Member를 다시 추가했다. 이어 운영 API와 로컬 Git 모듈로 `T85C6-001`을 검증했다. Owner의 Draft PR에는 선택한 `review-note.md` 하나만 올라갔다. Member가 변경을 요청한 뒤 수정 커밋을 승인했고, Owner가 Issue에서 Completed를 확인해 squash했다. GitHub에서 병합 커밋 `64152765`의 변경 파일 한 개, 제품에서 Member에게 보이는 Completed 상태를 대조했다. [시험 PR #1](https://github.com/addit-develop/work-system-test-202800-e24c/pull/1)

운영 배포 `25b55e9`에서 두 번째 PR로 #334 수정도 확인했다. 리뷰어의 변경 요청이 남아 있으면 완료 후보 조회가 거절되고, 현재 SHA를 확인한 완료 요청도 `409 not_mergeable`이 됐다. 그동안 PR은 열린 상태였다. 수정 커밋 승인 후 같은 절차로 `08da52d8`에 병합됐고, Member에게 `T85C6-002`가 Completed로 보였다. [시험 PR #2](https://github.com/addit-develop/work-system-test-202800-e24c/pull/2) · [운영 인수 기록](https://github.com/jin-su-choi/work-system-app/issues/334#issuecomment-7217905063)

### 디자인 대조 범위

재기동 뒤 두 계정으로 ①·②는 `925c83b`, ⑤·⑦·⑧은 `3813748`, ⑨는 `5145954`에서 다시 촬영했다. 두 번째 계정에서도 병합 진행 상태, 병합 뒤의 Diff와 Comment, 활동의 상대 시각과 정확한 시각을 확인했다. 단계별 PNG는 외장 SSD의 `work-system-build/qa-evidence/flow1/README.md`에서 찾을 수 있다. [⑧·⑨ 인수 기록](https://github.com/jin-su-choi/work-system-app/issues/624#issuecomment-7226929494)

New project, Add members, Invite people 세 창에서 운영 웹 번들 `5145954`의 헤더 여백은 0px였고 주요 버튼 배경은 투명했다. 같은 1440×900 Chrome 창에서 수정 번들 `acfb8af`를 불러오자 헤더 왼쪽·위 여백은 16px, 푸터와 Cancel 테두리는 1px였고 주요 버튼 배경도 복원됐다. 전후 PNG와 계산값은 외장 캡처 폴더의 `dialog-657-acfb8af`에 있다. 웹 수정은 main의 `b390523`이고 서명 설치 창 대조는 다음 인수에 포함한다. [CSS 수정과 검사](https://github.com/jin-su-choi/work-system-app/pull/662)

운영 기준 `dc79f158`에서 등록된 화면의 렌더 경로를 확인한 뒤 프로젝트 화면을 #324로 교체했다. 11월 27일 운영 배포 `202a44b5`에서 Owner와 Member가 같은 프로젝트를 조회했고 구성원 수 2명과 두 계정의 저장소 접근 승인 상태를 확인했다. 새 홈 메뉴에서 프로젝트·채널 묶음의 제목 정렬을 대조하고, 프로젝트 생성·탐색 Dialog의 열기와 취소 전후에 원래 탭 수와 URL이 유지되는지 실제 Chromium에서 확인했다. 이하 기존 캡처는 재기동 전의 검사 기록이다. 임시 폴더에 있던 원본은 현재 찾지 못했다. 다음 인수 이미지는 외장 SSD의 `work-system-build/qa-evidence/flow1`과 `flow2`에 보존한다. [홈 메뉴와 탭 인수](https://github.com/jin-su-choi/work-system-app/pull/351) [프로젝트 화면 인수](https://github.com/jin-su-choi/work-system-app/pull/324)

| 흐름 1 | 대조할 수 있는 부분 | 디자인 연결이 남은 부분 |
|---|---|---|
| 1. 프로젝트 생성 | New project, 기존 저장소 충돌·기본값, GitHub 설정·연결 Dialog | |
| 2. 두 번째 계정 참여 | 홈의 Projects 메뉴, Browse projects, Project settings, Add members, 초대 대기·권한 표시 | |
| 3. 로컬 폴더 연결 | Link local folder, Project Files 메뉴 | |
| 4. Issue 지정 | 채널·스레드 본문, Issues 목록, 우클릭·더 보기에서 즉시 지정, 원글의 Issue 항목([#356](https://github.com/jin-su-choi/work-system-app/pull/356)) | |
| 5. 현재 Issue | Issue 스레드의 원글에서 지정, Current issue 메뉴, Switch branch Dialog | |
| 6. Write with AI | 채널 입력창, 실구독 파일 변경·질문 응답, 설치본의 승인 카드·작업 기록, Private AI 상세의 헤더·원글·구획·공용 입력창, 상태와 시각, 파일 경로, 피드 행과 채널 탭 | |
| 7. PR 작성 | Issue 스레드의 PR 입력창, 파일 선택, 설명과 Draft 상태, 생성 후 PRPost | |
| 8. 리뷰 | Reviews 목록, 리뷰어, Summary·Shares·Diff, 입력창 리뷰 동작과 인라인 코멘트 | |
| 9. 병합 | Issue의 Completed 확인, PR의 직접 병합 버튼과 확인 Dialog | |

④는 두 계정으로 우클릭과 더 보기에서 Issue를 지정하고 원글의 Issue 항목을 확인했다. ⑤·⑦은 검증 커밋 `79134f1e`에서 Owner가 원글에서 현재 Issue를 지정하고 두 파일 중 `release notes.md`만 선택했다. 입력 모드를 바꿨다 돌아와도 설명·선택·Draft가 유지됐다. Member의 Diff와 시험용 원격 Git에는 선택한 파일 하나만 포함됐고 `draft.md`는 로컬에 남았다. Mac mini의 캡처 목록에 ⑤와 ⑦을 함께 실었다. [두 계정 인수 기록](https://github.com/jin-su-choi/work-system-app/issues/358#issuecomment-7218690894) · [PR 입력창 병합](https://github.com/jin-su-choi/work-system-app/pull/388)

⑤·⑦은 `dae131054f37` 기반 1440×900 두 계정 검사에서 기존 이름으로 재촬영했다. PM은 본문 첫 줄 탭 제목, 전체 Issue 식별자, Current 배지, 원글 메뉴와 빈 답글을 대조했다. 모두 지운 직후의 Reply 안내는 #433에서 복원했고 같은 Issue로 ⑤를 다시 촬영했다. ⑧·⑨는 PR 헤더·상위 스레드·본문 첫 줄 탭 제목·상태 아이콘·작성 시각·Files를 연결했다. 병합 후 패치와 Comment·파일을 두 계정으로 확인하고 같은 이름으로 재촬영했다. [PR 화면 인수](https://github.com/jin-su-choi/work-system-app/pull/446) · [PM 재대조](https://github.com/jin-su-choi/work-system-app/issues/358#issuecomment-7219431687)

PR Diff와 Summary, 로컬 파일의 View changes는 같은 계정의 보기 설정을 쓴다. Chromium에서 리뷰어가 Split을 선택하자 같은 리뷰어의 두 번째 로그인 세션에도 반영됐다. 세 화면 모두 Diff 너비 899px에서 Unified를 표시하고 900px로 넓히면 Split을 복원했다. [두 세션과 로컬 파일 인수](https://github.com/jin-su-choi/work-system-app/issues/478#issuecomment-7222530879)

운영 시험 PR #2는 병합 후에도 두 계정의 Chrome에 `Diff 1`과 `review-decision.md`가 표시됐다. GitHub와 제품 API 모두 세 줄 추가 패치를 반환했다. 시험 대역도 PR의 base SHA를 보존한다. [시험 대역 수정](https://github.com/jin-su-choi/work-system-app/pull/439)

재기동 전에 흐름 2의 1440×900 실화면 18장을 촬영했다. 1대1·그룹·나와 채팅, 알림과 설정, 읽지 않음, Threads·Sent·Later, 검색 네 구획·필터·결과 없음, Reviews를 담았다. 긴 이름에서도 벨·검색 버튼의 전체 클릭 영역을 확인하고 캡처를 교체했다. [읽지 않음 회귀](https://github.com/jin-su-choi/work-system-app/pull/449)

기존 게시본 `f27eb92d322d`에서 0.1.370으로 옮겼을 때 로그인·탭 두 개·활성 프레임이 복원됐다. 0.1.370에서 0.1.373으로 갱신할 때는 Restart now에서 세 개, 일반 종료 뒤 다음 실행에서 네 개의 탭과 프레임을 유지했다. 두 갱신 방식 모두 서버 주소·로그인 재입력과 macOS 키체인 승인 없이 완료됐다. 키체인 접근은 서명을 확인한 앱 전용 XPC 서비스가 맡는다. [설치본 인수](https://github.com/jin-su-choi/work-system-app/issues/411) · [앱 전용 키체인 서비스](https://github.com/jin-su-choi/work-system-app/pull/510)

공개 HTTPS 피드에서 0.1.373이 서명된 0.1.401을 받은 뒤 Restart now로 재실행했다. 같은 계정, 탭 세 개, 프레임 네 개, 연결한 폴더가 복원됐다. 별도 두 워크스페이스 시험에서는 Restart now와 정상 종료 후 재실행 모두 각 등록과 프레임을 복원했다. [공개 피드와 설치 앱 인수 기록](https://github.com/jin-su-choi/work-system-app/issues/496#issuecomment-7224864932)

운영 시험 Issue `T85C6-003`의 실제 개인 구독 재시험에서 P-099 적용 후보 0.1.349가 첫 턴에 지정 파일을 만들었다. 원문은 파일 작성에 앞서 원격 브랜치 조회 승인을 요청했다. 공식 카드에서 해당 턴의 네트워크 접근을 허용하자 같은 턴에서 `git ls-remote`가 한 번 성공하고 파일 변경 한 건이 기록됐다. 새 체크아웃의 유일한 변경은 `qa/desktop-update-agent.md`(123바이트, SHA-256 앞 12자리 `57d63672bfe8`)다. 0.1.358의 PR 작성 화면에서 이 파일 한 개가 선택됐다. 0.1.358의 단일 브랜치 복제본에는 기본 브랜치의 원격 추적 참조를 수동으로 추가했다. 이후 이 참조를 제품에서 확보하는 수정은 단일 브랜치 Git 저장소로 검증했다. [실구독과 승인 카드](https://github.com/jin-su-choi/work-system-app/issues/465) · [단일 브랜치의 변경 목록](https://github.com/jin-su-choi/work-system-app/pull/504)

별도 실행에서 지정 파일 하나의 읽기를 한 턴 허용했고, 거절 사례에서는 하네스가 명령을 실행하거나 파일을 바꾸지 않았다. 최종 0.1.373을 재실행해 같은 네이티브 대화를 열자 새 턴에서 네트워크 권한을 다시 요청했다. 같은 카드를 확인한 뒤 Deny를 한 번 누르자 최종 권한은 비어 있었고 명령 실행·파일 변경은 모두 0건이었다. 123바이트 시험 파일의 해시도 그대로였다. [실제 구독 결과](https://github.com/jin-su-choi/work-system-app/issues/465)

질문 카드 시험 빌드 `998e3b6`에서 Chromium과 실제 로컬 런타임을 연결하고 Codex 요청을 표준 입출력 대역으로 보냈다. 실행 기기에서 질문과 MCP 폼에 답했고, 같은 계정의 다른 기기에서는 요청을 읽을 수 있었다. 재연결 뒤에는 철회된 카드가 사라졌고 비밀 답은 서버에 저장되지 않았다. 파일 변경 승인 카드와 응답 기록에는 같은 턴·항목의 파일별 Diff를 연결했고 DOM 검사에서 확인했다. [브라우저 인수](https://github.com/jin-su-choi/work-system-app/issues/496#issuecomment-7223298151) · [승인 카드의 Diff](https://github.com/jin-su-choi/work-system-app/issues/496#issuecomment-7223535378)

서명 시험본 0.1.386에서 개인 Codex 구독에 프롬프트를 한 번 보냈다. 공식 질문 카드에서 Maple을 선택하자 같은 턴이 Maple로 답하고 끝났다. 요청이 비차단(`isBlocking=false`)이어서 답을 고르는 동안에도 상태는 `running`이었다. 공식 실행 기록에는 명령 실행과 파일 변경이 모두 0건이다. [Default 모드 실구독 인수](https://github.com/jin-su-choi/work-system-app/issues/496#issuecomment-7223546744)

서명 시험본 0.1.396에서 개인 구독으로 Plan을 선택해 같은 절차를 확인했다. 입력창 선택과 공식 턴의 모드가 일치했다. 이번 질문은 차단 요청이어서 `waiting_input`에 머물렀고, 카드에서 Maple을 제출하자 원래 요청 ID 0에 응답한 뒤 같은 턴이 Maple로 끝났다. 명령과 파일 변경은 각각 0건이었다. 이 인수 시점의 공개 설치본은 0.1.373이다. [Plan 모드 실구독 인수](https://github.com/jin-su-choi/work-system-app/issues/496#issuecomment-7223998487)

서명 설치본 0.1.401에서는 통제된 하네스로 명령 승인, 파일 Diff를 읽고 거절, 턴의 입력 폼과 실행 후 도착한 세션 폼의 응답을 확인했다. 네 응답이 각각 원래 콜백에 도착했다. 다른 기기는 세션 폼을 읽을 수 있었고, 설치 앱에서 완료된 작업 기록을 다시 펼칠 수 있었다.

실행이 끝난 뒤 도착한 MCP 입력은 원래 기기와 하네스 세션에 연결한다. 서버·표준 입출력 검사에서 새 실행을 만들지 않고 콜백 한 번으로 응답했고, 기기를 종료하자 다른 로그인 세션에서도 요청이 만료됐다. 내 AI 스레드의 일반 답글과 사이드 채팅 구분은 실행 기록·요청 화면 인수 다음 순서다. [세션 요청 인수](https://github.com/jin-su-choi/work-system-app/pull/534) · [사이드 채팅](https://github.com/jin-su-choi/work-system-app/issues/511)

흐름 2의 첨부는 두 계정 Chromium에서 붙여넣기 중 커서를 옮겨도 원래 자리에 들어가고, 클릭으로 오른쪽 파일 탭, 길게 누르기로 Drawer가 열리는 것을 확인했다. 원글을 볼 수 없는 계정은 공유 카드에서 파일명을 받지 않고 원본 API도 404였다. [첨부 입력과 보기](https://github.com/jin-su-choi/work-system-app/pull/421)

DM 메뉴·새 대화·본문, Notifications 목록·알림 수준, Threads·Sent·Later 목록은 디자인 컴포넌트를 렌더한다. 알림 헤더는 [#279](https://github.com/jin-su-choi/work-system-app/pull/279)에서 공통 설정 Dialog에 연결했고, Later의 우클릭 메뉴도 완료·복귀 명령에 연결됐다. 채널·DM 헤더 Search와 ⌘F, Later 우클릭 완료·복귀, 알림 헤더에서 설정 열기를 실제 두 계정 Chromium으로 확인했다. 분할·플로팅에서 포커스된 프레임에만 검색이 열렸다. [#402 인수 결과](https://github.com/jin-su-choi/work-system-app/pull/402) 검색 화면은 [#278](https://github.com/jin-su-choi/work-system-app/pull/278)로 연결했고 초대 수락 뒤 검색으로 돌아와 참여하는 경로까지 확인했다. Models와 Usage는 실제 Chrome에서 기본 모델의 삭제·개인 전환 제한과, 등록자가 저장한 월 한도를 서버에서 다시 읽어 확인했다. Agents 본화면, 활동과 채널 선택은 연결이 남았다. [Models와 Usage 인수](https://github.com/jin-su-choi/work-system-app/pull/455)


## 엔지니어 작업 배정

P-113·P-115에 따라 독립 개발은 병렬로 진행하되 엔지니어 8개 역할이 7개 실행 자리를 나눈다. 각 담당자는 자리가 있을 때 다음 단위를 이어간다. 공용 검증 잠금, 리드 검수, 설치본 인수가 겹칠 때 흐름 번호가 빠른 작업에 우선권을 준다.

| 담당 | 현재 작업 | 다음 작업 |
|---|---|---|
| 대화 | #496의 공용 원글·답글 입력창과 피드 행을 로컬 화면에 연결. [사이드 채팅](https://github.com/jin-su-choi/work-system-app/issues/511)의 두 작성 모드·중첩·답글 행. #496의 턴 없는 MCP 카드는 #546에서 두 기기로 확인했다. | [공유 진입점과 모델 Breadcrumb](https://github.com/jin-su-choi/work-system-app/issues/551), P-110 입력창 결선, 흐름 2의 남은 대화 기능 |
| 로컬 | #496 설치 앱의 Private AI 상세를 공용 스레드 화면에 연결하고 동기화 전후의 승인과 답글을 확인. #511의 독립 자식 세션과 함께 검증 | 실행 경험 순서 2의 프롬프트 설정·계획·추가 지시·대기열, Claude Code, 개발 모드 플러그인 |
| 서버 | #511 자식 원글 저장과 다른 기기 복원, 현재 권한 재확인 | 포함 패키지 자동 등록의 남은 계약, 런타임 권한, [DB 이전 리허설](https://github.com/jin-su-choi/work-system-app/issues/235) |
| 셸 | [플러그인 실행 틀과 브리지](https://github.com/jin-su-choi/work-system-app/pull/310), 화면·프레임의 공용 슬롯 | Custom Apps와 관리 동작, 플로팅 헤더의 클릭·키보드 검증(#529) |
| 편집기 | [P-110 슬래시 메뉴](https://github.com/jin-su-choi/work-system-app/issues/538)의 Commands·Skills·Blocks와 기기별 제공 조건 | [Markdown 플러그인](https://github.com/jin-su-choi/work-system-app/pull/394)과 #277 |
| 프로젝트 | [불변 커밋의 PR 파일](https://github.com/jin-su-choi/work-system-app/issues/253), 커밋 고정 설치와 Update·Restore 소비 경로. 단일 브랜치 변경 목록 #498은 완료했다. | 데이터 PR의 권한별 표시·적용·완료 차단을 서버 응답과 연결 |
| 배포 | #546이 들어간 서명 설치본에서 명령·파일 승인, MCP 카드와 작업 기록을 확인한 뒤 자동 갱신 게시 및 복원 | [릴리스에 Markdown·Media·PDF 포장](https://github.com/jin-su-choi/work-system-app/pull/379), 세 패키지의 실제 빌드 결과 인수 |
| 계정·리뷰 | [개인 모델 등록](https://github.com/jin-su-choi/work-system-app/issues/193)과 #254의 기기 저장·서버 메타데이터 분리 | 신규 PDF 패키지의 File·Preview·Global, 이후 #224의 설정·가입·재설정. 운영 초대자 이름 #225는 확인했다. |

리드는 완료 보고가 들어오면 다음 작업을 배정한다. 정기 확인에서도 세션 상태와 미완료 Issue를 대조한다. 제품 동작 인수 후 설치본을 게시한 때에는 다운로드와 기존 등록·프레임 복원을 확인하고 사용자에게 안내한다.

## 분담

아래에서 기능 이름은 서버의 `apps/server/src/modules/<기능>`, DB의 `packages/db/src/schema/<기능>.ts`, 계약의 `packages/protocol/src/<기능>.ts`, 웹의 `apps/web/src/features/<기능>`을 가리킨다.

| 세션 | 소유 경로 | 첫 인수 조건 | 상태 |
|---|---|---|---|
| 엔지니어 리드 | 루트 설정, docs, tests/e2e, 모듈 등록 파일 | 등록 지점과 검사 절차 제공, 두 계정 E2E | [Chrome 두 세션 초대·가입 및 Private 공개 검사 2건 통과](https://github.com/jin-su-choi/work-system-app/pull/41) |
| 서버 기반과 계정 | apps/server 및 packages/db·protocol의 공통 기반, 계정 서버 명령, context 기능 | DB 재시작, 최초 소유자와 초대 가입, HTTP·MCP·WS 권한 검사 | [실제 Postgres 계정·초대·동기화 병합](https://github.com/jin-su-choi/work-system-app/pull/51) |
| 계정 설정과 초대 화면 | apps/web/src/features/account | 소유자 생성, 초대, 가입, Members 실시간 반영 | [계정 화면 병합](https://github.com/jin-su-choi/work-system-app/pull/49), 두 계정 화면 확인 |
| 웹 셸과 기능 연결 | apps/web의 공통 코드와 셸 | 로그인 전후 전환, 사이드바, 분할·탭 이력, 기능 등록 | [웹 진입점과 기능 계약 병합](https://github.com/jin-su-choi/work-system-app/pull/25), 탭 배치 구현 중 |
| 채널과 스레드 | conversations 기능 | 채널·답글·Private 공개 전환 | [채널과 스레드 명령](https://github.com/jin-su-choi/work-system-app/pull/23)·[비공개 동기화](https://github.com/jin-su-choi/work-system-app/pull/39) 병합, 화면 연결 중 |
| 프로젝트 Issue와 PR | projects 기능 | 저장소 연결, Issue 지정부터 GitHub PR 리뷰·병합까지 | [GitHub App 연결](https://github.com/jin-su-choi/work-system-app/pull/26)·[Issue](https://github.com/jin-su-choi/work-system-app/pull/31)·[프로젝트 구성원 동기화](https://github.com/jin-su-choi/work-system-app/pull/42) 병합, PR 구현 중 |
| 로컬 Git와 Agent | apps/local, 웹 features/local | 사용자가 연결한 폴더에서 Git 상태와 Codex 실행·재개 | [Git 변경 선택](https://github.com/jin-su-choi/work-system-app/pull/11)·[비공개 대화 저장](https://github.com/jin-su-choi/work-system-app/pull/36) 병합, 하네스 연결 중 |
| Markdown 표시와 블록 편집기 | packages/markdown, packages/editor, tests/e2e/project-flow, search 기능 | Markdown의 편집·저장·재표시 | [브라우저 검증과 스타일 수정](https://github.com/jin-su-choi/work-system-app/pull/55), [Issue·PR 통합 검사](https://github.com/jin-su-choi/work-system-app/pull/94) 및 [검색 Chromium 검사](https://github.com/jin-su-choi/work-system-app/pull/152) 통과 |
| Mac mini 배포와 데스크톱 | ops, apps/desktop | main 자동 갱신, LAN 접속, Apple Silicon 설치본 | [자동 배포와 운영 계정 준비](https://github.com/jin-su-choi/work-system-app/pull/58), LAN 응답 확인 |
| 디자인 | packages/ui | 공통 토큰과 표시 컴포넌트 제공 | [스레드 패턴](https://github.com/jin-su-choi/work-system-app/pull/10)·[입력창](https://github.com/jin-su-choi/work-system-app/pull/37) 병합, [Storybook 미리보기](https://github.com/jin-su-choi/work-system-app/pull/29) 공개 |

## 구조 결정

Hono가 HTTP 요청을 받고 HTTP와 MCP가 같은 zod 명령과 처리기를 호출한다. Private 스레드와 Agent 대화는 로컬에 먼저 기록한다. 로컬 저장 직후 서버에 동기화하며 작성자만 다른 기기에서 읽을 수 있다. 조직의 GitHub App과 구성원 계정을 연결하고 소유자가 첫 공용 모델을 등록하면 워크스페이스를 사용한다. 공용 구독은 관리자가 서버 전용 Codex에 로그인하는 방식으로 연결하며 API Key·Local LLM도 지원한다. 운영 서버는 외부 또는 내장 Postgres를 쓰며 단일 연결 DB 검사에는 PGlite를 허용한다. 동시 접속과 재시작 검사는 실제 Postgres에서 한다.

## 검증 순서와 작업 환경

편집기 Chromium 검사와 초대·가입 E2E를 마쳤다. E2E에서 실제 Postgres·브라우저·앱 서버를 사용하고 공용 모델은 로컬 HTTP 대역으로 등록했다. 두 계정의 Members 화면 갱신을 브라우저에서, 원글만 공개했을 때의 답글 격리를 명령 API에서 확인했다. 두 브라우저에서 채널 원글과 분할 스레드의 답글이 새로고침 없이 전달되는 것을 확인했다. 같은 계정의 별도 세션에서도 비공개 원글과 답글을 읽을 수 있었다. 각 패키지 검사는 담당자가 병행한다.

Mac mini의 터널은 사용자가 지정한 고정 도메인을 사용하며 요청의 Origin을 서버까지 전달한다. 서버는 설정된 HTTPS origin을 확인한다. 운영 점검 절차는 [터널과 공개 주소 전환](../ops/README.md)에 있다.

## 통합 순서

1. 흐름 1. 두 계정의 대화를 확인한 뒤 같은 스레드에서 로컬 Agent 작업, Issue 지정, 브랜치 변경, PR 작성·리뷰·병합까지 이어간다.
2. 흐름 2. DM, 알림, 읽지 않음 표시, Threads·Sent·Later, 검색과 Reviews를 확인한다.
3. 흐름 3. 파일 트리·댓글·로컬 변경 표시는 먼저 검사한다. 파일 보기·문서 편집은 아래 세 기본 플러그인의 화면으로 인수한다.
4. 흐름 4. 공통 런타임·브리지 → Media(이미지·동영상·오디오) → Markdown → PDF → 플러그인 화면으로 흐름 3 인수 → CRM 순으로 진행한다. 계정·리뷰 담당이 `plugins/pdf`를 만들고 파일 담당이 프로젝트 파일·첨부 읽기를 연결한다. 서버는 설치·격리·권한, 웹 셸은 Custom Apps와 iframe 브리지, 로컬은 Dev 모드·파일 트리·댓글, 프로젝트는 병합 커밋과 변경 묶음, 편집기는 Markdown·임베드·CRM 예제를 맡는다. [단계별 경로와 통과 조건](architecture.md#설치형-플러그인)
   - Media는 File·Preview를 제공한다. 패키지 파서에서 이미지 9종과 영상 4종을 확인했고, 메시지 대역에서 주소 갱신 후 재생 위치가 유지됐다. 설치한 iframe에서의 재생과 Open with는 공통 브리지 연결 후 검사한다. [Media 패키지](https://github.com/jin-su-choi/work-system-app/pull/381) · [셸·서버·로컬 호출 계약](https://github.com/jin-su-choi/work-system-app/issues/228#issuecomment-7218584655)
5. 흐름 5. 제품 테이블의 내부 스키마 이전은 흐름 4 동안 복제본에서 검증하고 첫 사용자 Table을 열기 전에 배포한다. Structured Data의 서버 계약·UI·데이터 PR 개발과 복제본 리허설은 앞 흐름의 인수 중에도 진행한다. 공용 자원을 쓰는 최종 인수 순번은 흐름 5다. [이전 순서와 검증](architecture.md#structured-data에-앞선-db-이전)
