# Work System 앱 저장소

## Repository language

Write all new repository content in English, including branch names, commit subjects and bodies, issues, pull requests, reviews, comments, documentation, changelogs, and release titles and notes. This also applies to templates and automated output. Keep intentionally localized resources in their target language.

Check the final squash or merge commit message before merging and the generated release notes before publishing.

## Project

Work System의 앱 코드다. Work System은 사람과 AI Agent가 같은 스레드에서 논의하고, 그 논의가 Issue와 PR을 거쳐 파일과 데이터에 반영되는 과정을 한곳에 남기는 self-hosted 협업 도구다.

제품 기획과 디자인 문서는 볼트 저장소 `/Volumes/Samsung SSD 980 PRO 1TB Media/work-system`에 있다. 이 문서에서는 볼트라고 부른다. 볼트는 Obsidian이 1분마다 자동 커밋하므로 볼트 안에서 git 명령으로 커밋하거나 브랜치를 바꾸지 않는다.

## 먼저 읽을 것

1. 이 파일과 [docs/architecture.md](docs/architecture.md)
2. 맡은 작업의 지시문에 적힌 볼트 문서. 제품 요약은 볼트의 `docs/PM/제품 방향.md`, 기획 원본은 `docs/상세 기획`, 디자인 기준은 `docs/디자인`이다.
3. 볼트의 `docs/기술 문서/오픈소스 활용 기준.md`

## 목표

v0.1을 하루 안에 실사용할 수 있게 만드는 것이 목표다. 여러 세션이 같은 저장소에서 동시에 개발한다. 동작하는 작은 단위를 빨리 main에 넣고, 다른 세션이 그 위에서 이어 가게 한다.

## 역할

| 역할 | 맡는 것 |
|---|---|
| 사용자 | 제품의 주인이다. 방향과 QA 모두 PM과 이야기한다. |
| PM | 제품 방향, 범위와 우선순위, 기획, 디자인 방향을 정한다. 기획·디자이너·엔지니어 세션에 직접 일을 배정하고, 작업 분담과 검사 순번을 조정한다. 엔지니어 리드 역할은 없다(P-237). |
| 엔지니어 | PM이 맡긴 경로 안에서 기능을 만들고, 지시문이 허락한 범위에서 병합한다. |
| 디자이너 | `packages/ui`의 토큰, 컴포넌트, 패턴, 화면을 만든다. |

## 작업 방식

1. 지시문에 적힌 소유 경로 안에서만 파일을 만들고 고친다. 다른 세션이 소유한 경로를 고쳐야 하면 직접 고치지 않고 GitHub Issue로 요청한다. 레지스트리에 한 줄을 등록하는 것처럼 architecture 문서가 허용한 수정은 예외다.
2. 세션의 worktree에서 `feat/`, `fix/`, `refactor/`, `chore/`, `docs/`, `test/`로 시작하는 브랜치를 쓴다. 브랜치 이름에 codex 같은 도구 이름을 넣지 않는다.
3. 동작하는 단위가 되면 바로 main에 넣는다. 순서는 다음과 같다.
   1. `git fetch origin && git rebase origin/main`
   2. `pnpm install` 뒤에 고친 패키지의 `pnpm --filter <패키지> check`
   3. 브랜치를 push하고 `gh pr create`로 PR을 만든 뒤 `gh pr merge --squash --delete-branch`로 병합한다. main이 다른 worktree에 열려 있어 로컬 브랜치 정리만 실패하면 GitHub에서 PR 병합 여부를 확인하고, 해당 main 체크아웃은 배포에 쓰지 않는다.
4. `pnpm-lock.yaml`이 충돌하면 main의 파일을 받은 뒤 `pnpm install`로 다시 만든다.
5. Start each commit subject and PR title with `feat:`, `fix:`, `refactor:`, `chore:`, `docs:`, `test:`, or `ci:`. Keep tool branding out of PR titles and descriptions. Include before and after screenshots for UI changes whenever practical.
6. PR을 넘기기 전에 아래 "넘기기 전 자체 검수"를 모두 마친다.

## 넘기기 전 자체 검수

PR은 스스로 완성하고 검수한 뒤에 넘긴다. 검토에서 지적받아 고치는 왕복은 낭비다(P-180, 볼트 `AGENTS.md`의 같은 절). 아래 여섯 가지를 모두 마친 PR만 넘긴다.

