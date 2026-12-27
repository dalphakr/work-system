<h1 align="center">
  <img src="docs/assets/work-system.png" width="40" height="40" align="top" alt="">
  Work System
</h1>

<p align="center">
  <strong>사람과 AI Agent가 같은 스레드에서 함께 일하는 협업 도구</strong><br>
  팀과 나누던 대화를 Codex나 Claude Code와 이어가고, 작업 결과를 다시 팀과 함께 검토하세요.
</p>

<p align="center">
  <strong><a href="https://github.com/dalphakr/work-system/releases/latest/download/Work-System-Integrated-macOS-arm64.dmg">Mac용 다운로드</a></strong> ·
  <a href="https://work-system.dalpha.so/ko/">사용 예시</a> ·
  <a href="https://work-system.dalpha.so/ko/docs/">사용 가이드</a> ·
  <a href="https://github.com/dalphakr/work-system-plugin">플러그인</a> ·
  <a href="README.md">English</a>
</p>

<p align="center">
  Apple Silicon Mac · macOS 15 이상 · <a href="#시작하기">팀에 참여하거나 Linux에서 서버 운영하기</a>
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/workspace-ko-dark.png">
  <img width="100%" src="docs/assets/workspace-ko.png" alt="Work System 분할 화면. 왼쪽에는 프로젝트 채널이, 오른쪽에는 Agent가 릴리스 노트와 이슈 현황을 검토한 답글이 열려 있습니다.">
</picture>

## Work System을 만든 이유

팀과 충분히 논의한 내용을 AI에게 다시 설명합니다. AI와 몇 시간 동안 함께 고민한 결과는 다시 몇 줄로 요약해 팀에 전달합니다.

Work System은 이 두 대화를 하나로 연결합니다. **팀의 스레드가 곧 AI Agent의 작업 세션입니다.**

- **팀이 논의하던 곳에서 AI가 일을 시작합니다.** 어느 답글에서든 Codex나 Claude Code를 실행하세요. 앞서 나눈 대화와 결정 사항이 함께 전달됩니다.
- **AI와 작업하던 곳에서 팀이 논의를 이어갑니다.** 여러 가능성을 비공개로 검토한 뒤, 공개할 답글을 고르고 작업 기록을 함께 보여줄지 정하세요.
- **대화가 실제 업무로 이어집니다.** 답글을 이슈로 만들고, 파일과 데이터를 수정하고, 그 결과를 같은 스레드에서 함께 검토합니다.

파일은 Git에, 데이터는 PostgreSQL에 보관합니다. 워크스페이스는 내 Mac이나 팀이 직접 운영하는 서버에서 실행합니다.

