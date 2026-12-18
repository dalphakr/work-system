<h1 align="center">
  <img src="docs/assets/work-system.png" width="40" height="40" align="top" alt="">
  Work System
</h1>

<p align="center">
  <strong>사람과 AI Agent가 함께 일하는 협업 도구입니다.</strong><br>
  Mac이나 팀 서버에 직접 설치하고, 채팅부터 Git 리뷰와 PostgreSQL 편집까지 한 앱에서 처리하세요.
</p>

<p align="center">
  <a href="#시작하기">시작하기</a> ·
  <a href="https://work-system.dalpha.so/ko/">데모</a> ·
  <a href="https://work-system.dalpha.so/ko/docs/">사용 가이드</a> ·
  <a href="CONTRIBUTING.md">기여 방법</a> ·
  <a href="README.md">English</a>
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/workspace-ko-dark.png">
  <img width="100%" src="docs/assets/workspace-ko.png" alt="Work System 분할 화면. 왼쪽에는 프로젝트 채널이, 오른쪽에는 Agent가 릴리스 노트와 이슈 현황을 검토한 답글이 열려 있습니다.">
</picture>

## Work System을 만든 이유

팀 채팅에서 방향을 정하고, 한 사람이 AI와 여러 대안을 검토한 뒤 PR을 엽니다. 리뷰어는 무엇이 바뀌었는지 볼 수 있지만 왜 다른 대안을 포기했는지는 개인 AI 세션에 남아 있습니다.

Work System에서는 **팀의 스레드가 곧 Agent의 작업 세션입니다.** 논의하던 자리에서 Codex나 Claude Code를 부르면 Agent는 앞선 대화를 참고해 내 Mac의 Git 작업 폴더에서 일합니다. 답글과 작업 기록 중 어디까지 공유할지는 직접 정합니다. 합의한 답글을 이슈로 만들고 같은 스레드에서 PR을 열면 리뷰어도 결정의 근거를 따라갈 수 있습니다.

## 주요 기능

