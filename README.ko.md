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

**어떤 답글에서든 새 스레드를 열 수 있습니다.** 봄 세일이 닷새 남았을 때 James가 유튜브 광고비 1,000달러를 메타로 옮기자고 제안합니다. Mina는 언제부터 적용할지 묻습니다. 동료들은 Mina의 질문에 답하며 적용일을 정하고, Anna는 James의 제안에서 예산을 확인합니다.

필요한 답글만 팔로우해 [Home → Threads](https://work-system.dalpha.so/ko/docs/navigation/inbox/)에서 모아 보세요. 결론이 나면 [Send to channel](https://work-system.dalpha.so/ko/docs/threads/writing/)로 답글을 보낼 수 있습니다. 같은 답글이 원래 질문 아래와 [프로젝트 채널](https://work-system.dalpha.so/ko/docs/threads/channels/)에 함께 표시됩니다.

### AI 모델과 Agent

Anna가 James의 제안에서 **Write with AI**를 선택합니다. [Codex나 Claude Code](https://work-system.dalpha.so/ko/docs/agents/local/)가 앞서 나눈 대화와 Mac에 있는 기획서를 바탕으로 채널별 예산을 계산합니다. Anna는 변경 전후 금액을 나란히 놓고 총액이 **30,000달러**로 유지되는지 확인합니다.

<p align="center">
  <a href="docs/assets/readme/spring-sale-thread-ko.webp"><img width="396" src="docs/assets/readme/spring-sale-thread-ko.webp" alt="마케팅 채널에서 Anna의 질문과 James의 제안이 팀의 결정으로 이어진 모습입니다."></a>
  <a href="docs/assets/readme/spring-sale-agent-ko.webp"><img width="396" src="docs/assets/readme/spring-sale-agent-ko.webp" alt="비공개 스레드에 Agent의 작업 기록과 채널별 예산 비교표가 보입니다."></a>
</p>

- **답변의 근거를 확인하세요.** [Context](https://work-system.dalpha.so/ko/docs/agents/context/)를 열면 Agent가 어떤 글을 받았는지 알 수 있습니다. 작업 기록에는 읽은 파일과 실행한 명령이 남습니다.
- **다른 선택지도 시험해 보세요.** 첫 작업이 진행되는 동안 [비공개 사이드 대화](https://work-system.dalpha.so/ko/docs/agents/run/)를 열어 더 적은 금액을 옮기는 안을 검토할 수 있습니다. 두 대화는 같은 작업 폴더를 씁니다.
- **팀에 보여줄 범위를 정하세요.** 원래 논의에서 [공개할 답글을 선택](https://work-system.dalpha.so/ko/docs/threads/private/)하고 작업 기록을 포함할지 따로 정할 수 있습니다.

처음부터 팀과 함께 작업하려면 공개 스레드에서 [클라우드 Agent](https://work-system.dalpha.so/ko/docs/agents/cloud/)를 멘션하세요. 승인 요청도 그 자리에서 확인할 수 있습니다. [공용 모델](https://work-system.dalpha.so/ko/docs/agents/models/)은 채널을 요약하고 변경 제안의 초안을 씁니다.

### 프로젝트와 Git

**팀의 결정을 기록한 답글을 그대로 [이슈 MKT-001](https://work-system.dalpha.so/ko/docs/projects/issues/)로 만듭니다.** Anna가 담당자와 기한을 지정합니다. 나중에 합류한 동료는 이슈 바로 위에서 결정 과정을 읽을 수 있습니다.

[GitHub 저장소와 작업 폴더를 연결](https://work-system.dalpha.so/ko/docs/projects/setup/)하고 **Set as current issue**를 선택하면 해당 이슈의 브랜치에서 작업을 시작합니다. 다른 이슈로 전환할 때 수정 사항을 가져갈 수도 있고, 현재 브랜치에 남겨 뒀다가 돌아와서 이어갈 수도 있습니다.

#### 댓글에서 변경 제안까지

Anna는 **MKT-001에 답글로** [변경 제안(PR)](https://work-system.dalpha.so/ko/docs/projects/changes/)을 올립니다. Git에 있는 기획서 `brief.md`와 PostgreSQL의 `ad_sets` 테이블을 한 번에 검토할 수 있습니다.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/spring-sale-decision-ko-dark.png">
  <img width="100%" src="docs/assets/readme/spring-sale-decision-ko.png" alt="Anna의 첫 질문과 예산을 옮기기로 한 결정이 이슈 MKT-001로 이어집니다. 답글로 올린 PR에 기획서와 광고 세트 테이블이 함께 보입니다.">
</picture>

#### PR Summary

기획서에서 1,000달러를 옮기는 데 왜 테이블의 세 행이 바뀌었을까요? 공용 모델이 변경 사항을 목적별로 묶어 설명하고 관련 파일과 줄 번호를 표시합니다. 파일을 펼치면 [해당 부분의 변경 내역](https://work-system.dalpha.so/ko/docs/projects/reviews/)이 보입니다. 열람 권한이 있는 데이터베이스는 각각 따로 요약됩니다.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/spring-sale-summary-ko-dark.png">
  <img width="100%" src="docs/assets/readme/spring-sale-summary-ko.png" alt="PR Summary에 기획서의 7~10번째 줄과 하루 200달러를 메타 광고 두 건에 나누는 이유가 표시됩니다.">
</picture>

[봄 세일 예제로 첫 변경 제안하기 →](https://work-system.dalpha.so/ko/docs/start/first-change/)

### Structured Data

워크스페이스에 내장된 PostgreSQL을 사용하거나 [기존 데이터베이스를 연결](https://work-system.dalpha.so/ko/docs/data/databases/)하세요. 이슈 브랜치에서 [테이블](https://work-system.dalpha.so/ko/docs/data/tables/)의 셀을 수정하거나 SQL을 실행하고, 원본에 적용하기 전에 팀의 검토를 받을 수 있습니다.

#### 데이터베이스 변경 PR

유튜브 광고 중 Prospecting만 중지하고, 리타기팅은 하루 80달러를 유지해야 합니다. Mina는 [변경된 행에 직접 댓글](https://work-system.dalpha.so/ko/docs/data/changes/)을 남깁니다. 다음 검토자는 그 자리에서 새 메타 광고 두 건에 하루 100달러씩 배정된 것도 확인할 수 있습니다.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/spring-sale-rows-ko-dark.png">
  <img width="100%" src="docs/assets/readme/spring-sale-rows-ko.png" alt="유튜브 광고의 상태가 active에서 paused로 바뀐 행에 Mina가 댓글을 남겼습니다. 새 메타 광고 두 건의 하루 예산은 각각 100달러입니다.">
</picture>

셀 하나에도 댓글을 달 수 있고, 테이블 구조가 바뀌면 변경 전후를 비교할 수 있습니다. **데이터만 바꾸는 PR**은 GitHub 계정이나 Git 저장소 없이도 만들고 병합할 수 있습니다.

#### Markdown에서 실행하는 SQL

중지한 광고에도 하루 예산 200달러가 남아 있습니다. 모든 행을 더하면 이 금액을 두 번 세게 됩니다. Anna는 [집행 중인 광고만 합산하는 쿼리](https://work-system.dalpha.so/ko/docs/data/queries/)를 씁니다. 같은 쿼리가 일반 스레드에서는 원본 데이터를, PR 설명에서는 **변경안을 적용했을 때의 예산**을 차트로 보여줍니다.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/spring-sale-query-ko-dark.png">
  <img width="100%" src="docs/assets/readme/spring-sale-query-ko.png" alt="MKT-001에서 집행 중인 광고만 합산하는 쿼리와 차트입니다. 구글은 564달러, 메타는 1,152달러, 틱톡은 520달러, 유튜브는 80달러입니다.">
</picture>

유튜브의 하루 예산이 200달러 줄고 메타는 그만큼 늘어납니다. 닷새 동안 1,000달러를 옮겨도 하루 합계는 **2,316달러**로 유지됩니다.

<details>
<summary>내 워크스페이스의 이슈로 차트 만들어 보기</summary>

아래 내용을 Markdown 파일이나 스레드에 붙여 넣으세요. 내장 뷰 `work_system.issues`에서 내가 볼 수 있는 이슈를 상태별로 집계합니다.

````markdown
```sql issues_by_status
SELECT status, count(*) AS total
FROM work_system.issues
GROUP BY status
ORDER BY total DESC, status
```

{% bar_chart data="issues_by_status" x="status" y="total" title="상태별 이슈 수" /%}
````

</details>

[Entity](https://work-system.dalpha.so/ko/docs/data/entities/)에 광고 세트 ID를 지정하면 광고 설정과 지출 내역, 관련 대화를 한곳에서 볼 수 있습니다. 하루 예산의 계산 기준은 [Metric](https://work-system.dalpha.so/ko/docs/data/metrics/)에 한 번 정의해 여러 보고서에서 재사용할 수 있습니다.

### 프로젝트 파일

**평소 쓰는 편집기와 Work System, 로컬 Agent가 같은 파일을 편집합니다.** [작업 폴더를 연결](https://work-system.dalpha.so/ko/docs/files/browse/)하고 여기서 `brief.md`를 저장하면 기존 편집기와 `git diff`에서도 변경 사항을 볼 수 있습니다.

문장이나 코드 한 줄을 선택해 [댓글을 남기세요](https://work-system.dalpha.so/ko/docs/files/comments/). 동료가 댓글의 인용문을 누르면 해당 위치로 이동합니다. 댓글은 Work System에 남고 원본 파일에는 표시가 추가되지 않습니다.

[기본 앱 네 가지](plugins)로 문서와 코드를 편집하고 PDF, 이미지, 오디오, 동영상을 열 수 있습니다.

<details>
<summary>Markdown, Text Editor, PDF, Media 화면 보기</summary>

| [Markdown](https://work-system.dalpha.so/ko/docs/files/markdown/) | [Text Editor](plugins/text-editor) |
| --- | --- |
| 기획서를 쓰고 표와 차트를 넣습니다. | 코드와 텍스트를 편집하고 문법 강조, 찾기와 바꾸기를 이용합니다. 줄 번호와 미니맵은 각각 켜고 끌 수 있습니다. |
| [![변경 전후 예산표가 있는 봄 세일 기획서](docs/assets/readme/spring-sale-brief-ko.webp)](docs/assets/readme/spring-sale-brief-ko.webp) | [![줄 번호와 미니맵을 켜고 TypeScript 파일을 연 Text Editor](docs/assets/readme/text-editor.png)](docs/assets/readme/text-editor.png) |
| **[PDF](https://work-system.dalpha.so/ko/docs/files/media/)** | **[Media](https://work-system.dalpha.so/ko/docs/files/media/)** |
| 본문 검색, 페이지 이동, 확대·축소, 회전을 지원합니다. 연속 스크롤, 한 쪽 보기, 두 쪽 보기 중에서 선택하세요. | 캠페인 이미지를 확대하거나 대화 옆에 음성·영상 파일을 열어 재생합니다. |
| [![페이지 목록과 탐색 도구가 있는 PDF 뷰어](docs/assets/readme/pdf-viewer.png)](docs/assets/readme/pdf-viewer.png) | [![Media에서 확인하는 봄 세일 배너](docs/assets/readme/spring-sale-banner.webp)](docs/assets/readme/spring-sale-banner.webp) |

</details>

### Custom Apps와 플러그인

[플러그인](https://work-system.dalpha.so/ko/docs/plugins/overview/)으로 익숙한 파일을 편집하거나, Agent가 호출할 도구를 추가하거나, 스레드 안에서 직접 조작할 수 있는 카드를 보여줄 수 있습니다. **Custom Apps → Add plugin → Browse plugins**에서 `.xlsx`를 검색해 **Sheet**를 설치해 보세요. 프로젝트의 Excel 파일은 편집할 수 있고, 메시지에 첨부된 사본은 읽기 전용으로 열립니다.

| [Docs](https://github.com/dalphakr/work-system-plugin/tree/main/plugins/wordcraft) · Word 문서 | [Sheet](https://github.com/dalphakr/work-system-plugin/tree/main/plugins/gridcraft) · Excel 통합 문서 |
| --- | --- |
| [![Docs로 연 스튜디오 안내서.](https://raw.githubusercontent.com/dalphakr/work-system-plugin/main/plugins/wordcraft/docs/editor.png)](https://github.com/dalphakr/work-system-plugin/blob/main/plugins/wordcraft/docs/editor.png) | [![Sheet로 연 여름 행사 예산표.](https://raw.githubusercontent.com/dalphakr/work-system-plugin/main/plugins/gridcraft/docs/editor.png)](https://github.com/dalphakr/work-system-plugin/blob/main/plugins/gridcraft/docs/editor.png) |
| **[Slides](https://github.com/dalphakr/work-system-plugin/tree/main/plugins/deckcraft) · PowerPoint 프레젠테이션** | **[Vector](https://github.com/dalphakr/work-system-plugin/tree/main/plugins/vectorcraft) · 벡터 그래픽** |
| [![Slides로 연 행사 발표 자료 첫 장.](https://raw.githubusercontent.com/dalphakr/work-system-plugin/main/plugins/deckcraft/docs/editor.png)](https://github.com/dalphakr/work-system-plugin/blob/main/plugins/deckcraft/docs/editor.png) | [![Vector에서 편집 중인 행사 배지와 레이어.](https://raw.githubusercontent.com/dalphakr/work-system-plugin/main/plugins/vectorcraft/docs/editor.png)](https://github.com/dalphakr/work-system-plugin/blob/main/plugins/vectorcraft/docs/editor.png) |

[모든 플러그인 보기 →](https://github.com/dalphakr/work-system-plugin) · [설치 및 업데이트 방법 →](https://work-system.dalpha.so/ko/docs/plugins/manage/)

#### Agent와 플러그인 만들기

마케팅팀은 `spring-sale.campaign`을 위한 [전용 편집기](https://work-system.dalpha.so/ko/docs/plugins/build/)를 직접 만들 수 있습니다. **Campaigns** 앱을 열면 조정한 예산 옆에 채널별 지출과 광고비 대비 매출이 표시됩니다.

![마케팅팀이 만든 Campaigns 앱에서 spring-sale.campaign을 연 모습입니다. 조정한 메타와 유튜브 예산이 강조되고 채널별 지출과 광고비 대비 매출이 표시됩니다.](docs/assets/readme/spring-sale-campaign-ko.webp)

이 [커스텀 파일](https://work-system.dalpha.so/ko/docs/plugins/custom-files/)은 디스크에서 `campaign.json`과 `brief.md`가 들어 있는 폴더입니다. 팀원은 화면에서 예산을 조정합니다. Agent는 같은 파일을 직접 고치거나 스레드에서 플러그인의 예산 계산기를 호출할 수 있습니다. 두 파일의 변경 이력은 Git에 남습니다. 이 저장소에는 실행해 볼 수 있는 [CRM](apps/local/skills/work-system-plugin/examples/crm)과 [작업 보드](apps/local/skills/work-system-plugin/examples/board) 예제도 있습니다.

[Campaigns 예시 열기](https://work-system.dalpha.so/ko/#/s/campaign) · [플러그인 기여 가이드](https://github.com/dalphakr/work-system-plugin/blob/main/CONTRIBUTING.md)

### DM

채널 게시물을 [개인 또는 그룹 DM](https://work-system.dalpha.so/ko/docs/threads/messages/)으로 공유해 동료와 따로 상의하세요. 원문을 열려면 해당 채널을 볼 권한이 있어야 합니다.

**나와의 DM은 개인 작업 공간으로 쓰세요.** 제안을 나에게 보내고, 로컬 Agent와 다른 예산 배분안을 계산해 본 뒤 원래 채널에는 추천하는 안만 답글로 남길 수 있습니다.

### 검색과 탭

[`MKT-001`을 검색](https://work-system.dalpha.so/ko/docs/navigation/search/)하면 이슈와 그 번호를 언급한 답글이 함께 나옵니다. 작성자와 프로젝트, 날짜, 게시물 유형으로 범위를 좁혀 처음 제안까지 찾아갈 수 있습니다.

[화면을 분할](https://work-system.dalpha.so/ko/docs/navigation/tabs/)하면 `brief.md` 옆에 팀의 결정을 열어 두고 각 화면에서 따로 앞뒤로 이동할 수 있습니다. 여러 파일을 오갈 때는 이슈를 플로팅 탭에 두고 `⌘J`로 다시 꺼내 보세요.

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
