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

[스레드](#스레드와-채널) · [AI](#ai-모델과-agent) · [프로젝트](#프로젝트와-git) · [파일](#프로젝트-파일) · [데이터](#structured-data) · [플러그인](#custom-apps와-플러그인) · [DM](#dm) · [검색](#검색과-탭)

### 스레드와 채널

**답글 하나하나가 스레드입니다.** 여러 질문이 한꺼번에 올라와도 원문 옆에 [관심 있는 질문만 열어](https://work-system.dalpha.so/ko/docs/navigation/inbox/) 답변을 따라갈 수 있습니다. 팀 전체가 알아야 할 결정이 담긴 답글은 [채널에도 보내세요](https://work-system.dalpha.so/ko/docs/threads/writing/). 같은 답글이 양쪽에 남아 결론을 먼저 본 사람도 앞선 논의를 읽을 수 있습니다.

![왼쪽 스레드에서는 예산과 일정을 함께 논의합니다. 오른쪽에는 예산을 옮기자는 제안과 그 아래 달린 답글만 열었습니다.](docs/assets/readme/thread-replies-ko.png)

### AI 모델과 Agent

**팀원의 답글에서 바로 [Codex나 Claude Code](https://work-system.dalpha.so/ko/docs/agents/local/)를 실행하세요.** Agent가 앞선 논의를 읽고 내 Mac의 프로젝트 파일을 직접 수정할 수 있습니다. [작업 기록](https://work-system.dalpha.so/ko/docs/agents/context/)에서 Agent가 읽은 대화와 실행한 명령, 수정한 파일을 확인할 수 있습니다.

![왼쪽은 팀원이 채널에 올린 제안입니다. 오른쪽 비공개 스레드에서 Agent가 기획서를 읽고 변경 전후의 예산을 비교합니다.](docs/assets/readme/private-agent-ko.png)

- **다른 방법이 떠올랐다면** Agent가 작업하는 동안 이전 질문에서 [새 대화를 시작하세요](https://work-system.dalpha.so/ko/docs/agents/run/).
- **비공개로 검토한 뒤** [답글 하나만 공개하거나 대화 전체를 공유하세요](https://work-system.dalpha.so/ko/docs/threads/private/). 작업 기록을 포함할지도 직접 정합니다.
- **팀과 함께 쓰려면** 공개 스레드에서 [클라우드 Agent인 @Dot](https://work-system.dalpha.so/ko/docs/agents/cloud/)을 멘션하세요. 동료도 답변을 읽고 이어서 질문할 수 있습니다.

### 프로젝트와 Git

**결정 사항이 담긴 답글을 [이슈로 바꾸세요](https://work-system.dalpha.so/ko/docs/projects/issues/).** 담당자와 기한을 정하고 하위 이슈로 나눠도 처음 요청과 논의가 이슈 위에 그대로 남습니다.

프로젝트에 [GitHub 저장소와 Mac의 작업 폴더](https://work-system.dalpha.so/ko/docs/projects/setup/)를 연결하면 Agent도 내가 선택한 이슈의 Git 브랜치에서 작업합니다. 이슈를 바꿀 때는 아직 커밋하지 않은 수정 사항을 가져갈지, 원래 브랜치에 남겨 둘지 선택할 수 있습니다.

#### 이슈와 함께 보는 PR

**이슈에 [풀 리퀘스트(PR)](https://work-system.dalpha.so/ko/docs/projects/changes/)를 답글로 올립니다.** 한쪽에는 팀이 내린 결정을, 다른 쪽에는 파일과 데이터베이스의 변경 내역을 열어 보세요. 수정이 필요한 줄이나 셀에 바로 댓글을 달 수 있습니다.

![왼쪽에 이슈와 그 답글로 올라온 PR이 보입니다. 오른쪽 Diff 탭에는 기획서에서 바꾼 두 줄과 관련 데이터 세 행이 함께 보입니다.](docs/assets/readme/issue-and-diff-ko.png)

#### PR Summary

[워크스페이스 모델](https://work-system.dalpha.so/ko/docs/agents/models/)이 같은 목적으로 수정한 파일을 묶어 설명하고, 내가 볼 수 있는 데이터베이스별로 변경 내용을 요약합니다. [요약에서 파일을 펼치면](https://work-system.dalpha.so/ko/docs/projects/reviews/) 설명에 해당하는 줄이 실제로 어떻게 바뀌었는지 보입니다.

![PR 요약에서 기획서의 변경 전후 금액을 펼쳐 본 화면입니다. 바로 아래에는 데이터베이스에서 예산을 어떻게 조정했는지 나옵니다.](docs/assets/readme/pr-summary-lines-ko.png)

### 프로젝트 파일

Work System에서 [내 Mac의 파일](https://work-system.dalpha.so/ko/docs/files/browse/)을 고치면 평소 쓰던 편집기에서도 바로 이어서 작업할 수 있습니다. Agent도 이 파일을 사용하고, 저장한 내용은 `git diff`에 나타납니다.

[**문장이나 코드 한 줄에 댓글을 달아 보세요.**](https://work-system.dalpha.so/ko/docs/files/comments/) 댓글을 누르면 해당 구절로 이동하고, 표시된 구절을 누르면 대화가 열립니다. 그 자리에서 Agent에게 검토를 맡길 수도 있습니다. 댓글은 파일에 기록되지 않습니다.

![왼쪽 기획서에 총예산이 강조돼 있습니다. 오른쪽에는 그 금액에 대한 동료의 질문과 Agent가 하루 예산을 바탕으로 계산한 결과가 보입니다.](docs/assets/readme/file-discussion-ko.png)

#### 기본 편집기와 뷰어

[**Markdown**](https://work-system.dalpha.so/ko/docs/files/markdown/)에서는 체크리스트와 표, 차트를 보면서 문서를 편집합니다. [**Text Editor**](plugins/text-editor)는 파일 형식에 맞춰 구문을 강조하고 찾기와 바꾸기를 지원합니다. 줄 번호와 미니맵은 필요할 때만 켤 수 있습니다.

![한쪽에는 Markdown으로 작성한 워크숍 계획을, 다른 쪽에는 줄 번호와 미니맵이 있는 TypeScript 코드를 열었습니다.](docs/assets/readme/studio-editing.png)

[**PDF**](https://work-system.dalpha.so/ko/docs/files/media/)에서는 검색이나 썸네일로 페이지를 찾고 확대하거나 회전할 수 있습니다. 연속 스크롤과 한 페이지, 두 페이지 보기를 지원합니다. [**Media**](https://work-system.dalpha.so/ko/docs/files/media/)로는 다른 파일을 열어 둔 채 이미지를 살펴보거나 오디오와 동영상을 재생합니다.

![같은 프로젝트의 PDF 행사 안내서와 이미지 형식의 입장권을 분할 화면에 열었습니다.](docs/assets/readme/studio-viewing.png)

### Structured Data

내장 PostgreSQL을 쓰거나 [기존 데이터베이스를 연결](https://work-system.dalpha.so/ko/docs/data/databases/)하세요. **테이블의 한 행에도 스레드를 열 수 있습니다.** [Entity](https://work-system.dalpha.so/ko/docs/data/entities/)를 정의하면 같은 고객이나 상품에 관한 기록이 여러 테이블에 흩어져 있어도 관련 대화와 함께 볼 수 있습니다.

#### 데이터베이스 변경 PR

이슈 브랜치에서 [셀을 직접 편집하거나 SQL을 실행](https://work-system.dalpha.so/ko/docs/data/tables/)하세요. **원본을 그대로 두고 변경 후의 데이터를 미리 조회할 수 있습니다.** GitHub 저장소 없이 [데이터만 PR로 올리거나](https://work-system.dalpha.so/ko/docs/data/changes/) 관련 파일과 함께 검토를 요청하세요.

![사이드바에서 선택한 이슈의 테이블입니다. 새로 추가한 두 행은 초록색으로, 상태를 바꾼 셀은 주황색으로 표시됩니다.](docs/assets/readme/branch-table-ko.png)

검토자는 원본에 반영하기 전에 바뀐 값을 비교하고, 특정 셀에 댓글을 달거나 테이블 구조의 변경 내역을 확인할 수 있습니다.

![상태를 바꾼 행 바로 아래에 검토자의 댓글이 달려 있고 그 아래에는 새로 추가한 두 행이 보입니다.](docs/assets/readme/row-comments-ko.png)

#### Markdown에서 SQL로 차트 그리기

**[문서와 스레드, PR에 SQL을 넣으면](https://work-system.dalpha.so/ko/docs/data/queries/) 결과를 차트로 볼 수 있습니다.** 같은 쿼리도 일반 스레드에서는 원본을, PR 설명에서는 제안한 변경까지 포함해 조회합니다. 승인하기 전에 변경이 전체 수치에 미칠 영향을 확인할 수 있습니다.

![왼쪽 스레드와 오른쪽 PR에 같은 쿼리를 넣었습니다. 메타의 하루 예산은 952달러에서 1,152달러로 늘고 유튜브는 280달러에서 80달러로 줄었습니다.](docs/assets/readme/compare-budgets-ko.png)

문서를 읽는 사람도 SQL을 살펴보고 자신의 권한으로 결과를 새로 불러올 수 있습니다. 자주 쓰는 계산식을 [Metric](https://work-system.dalpha.so/ko/docs/data/metrics/)으로 정의해 두면 여러 보고서에서 같은 기준으로 지표를 계산합니다.

### Custom Apps와 플러그인

**[파일 확장자로 편집기를 찾아](https://work-system.dalpha.so/ko/docs/plugins/manage/) 프로젝트 탭에서 바로 사용하세요.** 예를 들어 대화에 첨부된 Excel 파일을 미리 본 뒤, 프로젝트에 있는 원본은 Sheet에서 열어 수정할 수 있습니다.

| [Docs](https://github.com/dalphakr/work-system-plugin/tree/main/plugins/wordcraft) · Word 문서 | [Sheet](https://github.com/dalphakr/work-system-plugin/tree/main/plugins/gridcraft) · Excel 통합 문서 |
| --- | --- |
| [![Docs로 연 스튜디오 안내서.](https://raw.githubusercontent.com/dalphakr/work-system-plugin/main/plugins/wordcraft/docs/editor.png)](https://github.com/dalphakr/work-system-plugin/blob/main/plugins/wordcraft/docs/editor.png) | [![Sheet로 연 여름 행사 예산표.](https://raw.githubusercontent.com/dalphakr/work-system-plugin/main/plugins/gridcraft/docs/editor.png)](https://github.com/dalphakr/work-system-plugin/blob/main/plugins/gridcraft/docs/editor.png) |
| **[Slides](https://github.com/dalphakr/work-system-plugin/tree/main/plugins/deckcraft) · PowerPoint 프레젠테이션** | **[Vector](https://github.com/dalphakr/work-system-plugin/tree/main/plugins/vectorcraft) · 벡터 그래픽** |
| [![Slides로 연 행사 발표 자료 첫 장.](https://raw.githubusercontent.com/dalphakr/work-system-plugin/main/plugins/deckcraft/docs/editor.png)](https://github.com/dalphakr/work-system-plugin/blob/main/plugins/deckcraft/docs/editor.png) | [![Vector에서 편집 중인 행사 배지와 레이어.](https://raw.githubusercontent.com/dalphakr/work-system-plugin/main/plugins/vectorcraft/docs/editor.png)](https://github.com/dalphakr/work-system-plugin/blob/main/plugins/vectorcraft/docs/editor.png) |

[전체 플러그인 보기 →](https://github.com/dalphakr/work-system-plugin) · [플러그인 설치와 업데이트 →](https://work-system.dalpha.so/ko/docs/plugins/manage/)

#### Agent와 플러그인 만들기

**폴더 하나를 [팀 전용 파일 형식](https://work-system.dalpha.so/ko/docs/plugins/custom-files/)으로 등록할 수 있습니다.** 그 파일을 열고 편집할 플러그인을 Agent와 함께 만들어 보세요. 아래는 Campaigns라는 예산 편집기입니다. 팀원은 화면에서 예산을 조정하고 Agent는 폴더 안의 `campaign.json`과 `brief.md`를 직접 수정합니다. Git에는 각 파일의 변경 이력이 남습니다.

![캠페인 폴더를 하나의 파일로 열어 채널별 예산과 지출을 함께 보여 주는 Campaigns 예시입니다.](docs/assets/readme/spring-sale-campaign-ko.webp)

[Campaigns 예시 열기](https://work-system.dalpha.so/ko/#/s/campaign) · [Agent와 플러그인 만들기](https://work-system.dalpha.so/ko/docs/plugins/build/) · [플러그인 기여하기](https://github.com/dalphakr/work-system-plugin/blob/main/CONTRIBUTING.md)

### DM

**채널의 글을 [DM으로 공유](https://work-system.dalpha.so/ko/docs/threads/messages/)해 동료와 따로 의논하세요.** 대화 옆에 원래 스레드를 열어 팀이 어디까지 논의했는지 확인할 수 있습니다. 공유해도 원래 채널의 열람 권한은 그대로입니다.

![왼쪽 DM에 공유한 글을 열면 오른쪽에 원래 채널의 대화와 연결된 이슈가 보입니다.](docs/assets/readme/shared-thread-ko.png)

### 검색과 탭

[작성자와 채널, 날짜, 글 유형으로 검색](https://work-system.dalpha.so/ko/docs/navigation/search/)하고 결과 옆에 원문을 열어 답글까지 읽어 보세요. 여러 파일과 PR을 오갈 때는 기준이 되는 이슈를 [플로팅 탭](https://work-system.dalpha.so/ko/docs/navigation/tabs/)에 띄워 둘 수 있습니다.

![검색 결과 옆에 팀이 결정을 내린 대화가 열려 있습니다. 창 하단의 플로팅 탭에는 이슈가 남아 있습니다.](docs/assets/readme/search-and-tabs-ko.png)

### 예시 프로젝트로 직접 해 보기

[팀의 예산 논의가 하나의 PR이 되기까지 →](docs/spring-sale.ko.md)

가이드에 담긴 기획서와 PostgreSQL 데이터로 예산 조정안을 Agent와 검토합니다. 한 PR에서 문서와 데이터가 어떻게 달라지는지 비교하고 SQL로 합계까지 확인해 보세요.

## 업무 기록이 저장되는 곳

대화와 이슈, 리뷰는 [팀이 운영하는 서버](https://work-system.dalpha.so/ko/docs/concepts/ownership/)에 저장됩니다. 프로젝트 파일은 Git과 각자의 Mac 또는 iPad 작업 폴더에, 표는 PostgreSQL에 남습니다. 로컬 Agent와 나눈 대화는 본인 계정으로 비공개 동기화됩니다. 외부 모델을 사용하면 해당 요청에 필요한 맥락이 모델에 전달됩니다.

## 시작하기

**내 Mac에서 먼저 써 보려면** [Work System Server](https://github.com/dalphakr/work-system/releases/latest/download/Work-System-Integrated-macOS-arm64.dmg)를 받으세요. 앱과 서버, PostgreSQL이 함께 들어 있습니다. 두 Mac 앱 모두 Apple Silicon Mac과 macOS 15 이상에서 실행됩니다.

| 사용 환경 | 다운로드 | 첫 단계 |
| --- | --- | --- |
| 혼자 쓰거나 Mac 한 대를 팀 서버로 사용 | [Work System Server](https://github.com/dalphakr/work-system/releases/latest/download/Work-System-Integrated-macOS-arm64.dmg) | [워크스페이스를 만들고](https://work-system.dalpha.so/ko/docs/start/create/) 공용 모델을 연결하세요. |
| 기존 팀에 참여 | [Work System](https://github.com/dalphakr/work-system/releases/latest/download/Work-System-macOS-arm64.dmg) | [초대 링크를 여세요.](https://work-system.dalpha.so/ko/docs/start/join/) |
| Linux에서 팀 서버 운영 | [Docker 빌드 아카이브](https://github.com/dalphakr/work-system/releases/latest/download/Work-System-Server-Docker.tar.gz) | [서버를 실행](https://work-system.dalpha.so/ko/docs/hosting/docker/)한 뒤 Mac 앱에서 연결하세요. |

[iPad 앱](apps/ipad/README.md)에서는 스레드 옆에 파일이나 Structured Data를 열어 편집할 수 있습니다. 컴퓨터에 연결하지 않고 iPad에서 직접 Git 커밋을 만들고 PR을 올릴 수 있습니다.

[iPhone과 Android 앱](apps/mobile/README.md)에서는 비공개 메모를 남기고 스레드에 답하거나 이슈를 수정할 수 있습니다. 프로젝트 파일과 데이터베이스는 읽기 전용입니다. 세 앱 모두 기존 워크스페이스 주소와 계정으로 로그인합니다.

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
