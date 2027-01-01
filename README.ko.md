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

팀에서 AI와 일하다 보면 같은 일을 두 번 설명하게 됩니다. 먼저 팀이 논의한 내용을 정리해 AI에게 건넵니다. 작업이 끝나면 AI와 어떤 대안을 검토했고 왜 이 방법을 골랐는지 다시 동료에게 설명합니다.

Work System에서는 **팀의 스레드가 곧 AI Agent의 작업 세션입니다.** 동료가 남긴 제안에 답하듯 Agent에게 일을 맡기면 앞선 논의가 함께 전달됩니다. Agent와 여러 안을 비공개로 검토한 뒤에는 필요한 답변을 원래 스레드에 공개해 팀과 논의를 이어갈 수 있습니다.

팀이 합의한 대로 문서와 코드, 데이터가 바뀌었는지 확인할 때도 이 대화가 필요합니다. 그래서 결정이 담긴 답글을 이슈로 만들고 그 아래에서 파일과 데이터베이스의 변경 내역을 함께 검토할 수 있게 했습니다. 나중에 문서 한 줄이나 표의 값 하나가 왜 바뀌었는지 궁금하면 그때의 논의까지 거슬러 올라갈 수 있습니다.

[스레드 예시 둘러보기 →](https://work-system.dalpha.so/ko/#/t/one-thread) · [시작하기 →](#시작하기)

## 주요 기능

[스레드](#스레드와-채널) · [AI](#ai-모델과-agent) · [회의 전사](#회의-전사) · [프로젝트](#프로젝트와-git) · [파일](#프로젝트-파일) · [데이터](#structured-data) · [플러그인](#custom-apps와-플러그인) · [검색](#검색과-탭)

### 스레드와 채널

**채널에 올린 글, 문서 댓글, 이슈, 풀 리퀘스트(PR)가 모두 스레드입니다.** 한 질문에 여러 제안이 달리면 각 답글을 스레드로 열어 따로 논의할 수 있습니다. 답글은 깊이 제한 없이 이어지고, 어느 답글을 열어도 처음 질문부터 그 답글까지의 대화가 보입니다.

![워크숍 계획서에 달린 두 제안 중 실내로 옮기자는 답글을 열자 정원 36명의 실습실과 48명의 인쇄실을 비교하는 대화가 보입니다.](docs/assets/readme/file-threads-ko.png)

*비가 오면 수업을 실내로 옮길까요, 하루 미룰까요? 왼쪽에 두 제안이 올라왔습니다. 오른쪽에서는 실내로 옮기자는 제안에 답글을 달며 46명이 들어갈 곳을 찾고 있습니다.*

[프로젝트 파일의 댓글창](https://work-system.dalpha.so/ko/docs/files/comments/)은 그 파일만의 채널입니다. 서로 다른 문장에 달린 댓글은 각각 독립된 스레드라서 여러 사람이 동시에 검토해도 논의가 뒤섞이지 않습니다. 데이터베이스와 그 안의 스키마, 테이블에도 각각 댓글 채널이 있습니다.

### AI 모델과 Agent

#### 팀원의 답글에서 시작하는 작업

[Codex나 Claude Code](https://work-system.dalpha.so/ko/docs/agents/local/)를 연결하고 답글에서 **Write with AI**를 선택하세요. Agent는 내가 볼 수 있는 채널 요약과 최근 대화, 선택한 글과 답글을 바탕으로 내 Mac의 프로젝트 폴더에서 작업합니다.

[작업 기록](https://work-system.dalpha.so/ko/docs/agents/context/)을 펼치면 어떤 대화를 전달받았고 어떤 파일을 읽거나 수정했는지 확인할 수 있습니다. 아래 예시에서 Agent는 동료가 제안한 금액을 대화에서 찾아 기획서에 적힌 예산과 대조했습니다.

![왼쪽의 예산 조정 제안을 바탕으로 오른쪽 비공개 스레드에서 Agent가 기획서를 읽고 변경 전후를 비교합니다.](docs/assets/readme/private-agent-ko.png)

#### 같은 질문으로 다른 방법 검토하기

Agent가 작업하는 도중에도 [이전 질문에서 새 대화를 시작](https://work-system.dalpha.so/ko/docs/agents/run/)할 수 있습니다. 처음 대화는 그대로 이어집니다. 두 대화는 같은 작업 폴더를 사용하므로 한쪽에서 고친 파일은 다른 쪽에서도 보입니다.

![초대권을 여덟 장 배정하는 안과 여섯 장 배정하는 안의 계산을 나란히 연 두 개의 비공개 스레드](docs/assets/readme/agent-alternatives-ko.png)

*오른쪽에서 “여섯 명만 초대하면?”이라고만 물어도 왼쪽 대화에서 정한 입장료와 인쇄비를 그대로 적용합니다.*

#### 팀에 공개할 범위

로컬 Agent와 나눈 대화는 처음에는 나만 볼 수 있습니다. [글 하나만 공개하거나 답글까지 함께 공개](https://work-system.dalpha.so/ko/docs/threads/private/)할 수 있습니다. 예를 들어 계산 결과와 근거는 보여 주되, 실행한 명령과 출력, 파일 이름이 담긴 작업 기록은 비공개로 둘 수 있습니다.

<p align="center">
  <img src="docs/assets/readme/agent-sharing-ko.png" width="556" alt="전체 답글을 공개하되 작업 기록은 제외하도록 선택한 공개 설정 창">
</p>

#### 팀이 함께 쓰는 클라우드 Agent

팀에서 연결한 [@Dot](https://work-system.dalpha.so/ko/docs/agents/cloud/)을 공개 채널에서 멘션하면 Dot이 그 스레드에 답합니다. 동료는 각자 Agent를 설정하지 않아도 같은 대화에서 이어서 질문할 수 있습니다.

![왼쪽에서 두 팀원이 수업별 예약 현황을 알립니다. 오른쪽에서 Dot이 여덟 명을 받을 수 있는 수업을 계산하고 동료가 시간을 정합니다.](docs/assets/readme/team-agent-ko.png)

*두 팀원이 각자 수업별 예약 현황을 올리자 Dot이 단체 예약이 가능한 수업을 추렸습니다. 동료는 그중 한 수업을 골라 바로 답했습니다.*

### 회의 전사

**회의에서 나온 한마디에도 답글을 달 수 있습니다.** 대면 회의나 Mac에서 진행하는 온라인 회의를 녹음하거나, 기존 녹음 파일을 불러오세요. 녹음을 마치면 채널에 회의 스레드가 생깁니다. 녹음한 사람이 모델을 골라 대화를 정리하면 주제마다 답글이 하나씩 달립니다. 주제를 열면 누가 무슨 말을 했는지 볼 수 있습니다.

![왼쪽에 회의 주제 세 가지가 보입니다. 오른쪽에는 여덟 자리를 예약하자는 발언에 인솔 교사까지 아홉 자리를 부탁한다는 답글이 달렸습니다.](docs/assets/readme/meeting-thread-ko.png)

*왼쪽은 회의에서 다룬 세 가지 주제입니다. 오른쪽에는 여덟 자리를 예약하자는 발언과 회의 후 인솔 교사 자리까지 추가로 부탁한 답글이 함께 보입니다.*

회의 도중 다른 이야기를 하다가 앞서 다룬 주제로 돌아와도 관련 발언을 한곳에서 읽을 수 있습니다. 발언 순서가 중요할 때는 **Original transcript**에서 원문을 검색하세요. **Go to post**를 누르면 그 발언에 달린 답글을 읽을 수 있습니다.

<p align="center">
  <img src="docs/assets/readme/transcript-search-ko.png" width="734" alt="전사 원문에서 ‘12시 반’을 검색해 발언 시간과 화자, 해당 글로 이동하는 버튼을 확인하는 화면">
</p>

녹음한 기기에서 음성을 텍스트로 변환합니다. 오디오는 기기에 남고, 대화를 정리할 때는 변환한 텍스트를 선택한 모델에 보냅니다. [전사 방법과 데이터 처리](docs/transcription-engine.md)

### 프로젝트와 Git

[프로젝트 채널의 글이나 답글을 이슈로 바꾸면](https://work-system.dalpha.so/ko/docs/projects/issues/) 원래 글에 이슈 번호가 생깁니다. 담당자와 기한을 정하고 진행 상태를 관리하세요. 일을 나눠야 한다면 이슈에 답글로 하위 이슈를 만들 수 있습니다.

프로젝트에 [GitHub 저장소와 작업 폴더](https://work-system.dalpha.so/ko/docs/projects/setup/)를 연결하면 Agent도 내가 선택한 이슈의 Git 브랜치에서 작업합니다. 이슈를 바꿀 때는 커밋하지 않은 변경을 가져갈지 원래 브랜치에 남길지 선택합니다.

#### 이슈에 답글로 올리는 PR

**[PR을 열면](https://work-system.dalpha.so/ko/docs/projects/changes/) 이슈 바로 아래에 검토할 파일과 데이터가 함께 올라옵니다.** 왼쪽에서 팀이 합의한 조건을 읽으면서 오른쪽에서 실제로 바뀐 파일과 데이터베이스 행을 확인하세요. 수정이 필요한 줄이나 셀에 바로 댓글을 달 수 있습니다.

![왼쪽의 예산 조정 이슈와 PR 답글을 오른쪽의 문서 두 줄, 데이터 세 행의 변경 내역과 대조합니다.](docs/assets/readme/issue-and-diff-ko.png)

#### PR Summary

[워크스페이스 모델](https://work-system.dalpha.so/ko/docs/agents/models/)이 수정한 파일을 목적별로 묶고, 열람 권한이 있는 데이터베이스의 변경 내용도 요약합니다. [요약에서 파일을 펼치면](https://work-system.dalpha.so/ko/docs/projects/reviews/) 설명에 해당하는 줄이 바로 보입니다.

![문서에서 옮긴 1,000달러와 광고 세트에서 하루 200달러씩 재배분한 내역이 같은 요약에 표시됩니다.](docs/assets/readme/pr-summary-lines-ko.png)

### 프로젝트 파일

**[평소 쓰던 폴더의 파일](https://work-system.dalpha.so/ko/docs/files/browse/)을 그대로 열고 저장합니다.** Work System에서 고친 내용을 다른 편집기에서 이어서 작업할 수 있고, Agent가 바꾼 내용도 같은 폴더에서 `git diff`로 확인할 수 있습니다.

#### Markdown 블록 편집기

[Markdown](https://work-system.dalpha.so/ko/docs/files/markdown/) 파일을 **Notion처럼 블록 단위로 편집**합니다. `/`를 입력해 제목이나 체크리스트, 표를 넣고 왼쪽의 점 여섯 개를 끌어 순서를 바꿉니다. 저장한 `.md` 파일은 텍스트 편집기에서도 그대로 읽을 수 있습니다.

![워크숍 계획서에서 체크리스트와 시간표를 편집하다가 블록 손잡이 옆에서 슬래시 메뉴를 연 모습](docs/assets/readme/markdown-blocks-ko.png)

#### 코드와 텍스트

[Text Editor](plugins/text-editor)는 파일 형식에 맞춰 구문을 강조하고, 찾기와 바꾸기를 지원합니다. 줄 번호와 미니맵은 켜거나 끌 수 있습니다. 코드 한 줄을 선택해 질문을 남기면, 팀원은 구현과 논의를 나란히 볼 수 있습니다. 댓글은 소스 파일에 기록되지 않습니다.

![왼쪽에는 잔여 좌석에 따라 버튼 문구를 정하는 TypeScript 코드가, 오른쪽에는 마감 시 표시할 문구를 논의한 답글이 보입니다.](docs/assets/readme/code-review-ko.png)

#### PDF와 미디어

[PDF](https://work-system.dalpha.so/ko/docs/files/media/)에서 검색이나 썸네일로 원하는 페이지를 찾아 확대하거나 회전하세요. 연속 스크롤과 한 페이지, 두 페이지 보기를 지원합니다. [Media](https://work-system.dalpha.so/ko/docs/files/media/)로는 문서 옆에 이미지를 크게 열거나 오디오와 동영상을 재생할 수 있습니다.

![같은 프로젝트에서 행사 안내 PDF와 입장권 이미지를 나란히 연 모습](docs/assets/readme/studio-viewing.png)

### Structured Data

내장 PostgreSQL을 쓰거나 [팀이 운영하는 데이터베이스를 연결](https://work-system.dalpha.so/ko/docs/data/databases/)하세요. 테이블의 한 행에서 대화를 시작하고, 여러 테이블에 흩어진 한 고객의 주문 내역과 관련 대화를 [Entity](https://work-system.dalpha.so/ko/docs/data/entities/)로 묶어 볼 수 있습니다.

#### 데이터베이스 변경 PR

**데이터도 이슈별로 나눠 작업합니다.** 이슈 브랜치에서 [셀을 고치거나 SQL을 실행](https://work-system.dalpha.so/ko/docs/data/tables/)하면 원본을 그대로 두고 수정한 결과를 조회할 수 있습니다.

![광고 테이블에서 추가한 두 행은 초록색, 상태를 바꾼 셀은 주황색으로 표시됩니다.](docs/assets/readme/branch-table-ko.png)

GitHub 저장소 없이 [데이터만 PR로 올릴 수도 있습니다](https://work-system.dalpha.so/ko/docs/data/changes/). 검토자는 행과 셀의 변경 전후를 비교하고, 테이블 구조까지 확인한 뒤 댓글을 달거나 변경안을 승인합니다.

![광고 상태가 active에서 paused로 바뀐 행 바로 아래에 검토자의 댓글이 보입니다.](docs/assets/readme/row-comments-ko.png)

#### Markdown에서 SQL로 차트 그리기

[문서나 대화에 SQL 쿼리](https://work-system.dalpha.so/ko/docs/data/queries/)를 넣으면 결과를 표와 차트로 볼 수 있습니다. **같은 쿼리로 일반 스레드에서는 원본을, PR 설명에서는 변경 후의 수치를 볼 수 있습니다.** 승인 전에 실제 수치가 어떻게 달라질지 비교해 보세요.

![왼쪽은 원본으로 계산한 하루 예산, 오른쪽은 PR의 데이터 변경을 반영한 하루 예산입니다.](docs/assets/readme/compare-budgets-ko.png)

*왼쪽 원본과 비교해 오른쪽 변경안에서는 메타의 하루 예산이 200달러 늘고 유튜브는 그만큼 줄었습니다. 하루 총액은 2,316달러로 같습니다.*

자주 쓰는 계산식은 [Metric](https://work-system.dalpha.so/ko/docs/data/metrics/)으로 정의해 여러 보고서에서 같은 기준으로 쓸 수 있습니다. 쿼리 결과는 각자의 데이터베이스 권한에 따라 달라집니다.

### Custom Apps와 플러그인

[파일 확장자로 편집기를 찾아 설치](https://work-system.dalpha.so/ko/docs/plugins/manage/)하세요. 프로젝트 탭 안에서 Word 문서의 변경 사항을 추적하고, Excel 수식을 고치고, 슬라이드와 벡터 도형을 편집할 수 있습니다. 이미지를 누르면 각 편집기가 크게 보입니다.

| [Docs](https://github.com/dalphakr/work-system-plugin/tree/main/plugins/wordcraft) · Word 문서 | [Sheet](https://github.com/dalphakr/work-system-plugin/tree/main/plugins/gridcraft) · Excel 통합 문서 |
| --- | --- |
| [![Docs에서 Word 안내서의 한 구절을 선택해 글꼴과 서식을 편집하는 화면](https://raw.githubusercontent.com/dalphakr/work-system-plugin/main/plugins/wordcraft/docs/editor.png)](https://github.com/dalphakr/work-system-plugin/blob/main/plugins/wordcraft/docs/editor.png) | [![Sheet에서 예산에서 지출을 뺀 수식과 남은 금액을 함께 확인하는 화면](https://raw.githubusercontent.com/dalphakr/work-system-plugin/main/plugins/gridcraft/docs/editor.png)](https://github.com/dalphakr/work-system-plugin/blob/main/plugins/gridcraft/docs/editor.png) |
| **[Slides](https://github.com/dalphakr/work-system-plugin/tree/main/plugins/deckcraft) · PowerPoint 프레젠테이션** | **[Vector](https://github.com/dalphakr/work-system-plugin/tree/main/plugins/vectorcraft) · 벡터 그래픽** |
| [![Slides에서 표지의 도형을 선택해 크기와 위치, 색상을 조정하는 화면](https://raw.githubusercontent.com/dalphakr/work-system-plugin/main/plugins/deckcraft/docs/editor.png)](https://github.com/dalphakr/work-system-plugin/blob/main/plugins/deckcraft/docs/editor.png) | [![Vector에서 Illustrator 파일의 배지 번호를 선택해 글자를 편집하는 화면](https://raw.githubusercontent.com/dalphakr/work-system-plugin/main/plugins/vectorcraft/docs/editor.png)](https://github.com/dalphakr/work-system-plugin/blob/main/plugins/vectorcraft/docs/editor.png) |

[전체 플러그인 보기 →](https://github.com/dalphakr/work-system-plugin) · [플러그인 설치와 업데이트 →](https://work-system.dalpha.so/ko/docs/plugins/manage/)

#### Agent와 팀 전용 편집기 만들기

[폴더 하나를 파일처럼 여는 플러그인](https://work-system.dalpha.so/ko/docs/plugins/custom-files/)을 Agent와 함께 만들 수 있습니다. 예를 들어 Campaigns에서는 팀원이 채널별 예산을 화면에서 바로 조정합니다. Agent는 폴더 안의 `campaign.json`과 `brief.md`를 직접 수정하고, Git은 두 파일의 변경 이력을 각각 기록합니다.

![캠페인 폴더 하나를 예산 편집기로 열어 채널별 지출과 광고비 대비 매출을 확인합니다.](docs/assets/readme/spring-sale-campaign-ko.webp)

[Campaigns 예시 열기](https://work-system.dalpha.so/ko/#/s/campaign) · [Agent와 플러그인 만들기](https://work-system.dalpha.so/ko/docs/plugins/build/) · [플러그인 기여하기](https://github.com/dalphakr/work-system-plugin/blob/main/CONTRIBUTING.md)

### 검색과 탭

**기억나는 단어 하나로 [파일 댓글, 이슈, DM을 함께 검색](https://work-system.dalpha.so/ko/docs/navigation/search/)하세요.** 결과 옆에 원문과 답글을 열어 결정을 확인하고, 파일을 오가며 참고할 이슈는 [플로팅 탭](https://work-system.dalpha.so/ko/docs/navigation/tabs/)에 남겨 둘 수 있습니다.

![‘리타기팅’으로 찾은 문서 댓글과 이슈, DM이 왼쪽에, 팀이 결정을 내린 대화가 오른쪽에 보입니다.](docs/assets/readme/search-and-tabs-ko.png)

채널의 글을 [DM으로 공유](https://work-system.dalpha.so/ko/docs/threads/messages/)해 따로 의논할 수도 있습니다. 새 답글은 DM에 남고, 공유해도 원래 채널의 열람 권한은 바뀌지 않습니다. 원문의 **Shares** 탭에서는 내가 볼 수 있는 후속 대화를 다시 찾을 수 있습니다.

![왼쪽 DM에 공유된 글에서 오른쪽의 원래 논의와 이슈를 연 화면](docs/assets/readme/shared-thread-ko.png)

### 예시 프로젝트로 직접 해 보기

[팀의 예산 논의가 하나의 PR이 되기까지 →](docs/spring-sale.ko.md)

가이드에 있는 기획서와 PostgreSQL 데이터로 예산 조정안을 직접 만들어 보세요. Agent와 예산을 비교하고, 변경한 문서와 데이터를 한 PR에 담은 뒤 SQL로 총액을 검산합니다.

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