1. 지시문의 항목과 근거를 하나씩 결과와 대조한다. 근거는 명세의 규칙 번호(예: 05 DM-16, 07 PX-14), 결정 기록의 P 번호, 기준 화면(Storybook 스토리와 디자이너가 보낸 연결 지점), 사용자의 말이다. PR 본문에 규칙 번호마다 구현한 곳과 확인한 방법을 적는다. 빠진 항목이 있으면 넘기지 않는다.
2. 고친 패키지의 check에서 멈추지 않고 실제 경로로 돌린다.
   - 서버 명령은 통합 검사나 두 계정 HTTP로 권한, 오류, 이벤트까지 확인한다.
   - 서버 명령이 행 잠금, advisory 잠금, `ctx.emit`(workspaces 행 갱신)을 함께 쓰면 잠금 순서를 확인한다. 폴더나 부모처럼 넓은 잠금을 먼저 잡고 행을 다시 읽는다. 다른 명령이 반대 순서로 잡을 수 있는 행은 첫 emit보다 먼저 잠근다. 겹칠 수 있는 두 명령을 엇갈리게 실행하는 통합 검사로 교착(40P01)이 없음을 확인한다(#1353, #1399, #1406).
   - 로컬 명령은 실제 Runtime이나 하네스 대역으로 처음부터 끝까지 부른다.
   - 화면은 브라우저나 서명 앱에서 열어 세 폭(1424, 710, 480), 플로팅과 Drawer, 라이트와 다크, 긴 글자, 빈 상태, 오류 상태를 본다. 공용 검증 잠금은 PM이 조정한 순번으로 쓴다.
   - For screens that require the local runtime, start with jsdom or server rendering. List checks that require a signed build under “Verify on the signed build” in the PR description. The PM includes them in the next acceptance run.
3. 결함을 고치면 같은 판정, 같은 함수, 같은 문구를 쓰는 다른 화면과 명령을 `rg`로 찾는다. 같은 원인이면 함께 고치고, 고치지 않은 곳은 PR 본문에 목록으로 적는다.
4. 바꾼 것이 닿는 곳을 같은 작업에서 맞춘다. protocol 필드를 바꾸면 서버, 로컬, 웹의 호출부를 고치고, 동작을 바꾸면 테스트와 `docs/` 문서와 `.qa` 실행기를 함께 고친다. 명세, 디자인, 다른 세션이 소유한 파일에 닿으면 PR 본문에 담당과 할 일을 적고 PM에게 알린다.
5. 아는 결함을 남긴 채 넘기지 않는다. 범위 밖이라 남기는 것은 이유와 담당을 적는다.
6. 보고에는 확인한 방법, 가정, 확인하지 못한 것을 적는다. 되돌려 받은 지적은 원인을 한 줄로 적고 같은 종류를 다시 만들지 않는다.

## 기획에 답이 없을 때

사용자가 정한 원칙은 다음과 같다.

- 상세 기획을 그대로 구현한다. 개발이 쉽다는 것은 결정의 기준이 아니다. 구현이 어렵다는 이유로 기획과 다르게 만들거나 기능을 줄이지 않는다.
- 상세 기획에 적힌 내용과 다르게 만들어야 하는 사정이 생기면 스스로 정하지 않는다. 볼트의 `docs/PM/개발 질문.md` 표 맨 아래에 한 줄로 추가하고, 그 부분을 뺀 나머지를 먼저 진행한다. PM이 사용자에게 묻고 답을 전한다.
- 기획에 없는 세부는 볼트의 `docs/개괄.md`의 방향에 가장 맞고 좋은 소프트웨어가 되는 쪽으로 정하고 보고의 가정 항목에 적는다. 같은 문제를 잘 푼 제품(Slack, Linear, GitHub, Codex)의 동작이 기준이 된다.

## 질문과 결정

사용자가 2026년 11월 27일에 정했다.

- 사용자에게 묻는 세션은 PM뿐이다(P-237). 그 밖의 세션은 사용자에게 묻지 않는다. 질문 도구로 사용자에게 묻지 않고, 사용자의 확인을 기다리며 턴을 끝내지 않는다.
- PM이 사용자에게 질문 카드를 보내면 사용량이 들지 않는 타이머로 30분까지 기다린다. 기다리는 동안 다른 일로 깨어나면 그 일을 처리하고 남은 시간만큼 다시 기다린다. 30분까지 답이 없으면 질문과 선택지를 번호와 함께 모두 글로 적은 답변으로 턴을 끝낸다. 사용자는 나중에 그 답변에 주석으로 답한다(P-211).
- 엔지니어, 디자이너, 기획 모두 PM에게 묻는다. `send_message_to_thread`로 PM 세션(threadId `01a21bfc-0270-71a2-a7d1-16af138b91c7`)에 메시지를 보낸다. 결정이 필요한 것만 모아서 한 번에 보낸다.
- `send_message_to_thread`의 model과 thinking은 받는 세션의 설정을 바꾼다(P-196, P-219, P-220). PM에게 보낼 때는 두 값을 생략한다. 그 밖의 세션에 보낼 때는 볼트 `docs/PM/작업 현황.md`의 "세션 모델" 절에 적힌 전체 이름만 넣는다.
- P-232 기간에는 수동 작업, 하위 에이전트, 예약 작업과 리뷰에 GPT만 사용한다. Gemini(`agy`)·Claude 작업과 외부 모델 자동 대체는 중지한다. 제품이 지원하는 모델과 사용자의 등록 설정은 유지한다.
- PM은 `gpt-6.2-astra` `ultra`를 쓴다. 요구 동작과 완료 조건이 분명한 기능은 첫 구현부터 검수·병합까지 `gpt-6.2-sol` `high`가 맡고, 여러 모듈의 계약이나 실패 복구를 설계하는 단위는 `gpt-6.2-astra` `high`가 맡는다. P-231의 Sol 목표는 개별 GPT 엔지니어 응답의 30~40%이며 PM·기획은 집계에서 제외한다.
- PM, 기획, 엔지니어는 GPT 주간 한도를 함께 쓴다. PM이 `session_health.py`의 GPT 주간 사용량을 보고 90%에 닿으면 배정을 조정한다. 100%까지 쓰되 한도 오류로 턴이 끝나면 새 배정을 중단하고 보고함에 재개 지점을 적는다. `halted=True`는 무료 초기화 설정이다.
- P-232 기간 앱의 실모델 시험은 P-222에서 승인한 GPT 6.1 Terra 범위에서 진행한다. 실제 하네스 모델 목록의 식별자를 영수증에 적고, 실패 원인은 같은 모델의 기록으로 확인한다.
- 작업 세션이 PM 세션에 메시지를 보내는 때는 결정이 없으면 일이 막힐 때, 사용자에게 알려야 하는 일(게시, 운영 변경), 장애, 맡은 일이나 단계가 끝났을 때다(P-200, P-237). 완료 보고는 브랜치와 SHA 또는 PR, 확인한 것, 가정, 확인하지 못한 것을 한 메시지로 보내고 같은 내용을 볼트 `docs/PM/보고함`의 자기 파일에 적는다. 진행 중의 알림은 보내지 않고 보고함에만 적는다. 결정을 물을 때는 모아서 한 메시지로 보내고 선택지와 추천을 붙인다.
- PM이 결정한다. 답을 기다리는 동안에는 가정을 정해 나머지 작업을 계속하고, 가정을 보고에 적는다.

## 코드 규칙

- TypeScript는 strict로 쓴다. `any`와 타입 단언으로 오류를 덮지 않는다.
- 서버의 기능은 명령으로 만든다. 명령 하나가 입력 검증(zod), 권한 검사, 실행, 이벤트 발행을 모두 포함한다. 화면과 MCP는 같은 명령을 호출한다.
- 화면은 `packages/ui`의 컴포넌트와 토큰으로 만든다. 색, 간격, 글자 크기를 임의의 값으로 쓰지 않는다. 필요한 컴포넌트가 없으면 기능 폴더에 만들고 디자인에 요청한다.
- Use English for identifiers, code comments, and UI copy.
- 테스트는 사용자가 보는 동작을 기준으로 쓴다. 테스트를 위한 임시 파일은 작업이 끝나면 지운다.
- 요청받지 않은 기능, 설정, 문서를 만들지 않는다.

## 오픈소스 활용

기능을 만들기 전에 볼트의 `submodules`와 `docs/참고 자료`에서 같은 기능의 구현을 먼저 찾는다. MIT와 Apache-2.0 코드는 그대로 가져와도 된다. 가져온 파일은 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)에 원본 프로젝트, 경로, 커밋, 라이선스를 적는다. AGPL과 GPL 코드는 가져오지 않는다. macro(AGPL-3.0)는 구조와 동작만 참고한다.