[스레드 예시 둘러보기 →](https://work-system.dalpha.so/ko/#/t/one-thread) · [시작하기 →](#시작하기)

## 주요 기능

### 스레드와 채널

**답글마다 새 스레드를 열 수 있습니다.** 긴 대화에서 [관심 있는 질문 하나만 팔로우](https://work-system.dalpha.so/ko/docs/navigation/inbox/)하거나, 이미 해결된 질문의 알림만 끄고 나머지 답글은 계속 받아볼 수 있습니다.

팀의 결정이 담긴 [답글을 채널에도 게시](https://work-system.dalpha.so/ko/docs/threads/writing/)하면 동료가 그 답글에서 앞선 논의까지 읽을 수 있습니다. 다른 채널이나 DM에 [스레드 전체를 공유](https://work-system.dalpha.so/ko/docs/threads/private/)해도 원래 읽을 권한이 있던 사람만 내용을 볼 수 있습니다.

### AI 모델과 Agent

**동료가 남긴 답글이나 파일 댓글에서 [Codex나 Claude Code](https://work-system.dalpha.so/ko/docs/agents/local/)를 실행하세요.** Agent는 앞선 논의를 읽고 내 Mac의 프로젝트 폴더에서 작업합니다. 답글에서 어떤 도구를 쓰고 어떤 파일을 고쳤는지 확인할 수 있습니다.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/file-comment-dark.png">
    <img width="54%" align="middle" src="docs/assets/readme/file-comment.png" alt="동료가 릴리스 노트의 문장을 인용해 이전 상태로 되돌리는 절차를 적어 달라고 요청합니다.">
  </picture>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/work-log-dark.png">
    <img width="43%" align="middle" src="docs/assets/readme/work-log.png" alt="Agent가 릴리스 노트와 이슈를 확인한 뒤 같은 파일에 절차를 추가한 작업 기록입니다.">
  </picture>
</p>

- [Context](https://work-system.dalpha.so/ko/docs/agents/context/)를 열면 **Agent에게 전달된 채널 요약과 게시물**을 볼 수 있습니다. 채널 멤버라면 누구나 요약을 고쳐 다음 요청에 반영할 수 있습니다.
- **진행 중인 작업을 멈추지 않고도** [비공개 대화](https://work-system.dalpha.so/ko/docs/agents/run/)를 따로 열어 다른 방법을 시도할 수 있습니다. 두 대화에서 같은 작업 폴더를 사용합니다.
- **[답글 몇 개만 고르거나 대화 전체를 공유](https://work-system.dalpha.so/ko/docs/threads/private/)할 수 있습니다.** 명령어와 실행 결과, 파일 이름이 담긴 작업 기록까지 보여줄지는 직접 정합니다.
- 공개 스레드에서 **클라우드 Agent**인 [@Dot](https://work-system.dalpha.so/ko/docs/agents/cloud/)을 멘션하면 동료들도 질문을 이어가고 작업 승인 요청을 검토할 수 있습니다.

### 프로젝트와 Git

**답글을 [이슈](https://work-system.dalpha.so/ko/docs/projects/issues/)로 바꾸고 담당자와 기한을 정하세요.** 일을 넘겨받은 동료는 이슈 바로 위에서 앞선 논의를 읽을 수 있습니다.

프로젝트마다 [GitHub 저장소와 내 Mac의 작업 폴더](https://work-system.dalpha.so/ko/docs/projects/setup/)를 연결합니다. 이슈 작업을 시작하면 함께 쓸 Git 브랜치가 생깁니다. 다른 이슈로 옮길 때는 커밋하지 않은 변경 사항을 가져가거나 현재 브랜치에 남겨 두고 나중에 이어서 작업할 수 있습니다.

#### 이슈의 답글로 여는 풀 리퀘스트

[풀 리퀘스트(PR)](https://work-system.dalpha.so/ko/docs/projects/changes/)를 이슈의 답글로 올리면 **Git 파일과 PostgreSQL 테이블을 함께 검토할 수 있습니다.** 코드 한 줄이나 테이블의 행과 셀에 댓글을 달고, 변경을 처음 요청한 대화까지 거슬러 올라갈 수 있습니다.

#### PR Summary

[워크스페이스 모델](https://work-system.dalpha.so/ko/docs/agents/models/)이 파일 변경 사항을 목적별로 묶어 설명합니다. [요약에서 파일을 펼치면](https://work-system.dalpha.so/ko/docs/projects/reviews/) 해당 부분의 수정 전후를 바로 비교할 수 있습니다. 열람 권한이 있는 데이터베이스마다 어떤 데이터가 바뀌었는지도 따로 요약합니다.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/spring-sale-summary-ko-dark.png">
  <img width="100%" src="docs/assets/readme/spring-sale-summary-ko.png" alt="PR Summary가 예산을 수정한 문서의 줄 번호와 관련 테이블의 변경 내역을 함께 보여줍니다.">
</picture>

### Structured Data

기본으로 제공하는 PostgreSQL을 쓰거나 [기존 데이터베이스](https://work-system.dalpha.so/ko/docs/data/databases/)를 연결하세요. **테이블의 각 행에도 스레드를 열 수 있습니다.** 그 행에서 값을 바꾼 이유를 찾아보거나 논의 중에 할 일이 생기면 프로젝트 이슈를 만들 수 있습니다.

#### 데이터베이스 풀 리퀘스트

이슈 브랜치에서 [테이블의 셀](https://work-system.dalpha.so/ko/docs/data/tables/)을 고치거나 SQL을 실행하세요. 원본에 반영하기 전에 [PR에서 변경 전후의 값과 테이블 구조를 비교](https://work-system.dalpha.so/ko/docs/data/changes/)하고 충돌을 해결할 수 있습니다. 데이터만 바꾸는 PR은 GitHub 없이도 만들고 병합할 수 있습니다.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/spring-sale-rows-ko-dark.png">
  <img width="100%" src="docs/assets/readme/spring-sale-rows-ko.png" alt="광고 상태가 바뀐 행에 남긴 리뷰 댓글과 새로 추가한 두 행이 한 화면에 보입니다.">
</picture>

#### Markdown 문서 안의 SQL 차트

문서나 대화에 [SQL 쿼리](https://work-system.dalpha.so/ko/docs/data/queries/)를 넣어 차트를 그릴 수 있습니다. **같은 차트도 일반 스레드에서는 현재 수치를, PR 설명에서는 변경안을 반영한 수치를 보여줍니다.** 차트를 읽는 사람은 계산에 쓴 SQL을 펼쳐 보고 자신의 권한으로 결과를 새로고침할 수 있습니다.

[Entity](https://work-system.dalpha.so/ko/docs/data/entities/)로 고객 한 명의 주문 내역과 상담 기록처럼 여러 테이블에 흩어진 정보와 관련 대화를 모아 봅니다. 매출 같은 지표는 [Metric](https://work-system.dalpha.so/ko/docs/data/metrics/)에 계산식을 한 번 정해 두면 여러 보고서에서 같은 기준으로 집계할 수 있습니다.

### 프로젝트 파일

**평소 쓰는 편집기와 Work System, 로컬 Agent가 [같은 파일](https://work-system.dalpha.so/ko/docs/files/browse/)을 편집합니다.** Work System에서 저장한 내용은 기존 편집기와 `git diff`에서도 확인할 수 있습니다.

[문장이나 코드 한 줄에 댓글을 남기면](https://work-system.dalpha.so/ko/docs/files/comments/) 동료가 인용문을 눌러 해당 위치로 이동할 수 있습니다. 파일에서 강조된 구절을 누르면 대화가 다시 열립니다. 댓글은 원본 파일에 기록되지 않습니다.

| [기본 앱](plugins) | 주요 기능 |
| --- | --- |
| [Markdown](https://work-system.dalpha.so/ko/docs/files/markdown/) | 문서에 체크리스트와 표를 넣고 SQL 조회 결과를 차트로 표시합니다. |
| [Text Editor](plugins/text-editor) | 코드와 일반 텍스트를 편집합니다. 문법 강조와 찾기·바꾸기를 지원하며 줄 번호와 미니맵은 각각 켜거나 끌 수 있습니다. |
| [PDF](https://work-system.dalpha.so/ko/docs/files/media/) | 본문 검색, 썸네일로 페이지 이동, 확대·축소와 회전을 지원합니다. 연속 스크롤, 한 쪽 보기, 두 쪽 보기 중에서 선택할 수 있습니다. |
| [Media](https://work-system.dalpha.so/ko/docs/files/media/) | 대화를 옆에 열어 두고 이미지를 확대해 보거나 오디오와 동영상을 재생합니다. |

<details>
<summary>기본 편집기와 뷰어 화면 보기</summary>

| Markdown | Text Editor |
| --- | --- |
| [![체크리스트와 일정표, 방문 안내가 함께 있는 Markdown 문서](docs/assets/readme/markdown-checklist.png)](docs/assets/readme/markdown-checklist.png) | [![문법 강조와 줄 번호, 미니맵을 켠 TypeScript 파일](docs/assets/readme/text-editor-typescript.png)](docs/assets/readme/text-editor-typescript.png) |
| **PDF** | **Media** |
| [![페이지 목록과 페이지 번호, 배율, 검색 도구가 있는 PDF 뷰어](docs/assets/readme/pdf-program.png)](docs/assets/readme/pdf-program.png) | [![이미지로 내보낸 행사 출입증을 Media에서 확인하는 모습](docs/assets/readme/media-pass.png)](docs/assets/readme/media-pass.png) |

</details>

### Custom Apps와 플러그인

[편집기를 추가](https://work-system.dalpha.so/ko/docs/plugins/manage/)하면 팀이 쓰던 형식 그대로 저장소의 문서를 열고 편집할 수 있습니다. 파일에서 동료와 의견을 나누고, 코드를 검토할 때처럼 PR에서 수정 내용을 함께 확인하세요.

| [Docs](https://github.com/dalphakr/work-system-plugin/tree/main/plugins/wordcraft) · Word 문서 | [Sheet](https://github.com/dalphakr/work-system-plugin/tree/main/plugins/gridcraft) · Excel 통합 문서 |
| --- | --- |
| [![Docs에서 편집 중인 Word 문서](https://raw.githubusercontent.com/dalphakr/work-system-plugin/main/plugins/wordcraft/docs/editor.png)](https://github.com/dalphakr/work-system-plugin/blob/main/plugins/wordcraft/docs/editor.png) | [![Sheet에서 수식과 함께 확인하는 Excel 통합 문서](https://raw.githubusercontent.com/dalphakr/work-system-plugin/main/plugins/gridcraft/docs/editor.png)](https://github.com/dalphakr/work-system-plugin/blob/main/plugins/gridcraft/docs/editor.png) |
| **[Slides](https://github.com/dalphakr/work-system-plugin/tree/main/plugins/deckcraft) · PowerPoint 발표 자료** | **[Vector](https://github.com/dalphakr/work-system-plugin/tree/main/plugins/vectorcraft) · 벡터 그래픽** |
| [![Slides에서 연 PowerPoint 발표 자료](https://raw.githubusercontent.com/dalphakr/work-system-plugin/main/plugins/deckcraft/docs/editor.png)](https://github.com/dalphakr/work-system-plugin/blob/main/plugins/deckcraft/docs/editor.png) | [![Vector에 표시된 벡터 그래픽과 레이어 패널](https://raw.githubusercontent.com/dalphakr/work-system-plugin/main/plugins/vectorcraft/docs/editor.png)](https://github.com/dalphakr/work-system-plugin/blob/main/plugins/vectorcraft/docs/editor.png) |

[모든 플러그인 보기 →](https://github.com/dalphakr/work-system-plugin)

#### Agent와 함께 만드는 팀 전용 앱

[로컬 Agent와 플러그인을 만들고](https://work-system.dalpha.so/ko/docs/plugins/build/) PR에서 검토한 뒤 워크스페이스에 배포할 수 있습니다. 플러그인으로 [여러 파일이 든 폴더](https://work-system.dalpha.so/ko/docs/plugins/custom-files/)를 문서 하나로 열어 보세요. 동료는 전용 편집기에서 문서를 고치고 Agent는 폴더 안의 파일을 직접 수정합니다. 각 파일의 변경 이력은 Git에 남습니다.

플러그인으로 [Agent가 호출할 도구](https://work-system.dalpha.so/ko/docs/plugins/overview/)를 만들고 실행 결과를 답글에서 직접 조작할 수 있는 카드로 보여줄 수도 있습니다. 이 저장소의 [CRM](apps/local/skills/work-system-plugin/examples/crm)과 [작업 보드](apps/local/skills/work-system-plugin/examples/board) 예제를 살펴보세요.

### 검색과 탭

[이슈 번호로 검색](https://work-system.dalpha.so/ko/docs/navigation/search/)하면 이슈와 그 번호를 언급한 답글이 함께 나옵니다. 작성자와 날짜, 프로젝트로 검색 범위를 좁힐 수 있습니다.

[화면을 분할](https://work-system.dalpha.so/ko/docs/navigation/tabs/)해 대화 옆에서 문서를 편집하세요. 한쪽에서 이전 화면으로 돌아가도 다른 쪽은 그대로 유지됩니다. 여러 파일을 오가며 참고할 대화는 플로팅 탭에 띄워 둘 수 있습니다.

### 화면으로 보는 사용 예시

마케팅팀이 광고 예산을 옮기기 전에 AI와 계산을 확인합니다. 기획서와 데이터베이스의 세 행을 한 PR에서 검토하는 과정을 따라가 보세요.

[봄 세일 예산 조정 예시 보기 →](docs/spring-sale.ko.md)

## 업무 기록이 저장되는 곳

대화와 이슈, 리뷰는 [팀이 운영하는 서버](https://work-system.dalpha.so/ko/docs/concepts/ownership/)에 저장됩니다. 파일은 Git과 각자의 Mac에, 표는 PostgreSQL에 남습니다. 로컬 Agent와 나눈 대화는 본인 계정으로 비공개 동기화됩니다. 외부 모델을 사용하면 해당 요청에 필요한 맥락이 모델에 전달됩니다.

## 시작하기

**내 Mac에서 먼저 써 보려면** [Work System Server](https://github.com/dalphakr/work-system/releases/latest/download/Work-System-Integrated-macOS-arm64.dmg)를 받으세요. 앱과 서버, PostgreSQL이 함께 들어 있습니다. 두 Mac 앱 모두 Apple Silicon Mac과 macOS 15 이상에서 실행됩니다.

| 사용 환경 | 다운로드 | 첫 단계 |
| --- | --- | --- |
| 혼자 쓰거나 Mac 한 대를 팀 서버로 사용 | [Work System Server](https://github.com/dalphakr/work-system/releases/latest/download/Work-System-Integrated-macOS-arm64.dmg) | [워크스페이스를 만들고](https://work-system.dalpha.so/ko/docs/start/create/) 공용 모델을 연결하세요. |
| 기존 팀에 참여 | [Work System](https://github.com/dalphakr/work-system/releases/latest/download/Work-System-macOS-arm64.dmg) | [초대 링크를 여세요.](https://work-system.dalpha.so/ko/docs/start/join/) |
| Linux에서 팀 서버 운영 | [Docker 빌드 아카이브](https://github.com/dalphakr/work-system/releases/latest/download/Work-System-Server-Docker.tar.gz) | [서버를 실행](https://work-system.dalpha.so/ko/docs/hosting/docker/)한 뒤 Mac 앱에서 연결하세요. |

[iPhone 또는 Android 앱을 빌드](apps/mobile/README.md)하고 기존 워크스페이스 주소와 계정으로 로그인하세요. 스레드에 답하고 이슈를 수정하거나 프로젝트 파일과 데이터베이스를 읽을 수 있습니다.

### 설치 후 첫 작업

팀 채널이나 나와의 DM에서 [스레드를 시작](https://work-system.dalpha.so/ko/docs/start/first-thread/)하세요. [로컬 Agent](https://work-system.dalpha.so/ko/docs/agents/local/)를 연결하고 답글에서 **Write with AI**를 선택한 뒤 “우리가 합의한 내용과 아직 결정하지 못한 내용을 정리해 줘.”라고 요청해 보세요. GitHub 계정 없이도 가능합니다.

<details>
<summary>이전 버전의 Mac 접속용 앱을 업데이트하려면</summary>

**접속용 Work System 0.1.1685 이하**를 사용 중이면 [최신 릴리스](https://github.com/dalphakr/work-system/releases/latest)에 `desktop-update.json`이 있는지 확인하세요. 이 파일이 포함된 버전이 나오면 접속용 앱을 한 번 직접 설치하세요. 이후에는 앱이 GitHub에서 서명된 업데이트를 직접 받습니다.

</details>

## 개발과 기여

[아키텍처](docs/architecture.md)에서 [데스크톱 앱](apps/desktop), [웹 클라이언트](apps/web), [로컬 런타임](apps/local), [서버](apps/server)의 역할을 확인하세요. Node.js 22.24.0과 [package.json](package.json)에 고정된 pnpm 버전으로 `pnpm install --frozen-lockfile`을 실행하고 변경한 패키지를 검사합니다.

[기여 방법](CONTRIBUTING.md) · [이슈](https://github.com/dalphakr/work-system/issues) · [보안 문제 비공개 신고](SECURITY.md) · [macOS 빌드와 배포](ops/release-mac.md) · [릴리스](https://github.com/dalphakr/work-system/releases)

## 라이선스

Copyright © 2026 주식회사 달파 (DALPHA Inc.) and Jinsu Choi.

Work System은 [Elastic License 2.0(ELv2)](LICENSE)에 따라 소스 코드를 공개합니다. 개인이나 조직이 자신의 업무를 위해 직접 설치하고 운영할 수 있습니다. 회사 규모와 관계없이 영리 목적의 업무에도 쓸 수 있습니다.

Work System의 주요 기능을 상당 부분 이용할 수 있는 호스팅 또는 관리형 서비스를 제3자에게 제공할 수 없습니다. 무료 서비스에도 같은 제한이 적용됩니다.

[라이선스 적용 범위](NOTICE)는 권리자가 허락할 수 있는 모든 과거·현재·향후 커밋과 릴리스입니다. 이미 부여된 권리는 그대로 유지됩니다. 제3자 자료와 별도 라이선스가 있는 구성 요소에는 각각의 조건이 적용됩니다.

[상표 사용 안내](TRADEMARK.md) · [제3자 고지](THIRD_PARTY_NOTICES.md)
