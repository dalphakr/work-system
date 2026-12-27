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

봄 세일 종료를 닷새 앞두고 Anna가 마케팅팀과 남은 예산을 어디에 쓸지 논의합니다. James는 **유튜브 광고비 1,000달러를 메타로 옮기자**고 제안합니다. Mina는 언제부터 새 예산을 적용할지 묻습니다.

[프로젝트 채널](https://work-system.dalpha.so/ko/docs/threads/channels/)에서는 **답글마다 새 스레드를 열 수 있습니다.** 동료들이 Mina의 질문 아래에서 적용 시점을 정하는 동안 Anna는 James의 제안 아래에서 계산을 확인합니다.

### AI 모델과 Agent

Anna는 제안이 올라온 자리에서 [비공개 AI 대화](https://work-system.dalpha.so/ko/docs/agents/run/)를 시작합니다. 파일을 고치기 전에 예산부터 계산해 달라고 요청합니다. Agent가 기획서를 읽고 채널별 금액을 변경 전후로 나란히 보여줍니다. 총예산은 **30,000달러** 그대로입니다.

<p align="center">
  <a href="docs/assets/readme/spring-sale-thread-ko.webp"><img width="396" src="docs/assets/readme/spring-sale-thread-ko.webp" alt="마케팅 채널에서 Anna의 질문과 James의 제안이 팀의 결정으로 이어진 모습입니다."></a>
  <a href="docs/assets/readme/spring-sale-agent-ko.webp"><img width="396" src="docs/assets/readme/spring-sale-agent-ko.webp" alt="비공개 스레드에 Agent의 작업 기록과 채널별 예산 비교표가 보입니다."></a>
</p>

- **혼자 검토할 때**는 내 Mac에서 [Codex나 Claude Code](https://work-system.dalpha.so/ko/docs/agents/local/)를 실행하세요. [Agent가 참고한 내용](https://work-system.dalpha.so/ko/docs/agents/context/)을 확인하고, 사이드 대화에서 다른 방법도 시도한 뒤 [결과를 공유](https://work-system.dalpha.so/ko/docs/threads/private/)할 수 있습니다.
- **팀이 함께 일할 때**는 공개 스레드에서 [클라우드 Agent](https://work-system.dalpha.so/ko/docs/agents/cloud/)를 멘션하세요. 작업에 승인이 필요하면 같은 자리에서 검토할 수 있습니다. [공용 모델](https://work-system.dalpha.so/ko/docs/agents/models/)은 채널을 요약하고 변경 제안의 설명을 작성합니다.

### 프로젝트와 Git

팀이 예산을 옮기기로 결정하면 Anna가 합의한 답글을 [이슈 MKT-001](https://work-system.dalpha.so/ko/docs/projects/issues/)로 만듭니다. 처음 던진 질문과 Anna가 공유한 계산 결과, 팀의 결정이 한곳에 남습니다.

프로젝트마다 GitHub 저장소 하나를 연결합니다. [기존 작업 폴더를 연결](https://work-system.dalpha.so/ko/docs/projects/setup/)하거나 저장소를 복제하세요. MKT-001에서 **Set as current issue**를 선택하면 Work System이 해당 브랜치를 만들거나 그 브랜치로 전환합니다.

### 프로젝트 파일

Anna가 Mac에서 `brief.md`의 예산표를 고칩니다. 동료는 [새 예산의 적용일을 적은 문장에 댓글](https://work-system.dalpha.so/ko/docs/files/comments/)을 달 수 있습니다. 댓글은 Work System에 남고, 파일은 일반 Markdown으로 유지됩니다.

[기본 앱 네 가지](plugins)가 함께 설치됩니다. 각 화면을 누르면 크게 볼 수 있습니다.

| [Markdown](https://work-system.dalpha.so/ko/docs/files/markdown/) | [Text Editor](plugins/text-editor) |
| --- | --- |
| 기획서를 쓰고 표와 차트를 넣습니다. | 코드와 텍스트를 편집하고 문법 강조, 찾기와 바꾸기를 이용합니다. 줄 번호와 미니맵은 각각 켜고 끌 수 있습니다. |
| [![변경 전후 예산표가 있는 봄 세일 기획서](docs/assets/readme/spring-sale-brief-ko.webp)](docs/assets/readme/spring-sale-brief-ko.webp) | [![줄 번호와 미니맵을 켜고 TypeScript 파일을 연 Text Editor](docs/assets/readme/text-editor.png)](docs/assets/readme/text-editor.png) |
| **[PDF](https://work-system.dalpha.so/ko/docs/files/media/)** | **[Media](https://work-system.dalpha.so/ko/docs/files/media/)** |
| 본문 검색, 페이지 이동, 확대·축소, 회전을 지원합니다. 연속 스크롤, 한 쪽 보기, 두 쪽 보기 중에서 선택하세요. | 캠페인 이미지를 확대하거나 대화 옆에 음성·영상 파일을 열어 재생합니다. |
| [![페이지 목록과 탐색 도구가 있는 PDF 뷰어](docs/assets/readme/pdf-viewer.png)](docs/assets/readme/pdf-viewer.png) | [![Media에서 확인하는 봄 세일 배너](docs/assets/readme/spring-sale-banner.webp)](docs/assets/readme/spring-sale-banner.webp) |

#### 댓글에서 변경 제안까지

Anna는 수정한 기획서만 골라 [변경 제안(PR)](https://work-system.dalpha.so/ko/docs/projects/changes/)을 **MKT-001**의 답글로 올립니다. 동료들은 팀이 합의한 내용 바로 아래에서 [기획서의 변경 내역](https://work-system.dalpha.so/ko/docs/projects/reviews/)을 열어 조정 전후 예산 합계가 모두 30,000달러인지 확인합니다.

<p align="center">
  <a href="docs/assets/readme/spring-sale-review-ko.webp"><img width="480" src="docs/assets/readme/spring-sale-review-ko.webp" alt="MKT-001 이슈 아래에 달린 PR에서 brief.md의 변경 내용을 확인합니다. 유튜브 예산 1,000달러가 메타로 옮겨가고 총액은 30,000달러로 유지됩니다."></a>
</p>

[봄 세일 예제로 첫 변경 제안하기 →](https://work-system.dalpha.so/ko/docs/start/first-change/)

### Structured Data

마케팅팀은 PostgreSQL의 `ad_sets` 테이블에서 일별 예산을 관리합니다. 유튜브 광고 세트 하나를 멈추면 하루에 200달러가 남습니다. 이 금액을 닷새 동안 새 메타 광고 세트 두 개에 반씩 나눠 배정하면 기획서대로 1,000달러를 옮길 수 있습니다.

#### 데이터베이스 변경 PR

기획서와 데이터 변경 사항을 [하나의 PR에서 검토](https://work-system.dalpha.so/ko/docs/data/changes/)하세요. [특정 행](docs/assets/readme/row-review.png)이나 셀에 댓글을 달고, 테이블 구조를 비교하고, 충돌을 해결한 뒤 병합할 수 있습니다. 데이터만 변경하는 PR에는 GitHub 계정이나 저장소가 필요 없습니다.

#### Markdown에서 실행하는 SQL

[기획서에 예산 쿼리](https://work-system.dalpha.so/ko/docs/data/queries/)를 넣으면 채널별 하루 예산을 볼 수 있습니다. 같은 쿼리를 PR 설명에 넣으면 승인 전에 변경안이 적용된 수치를 차트로 확인할 수 있습니다.

<p align="center">
  <a href="docs/assets/readme/mixed-review.png"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/mixed-review-dark.png"><img width="396" src="docs/assets/readme/mixed-review.png" alt="병합 준비가 끝난 PR에 Markdown 보고서와 테이블 두 개가 함께 있습니다."></picture></a>
  <a href="docs/assets/readme/monthly-report.png"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/monthly-report-dark.png"><img width="396" src="docs/assets/readme/monthly-report.png" alt="Markdown 보고서에서 매출과 주문 수, 여섯 달의 추이를 비교합니다."></picture></a>
</p>

내장 데이터베이스를 쓰거나 [기존 PostgreSQL에 연결](https://work-system.dalpha.so/ko/docs/data/databases/)하세요. [Entity](https://work-system.dalpha.so/ko/docs/data/entities/)는 관련 레코드와 대화를 연결합니다. [Metric](https://work-system.dalpha.so/ko/docs/data/metrics/)으로 광고비 대비 매출 같은 지표를 정의해 팀이 함께 쓸 수 있습니다.

### Custom Apps와 플러그인

**Custom Apps → Add plugin → Browse plugins**에서 이름이나 확장자로 검색하세요. **Install**을 눌러 권한을 확인하고 **Add**를 선택합니다. 예를 들어 `.xlsx`를 검색해 **Sheet**를 설치하면 프로젝트의 Excel 파일을 편집할 수 있습니다. 메시지에 첨부된 파일은 읽기 전용으로 열립니다.

| [Docs](https://github.com/dalphakr/work-system-plugin/tree/main/plugins/wordcraft) · Word 문서 | [Sheet](https://github.com/dalphakr/work-system-plugin/tree/main/plugins/gridcraft) · Excel 통합 문서 |
| --- | --- |
| [![Docs로 연 스튜디오 안내서.](https://raw.githubusercontent.com/dalphakr/work-system-plugin/main/plugins/wordcraft/docs/editor.png)](https://github.com/dalphakr/work-system-plugin/blob/main/plugins/wordcraft/docs/editor.png) | [![Sheet로 연 여름 행사 예산표.](https://raw.githubusercontent.com/dalphakr/work-system-plugin/main/plugins/gridcraft/docs/editor.png)](https://github.com/dalphakr/work-system-plugin/blob/main/plugins/gridcraft/docs/editor.png) |
| **[Slides](https://github.com/dalphakr/work-system-plugin/tree/main/plugins/deckcraft) · PowerPoint 프레젠테이션** | **[Vector](https://github.com/dalphakr/work-system-plugin/tree/main/plugins/vectorcraft) · 벡터 그래픽** |
| [![Slides로 연 행사 발표 자료 첫 장.](https://raw.githubusercontent.com/dalphakr/work-system-plugin/main/plugins/deckcraft/docs/editor.png)](https://github.com/dalphakr/work-system-plugin/blob/main/plugins/deckcraft/docs/editor.png) | [![Vector에서 편집 중인 행사 배지와 레이어.](https://raw.githubusercontent.com/dalphakr/work-system-plugin/main/plugins/vectorcraft/docs/editor.png)](https://github.com/dalphakr/work-system-plugin/blob/main/plugins/vectorcraft/docs/editor.png) |

[모든 플러그인 보기 →](https://github.com/dalphakr/work-system-plugin) · [설치 및 업데이트 방법 →](https://work-system.dalpha.so/ko/docs/plugins/manage/)

#### Agent와 플러그인 만들기

마케팅팀은 `spring-sale.campaign`을 편집하는 **Campaigns** 앱을 직접 만들 수도 있습니다. [커스텀 파일 확장자](https://work-system.dalpha.so/ko/docs/plugins/custom-files/)를 등록하면 Work System이 폴더 하나를 파일처럼 보여줍니다. 사람은 화면에서 예산을 조정하고, Agent는 폴더 안의 `campaign.json`과 `brief.md`를 편집합니다. 두 파일의 변경 이력은 Git에 남습니다.

![마케팅팀이 만든 Campaigns 앱에서 spring-sale.campaign을 연 모습입니다. 조정한 메타와 유튜브 예산이 강조되고 채널별 지출과 광고비 대비 매출이 표시됩니다.](docs/assets/readme/spring-sale-campaign-ko.webp)

[Campaigns 예시 열기](https://work-system.dalpha.so/ko/#/s/campaign) · [Agent와 함께 만들기](https://work-system.dalpha.so/ko/docs/plugins/build/) · [플러그인 기여 가이드](https://github.com/dalphakr/work-system-plugin/blob/main/CONTRIBUTING.md)

### DM

게시물을 [DM](https://work-system.dalpha.so/ko/docs/threads/messages/)으로 보내 동료와 상의하거나, 나에게 보내 로컬 Agent와 다른 방법을 검토하세요. 원문 링크를 열려면 해당 채널을 볼 권한이 있어야 합니다.

### 검색과 탭

[`MKT-001`을 검색](https://work-system.dalpha.so/ko/docs/navigation/search/)하면 이슈와 그 번호를 언급한 답글이 함께 나옵니다. 화면을 분할해 `brief.md` 옆에 이슈를 열거나, 여러 파일을 오갈 때는 [플로팅 탭](https://work-system.dalpha.so/ko/docs/navigation/tabs/)에 두세요.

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