## 자원 제한

모든 세션이 메모리 16GB의 Mac mini 한 대에서 돈다. 내장 디스크의 여유는 30GB다.

- P-198에 따라 Mac 전체에서 동시에 턴을 도는 세션은 10개까지다. 엔지니어와 하위 작업자가 7개, PM 쪽(PM, 디자이너, 기획, 보조)이 3개다. 계정·리뷰 담당도 엔지니어 수에 포함한다.
- 무거운 명령은 Mac 전체에서 동시에 셋까지다. 공용 잠금 안의 하나와 잠금 밖의 두 자리이고, `scripts/run-exclusive.py`가 이 수를 지킨다.
  - 브라우저 검증, Storybook 빌드와 검사, 서명 앱 실행, 패키징: `python3 scripts/run-exclusive.py <명령> [인자...]`(공용 잠금)
  - install, 타입 검사, lint, 테스트, 빌드, 패키지 check: `python3 scripts/run-exclusive.py --slot <명령> [인자...]`(잠금 밖 두 자리). 예: `python3 scripts/run-exclusive.py --slot pnpm --filter @work-system/web check`
  - 서명 후보의 인수와 게시: `python3 scripts/run-exclusive.py --priority <명령> [인자...]`. 공용 잠금을 기다리는 다른 명령보다 먼저 잠금을 받는다(P-202).
  - 메모리 수준(`kern.memorystatus_level`)이 35 아래면 잠금 밖 두 자리는 새 명령을 받지 않는다. 공용 잠금과 두 자리가 모두 비어 있으면 기다리던 `--slot` 명령 하나가 공용 잠금을 잡고 돈다. 어떤 상태에서도 무거운 명령 하나는 돈다(P-202).
  - 잠금과 자리는 명령과 그 명령이 띄운 프로세스가 모두 끝나면 바로 풀린다. 남은 자식 프로세스(서버, 브라우저)가 있으면 계속 잡고 있으므로 검사가 끝나면 종료한다. 잡고 있는 프로세스는 `lsof ~/Library/Caches/work-system/*.lock`으로 찾는다.
  - 기다리는 명령은 1분마다 무엇을 기다리는지(잡고 있는 명령과 pid, 메모리 수준)를 stderr에 출력한다. 10분을 넘기면 `~/Library/Caches/work-system/long-waits.log`에 한 줄을 남기고, PM이 점검 때 원인을 푼다.
  - 이미 잠금이나 자리를 잡은 명령 안에서 다시 부르면 기다리지 않고 그대로 실행한다. 여러 단계를 함께 검사할 때는 가장 바깥 명령 한 번만 감싼다.
  - 잠금이나 자리를 잡으면 명령을 실행하기 전에 SIGKILL로 끝난 postmaster가 남긴 SysV 공유 메모리를 지운다(내 소유, 붙은 프로세스 0, 만든 프로세스 없음, 56바이트). Mac의 한도는 32개이고 차면 새 PostgreSQL이 shmget ENOSPC로 뜨지 못한다. 검사에서 PostgreSQL을 끝낼 때 SIGKILL 대신 SIGTERM·SIGINT, 마지막으로 SIGQUIT를 쓴다.