- **[팀 대화에서 Agent와 작업하기](#대화-agent-git)** · 팀 메시지나 파일 댓글에서 비공개로 작업을 시작하고, 동료에게 필요한 부분을 공개합니다.
- **[데이터베이스 변경도 코드처럼 리뷰하기](#데이터베이스-변경-pr)** · 행과 셀, 테이블 구조의 변경을 파일과 함께 검토하거나 데이터만 담은 PR을 엽니다.
- **[Markdown으로 대시보드 만들기](#markdown에서-실행하는-sql)** · 문서에 SQL을 넣어 표와 차트를 그립니다. PR 본문에서는 제안한 변경이 수치에 미칠 영향도 미리 봅니다.
- **[팀 전용 도구 만들기](#플러그인과-커스텀-파일-확장자)** · ChatGPT 플러그인 형식으로 스레드 안에 위젯을 넣고, Git 폴더에 전용 확장자와 편집 화면을 붙입니다.

## 시작하기

한 대의 Mac에서 시작하려면 **Work System Server**를 설치하세요. 앱과 서버, PostgreSQL이 함께 들어 있습니다. 데스크톱 앱은 **Apple Silicon Mac과 macOS 15 이상**에서 실행됩니다.

| 사용 환경 | 최신 버전 다운로드 | 첫 단계 |
| --- | --- | --- |
| 혼자 쓰거나 Mac 한 대를 팀 서버로 사용 | [Work System Server](https://github.com/dalphakr/work-system/releases/latest/download/Work-System-Integrated-macOS-arm64.dmg) | [워크스페이스 만들기](https://work-system.dalpha.so/ko/docs/start/create/) |
| 기존 팀에 참여 | [Work System](https://github.com/dalphakr/work-system/releases/latest/download/Work-System-macOS-arm64.dmg) | [초대 링크 열기](https://work-system.dalpha.so/ko/docs/start/join/) |
| Linux에서 팀 서버 운영 | [Docker 빌드 파일](https://github.com/dalphakr/work-system/releases/latest/download/Work-System-Server-Docker.tar.gz) | [서버 실행](https://work-system.dalpha.so/ko/docs/hosting/docker/) 후 Mac 접속용 앱에서 설정 코드 입력 |

새 워크스페이스를 만들 때는 채널 요약과 PR 설명에 쓸 [공용 모델](https://work-system.dalpha.so/ko/docs/agents/models/)을 연결합니다. 구독 계정, API 키 또는 로컬 모델을 사용할 수 있습니다.

### 설치 후 첫 작업

- **새 워크스페이스에서** 채널이나 나와의 DM에 [첫 글](https://work-system.dalpha.so/ko/docs/start/first-thread/)을 쓰고 답글별로 주제를 나눠 보세요. GitHub 계정이 없어도 됩니다.
- **[Codex나 Claude Code를 연결](https://work-system.dalpha.so/ko/docs/agents/local/)했다면** 답글에서 **Write with AI**를 선택하고 “합의한 내용과 아직 정하지 못한 일을 나눠 줘”라고 요청해 보세요.
- **[프로젝트 폴더를 연결](https://work-system.dalpha.so/ko/docs/projects/setup/)했다면** 스레드 옆에 문서를 열고 Agent에게 합의한 내용과 다른 부분을 찾아 [수정안을 제안](https://work-system.dalpha.so/ko/docs/start/first-change/)해 달라고 해보세요.

## 대화, Agent, Git

- **공개 범위 선택** · 공개 스레드에서도 로컬 Agent와 나눈 대화는 [비공개로 시작](https://work-system.dalpha.so/ko/docs/threads/private/)합니다. 글 하나만 공개하거나 그 아래 답글을 함께 공개할 수 있습니다. 공개된 스레드에서는 팀이 연결한 [클라우드 Agent](https://work-system.dalpha.so/ko/docs/agents/cloud/)를 멘션해 부를 수 있습니다.
- **Agent가 받은 맥락 확인** · 답글에서 [Context](https://work-system.dalpha.so/ko/docs/agents/context/)를 열면 Agent에게 전달된 채널 요약과 글을 볼 수 있습니다. 읽은 파일과 실행한 명령은 작업 기록에서 확인합니다.
- **로컬 Git 작업** · [GitHub 저장소를 연결](https://work-system.dalpha.so/ko/docs/projects/setup/)하고 [프로젝트의 글이나 답글을 이슈로 만듭니다](https://work-system.dalpha.so/ko/docs/projects/issues/). 내 Mac에서 수정한 내용을 확인하고 PR에 담을 변경만 골라 [리뷰를 요청](https://work-system.dalpha.so/ko/docs/projects/reviews/)하세요. 선택하지 않은 변경은 내 기기에 남습니다.
- **문장 단위 댓글** · 코드나 Markdown에서 구절을 선택하고 `⌘⇧M`을 눌러 [댓글 스레드](https://work-system.dalpha.so/ko/docs/files/comments/)를 엽니다. 인용문을 누르면 원래 위치로 돌아갑니다. [분할 화면이나 플로팅 탭](https://work-system.dalpha.so/ko/docs/navigation/tabs/)으로 대화와 파일을 함께 볼 수 있습니다.

## 데이터베이스 변경 PR

[Supabase의 테이블 편집기](https://supabase.com/docs/guides/database/tables)처럼 표에서 직접 셀을 편집하거나 SQL을 실행할 수 있습니다. [내장 DB와 외부 PostgreSQL](https://work-system.dalpha.so/ko/docs/data/databases/)을 모두 지원합니다.

**GitHub 계정이나 Git 저장소 없이도 [데이터 전용 PR](https://work-system.dalpha.so/ko/docs/data/changes/)을 만들고 병합할 수 있습니다.** 파일과 테이블을 함께 고쳤다면 같은 PR에 담아 검토하세요.

1. 이슈에서 셀을 편집하거나 SQL을 실행하고 [테이블 구조](https://work-system.dalpha.so/ko/docs/data/tables/)를 바꿉니다. 제출하기 전까지 변경 사항은 내 기기에 저장됩니다.
2. PR에 담을 표를 고릅니다. 리뷰어는 값이 어떻게 달라지는지 비교하고 특정 셀에 댓글을 달거나 수정을 요청할 수 있습니다.
3. 충돌을 해결하고 병합합니다. 이후 되돌릴 수 있는 변경은 **History → Revert**에서 원래 값으로 복원하는 수정안을 만들어 다시 검토할 수 있습니다.

[Entity](https://work-system.dalpha.so/ko/docs/data/entities/)는 고객 ID 같은 공통 키로 여러 표의 관련 행과 대화를 모아 줍니다. [Metric](https://work-system.dalpha.so/ko/docs/data/metrics/)으로 계산 방식을 한 번 정의하면 여러 보고서에서 같은 기준으로 지표를 집계할 수 있습니다.

## Markdown에서 실행하는 SQL

[Evidence](https://github.com/evidence-dev/evidence)처럼 Markdown과 SQL로 보고서를 만듭니다. 이슈가 있는 워크스페이스에서 아래 예제를 문서나 스레드에 붙여 넣으면 상태별 이슈 수가 막대그래프로 표시됩니다. 기본 제공 읽기 전용 뷰에서 각자 볼 권한이 있는 이슈만 집계합니다.

````markdown
```sql issues_by_status
SELECT status, count(*) AS total
FROM work_system.issues
GROUP BY status
ORDER BY total DESC, status
```

{% bar_chart data="issues_by_status" x="status" y="total" /%}
````

[쿼리 블록](https://work-system.dalpha.so/ko/docs/data/queries/)으로 표와 차트, 드롭다운을 만들 수 있습니다. 다른 쿼리에서는 `{{ issues_by_status }}`로 위 결과를 참조할 수 있습니다. PR에서 수정하는 테이블을 조회하면 PR 본문에서는 제안한 값이, 일반 스레드에서는 원본 값이 보입니다.

## 플러그인과 커스텀 파일 확장자

Work System은 [ChatGPT 플러그인 패키지 형식](https://developers.openai.com/plugins/build/plugins)을 그대로 사용합니다. 루트의 `plugin.json`에 앱 정보를 적고, `mcp.json`에 MCP 서버 설정을, `skills/`에 Agent가 따를 작업 지침을 넣을 수 있습니다. 위젯은 MCP Apps나 [`window.openai.callTool`](apps/web/src/features/plugins/openai-compat.js)을 통해 스레드 안에서 도구를 호출합니다.

[기본 제공 플러그인](plugins)으로 [Markdown](https://work-system.dalpha.so/ko/docs/files/markdown/), PDF, 이미지, 오디오와 영상을 열 수 있습니다. 팀이 만든 플러그인은 [프로젝트 폴더나 ZIP으로 배포](https://work-system.dalpha.so/ko/docs/plugins/manage/)합니다.

[커스텀 파일 확장자](https://work-system.dalpha.so/ko/docs/plugins/custom-files/)를 정의하면 Git 폴더 하나를 전용 편집기로 열 수 있습니다. 저장소에 두 가지 실행 예제가 들어 있습니다.

| 예제 | 디스크에 저장되는 형식 | 앱에서 할 수 있는 일 |
| --- | --- | --- |
| [CRM](apps/local/skills/work-system-plugin/examples/crm) | JSON 파일이 든 `.company` 폴더 | 고객 정보 편집, 영업 현황 조회, 스레드에 고객 카드 표시 |
| [Board](apps/local/skills/work-system-plugin/examples/board) | SQLite DB가 든 `.board` 폴더 | Todo, Doing, Done 사이에서 카드 이동 |

<details>
<summary>커스텀 .campaign 파일로 만든 대시보드 예시</summary>

[플러그인 제작 가이드](https://work-system.dalpha.so/ko/docs/plugins/build/)에서는 `campaign.json`과 `brief.md`로 예산 관리 화면을 만듭니다. 사람은 화면에서 금액을 조정하고, Agent는 같은 파일을 직접 수정합니다. 변경 이력은 Git에 남습니다.

![채널별 예산과 집행액을 보여주는 Campaigns 플러그인 예시](docs/assets/campaign-ko.png)

</details>

## 업무 기록이 저장되는 곳

대화와 이슈, 리뷰는 [팀이 운영하는 서버](https://work-system.dalpha.so/ko/docs/concepts/ownership/)에 저장됩니다. 파일은 Git과 각자의 Mac에, 표는 PostgreSQL에 남습니다. 로컬 Agent와 나눈 대화는 본인 계정으로 비공개 동기화됩니다. 외부 모델을 사용하면 해당 요청에 필요한 맥락이 모델에 전달됩니다.

## 개발과 기여

[아키텍처](docs/architecture.md)에서 [데스크톱 앱](apps/desktop), [웹 클라이언트](apps/web), [로컬 런타임](apps/local), [서버](apps/server)의 역할을 확인하세요. [package.json](package.json)에 명시한 Node.js와 pnpm 버전으로 `pnpm install --frozen-lockfile`을 실행하고 변경한 패키지를 검사합니다.

[기여 방법](CONTRIBUTING.md) · [이슈](https://github.com/dalphakr/work-system/issues) · [보안 문제 비공개 신고](SECURITY.md) · [macOS 빌드와 배포](ops/release-mac.md) · [릴리스](https://github.com/dalphakr/work-system/releases)