- 한 세션에서 install, 타입 검사, 테스트, 빌드, Storybook, 브라우저 검사 중 하나만 실행한다. 명령이 갑자기 종료되면 `~/Library/Application Support/Work System/PM/mem-guard/guard.log`에서 해당 시각의 `kill` 기록을 확인하고 메모리가 회복된 뒤 재개한다.
- PM이 브라우저 검증, Storybook 검수와 전체 빌드의 순서를 조정한다. 순서를 지키는 수단은 그대로 `scripts/run-exclusive.py`이고, 모든 worktree가 한 잠금과 두 자리를 공유한다.
- dev 서버와 Storybook, watch 프로세스는 검사가 끝나면 종료한다. Mac mini에 상시 실행하는 앱은 운영 서버 하나다.
- 고정 포트를 쓰지 않는다. 빈 포트를 받아 쓴다.
- 테스트는 `vitest --maxWorkers=2`, Playwright는 worker 1개로 실행한다.
- Rust와 Tauri 빌드는 데스크톱을 맡은 세션만 한다.
- 저장소 경로에 공백이 있을 수 있다. 스크립트에서 경로를 항상 따옴표로 감싼다.

## 운영 서버

운영 서버는 `~/Library/Application Support/Work System/Server`에서 돈다. 이 폴더는 배포 담당만 다룬다.

- 운영 데이터 폴더(`Server/db/*`)와 그 PostgreSQL 클러스터에 worktree의 코드로 연결하지 않는다. `openDatabase`는 연결할 때 DB를 그 코드의 스키마로 맞추므로, 조회만 하려던 연결도 운영 DB를 바꾼다. `PGOPTIONS`의 읽기 전용 설정은 이 경로에 적용되지 않는다. 12월 1일 21시 36분에 병합 전 브랜치의 `openInstalledDatabase()`로 운영 DB에 연결한 일이 9분 동안 운영 서버를 멈추게 했다.
- 운영 데이터를 봐야 하면 PM에게 요청한다. 배포 담당이 `cp -c`로 만든 사본을 운영 판의 코드(`Server/releases/<active.json의 sha>`)로 열어 읽는다.
- `Server` 아래 상태 파일(`active.json`, `previous.json`, `pending.json`, `failed.json`), 설치된 `service.py`, LaunchAgent는 바꾸지 않는다. 운영 설치와 되돌리기는 `ops/README.md`의 절차로 배포 담당이 한다.

## 보고

작업을 마치면 최종 답변을 다음 순서로 짧게 쓴다.

1. 결과: 병합한 PR과 동작을 확인한 방법
2. 가정: 기획에 없어 정한 것
3. 요청: 다른 세션이나 PM에게 필요한 것
4. 확인하지 못한 것과 남은 일
