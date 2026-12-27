<h1 align="center">
  <img src="docs/assets/work-system.png" width="40" height="40" align="top" alt="">
  Work System
</h1>

<p align="center">
  <strong>사람과 AI Agent가 함께 일하는 협업 도구입니다.</strong><br>
  내 Mac이나 팀 서버에 직접 설치하세요.<br>
  팀 채팅, GitHub 프로젝트와 PostgreSQL 편집을 한곳에서 합니다.
</p>

<p align="center">
  <a href="#주요-기능">주요 기능</a> ·
  <a href="#시작하기">시작하기</a> ·
  <a href="https://work-system.dalpha.so/ko/">데모</a> ·
  <a href="https://work-system.dalpha.so/ko/docs/">사용 가이드</a> ·
  <a href="https://github.com/dalphakr/work-system-plugin">플러그인</a> ·
  <a href="#라이선스">라이선스</a> ·
  <a href="README.md">English</a>
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/workspace-ko-dark.png">
  <img width="100%" src="docs/assets/workspace-ko.png" alt="Work System 분할 화면. 왼쪽에는 프로젝트 채널이, 오른쪽에는 Agent가 릴리스 노트와 이슈 현황을 검토한 답글이 열려 있습니다.">
</picture>

## Work System을 만든 이유

PR에는 무엇을 바꿨는지가 나옵니다. 왜 바꿨는지는 지난주 팀 채팅이나 담당자만 볼 수 있는 AI 대화에 남아 있을 때가 많습니다.

Work System에서는 **팀의 스레드가 곧 Agent의 작업 세션입니다.** 질문이 나온 글에서 바로 Codex나 Claude Code를 부르면 앞뒤 대화가 함께 전달됩니다. 혼자 여러 방법을 검토한 뒤 답변과 작업 기록 중 필요한 부분을 그 자리에서 팀에 공개할 수 있습니다.

**프로젝트 하나에 팀의 GitHub 저장소 하나와 각자 Mac의 작업 폴더가 연결됩니다.** 합의한 답글을 이슈로 만들고 그 이슈의 브랜치에서 작업합니다. 이슈에 답글로 PR을 올리면 리뷰어가 코드 한 줄이나 DB의 값 하나를 왜 바꿨는지 처음 질문까지 거슬러 올라갈 수 있습니다.

## 주요 기능

| 기능 | 할 수 있는 일 |
| --- | --- |
| [스레드](#스레드와-채널) | 채널에서 관심 있는 답글만 구독하고 **Home → Threads**에서 새 소식을 봅니다. |
| [DM](#dm) | 채널 글을 동료나 그룹, 나와의 대화로 가져와 검토합니다. |
| [프로젝트와 Git](#프로젝트와-git) | 답글을 이슈로 만들고 로컬 폴더에서 작업한 뒤 같은 스레드에 PR을 올립니다. |
| [파일](#프로젝트-파일) | Markdown을 편집하고 PDF를 검색하며 문장이나 코드 한 줄에 댓글을 답니다. |
| [Structured Data](#structured-data) | PostgreSQL 표를 편집하고 [데이터 변경을 리뷰](#데이터베이스-변경-pr)합니다. [Markdown에 SQL](#markdown에서-실행하는-sql)을 넣어 차트도 만듭니다. |
| [AI 모델과 Agent](#ai-모델과-agent) | 로컬 Agent를 실행하고 클라우드 Agent를 부릅니다. 작업 요청은 스레드에서 승인합니다. |
| [Custom Apps](#custom-apps와-플러그인) | 팀이 만든 플러그인으로 위젯과 커스텀 파일 형식, 전용 편집기를 추가합니다. |
| [검색과 탭](#검색과-탭) | 답글에서 결정 사항을 찾고, 파일을 바꿔 가며 참고합니다. |

### 스레드와 채널

[채널](https://work-system.dalpha.so/ko/docs/threads/channels/)은 워크스페이스 전체에 만들 수도 있고, 프로젝트나 저장소 안의 특정 폴더에 만들 수도 있습니다. 글을 쓰면 스레드가 열리고 **답글 하나하나에서 다시 대화를 이어갈 수 있습니다.** 배포 논의에서 데이터 이관만 맡았다면 그 답글부터 구독하세요.

<p align="center">
  <a href="docs/assets/readme/threads-inbox.png"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/threads-inbox-dark.png"><img width="100%" src="docs/assets/readme/threads-inbox.png" alt="Home의 Threads에서 프로젝트 채널 두 곳과 팀 디자인 채널의 읽지 않은 답글을 모아 봅니다."></picture></a>
</p>

- **새 소식 따라가기** · [Home → Threads](https://work-system.dalpha.so/ko/docs/navigation/inbox/)에 내가 썼거나 답했거나 구독한 대화가 모입니다. 내가 보낸 글은 **Sent**에서 찾습니다. **Later**에 저장한 글을 완료로 표시해도 팀의 이슈 상태는 그대로입니다.
- **결론을 채널에 알리기** · 답글을 보낼 때 [Send to channel](https://work-system.dalpha.so/ko/docs/threads/writing/)을 켜면 같은 답글이 채널과 원래 질문 아래에 함께 보입니다.

### DM

`⌘N`으로 [일대일 대화나 그룹 DM](https://work-system.dalpha.so/ko/docs/threads/messages/)을 엽니다. 아래에서 Anna는 Mina가 채널에 올린 질문을 James에게 공유합니다. 둘이 구현 방법을 상의한 다음 원래 글로 돌아가 Mina에게 답할 수 있습니다. 원문은 기존에 읽을 권한이 있는 사람만 열 수 있습니다.

<p align="center">
  <a href="docs/assets/readme/direct-messages.png"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/direct-messages-dark.png"><img width="100%" src="docs/assets/readme/direct-messages.png" alt="Anna가 Atlas 채널의 질문을 James와의 DM에 공유해 필터 저장 방식을 상의합니다."></picture></a>
</p>

**나와의 DM을 개인 메모장으로 쓸 수 있습니다.** 검토할 글을 나에게 보내고 로컬 Agent와 여러 방안을 비교한 뒤, 결론만 팀에 전달해 보세요.

### 프로젝트와 Git

워크스페이스에는 여러 [프로젝트](https://work-system.dalpha.so/ko/docs/projects/setup/)를 만들 수 있습니다. 새 GitHub 저장소를 만들거나 기존 저장소를 연결하면, 팀원들은 복제하기 전에도 Work System에서 파일을 읽을 수 있습니다.

아래 예시에서 **Studio**는 팀의 워크스페이스이고, **Atlas**는 GitHub의 `example/atlas` 저장소를 연결한 프로젝트입니다. 각자 Mac에 저장소를 복제하거나 **Link local folder → Choose existing folder**에서 `~/Projects/atlas`처럼 이미 쓰던 폴더를 선택합니다.

<p align="center">
  <a href="docs/assets/readme/new-project.png"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/new-project-dark.png"><img width="334" src="docs/assets/readme/new-project.png" alt="GitHub의 example/atlas 저장소로 Atlas 프로젝트를 만들고 이슈 번호 앞에 ATL을 붙입니다."></picture></a>
  <a href="docs/assets/readme/local-folder.png"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/local-folder-dark.png"><img width="464" src="docs/assets/readme/local-folder.png" alt="Mac에 있는 Git 작업 폴더와 프로젝트를 연결합니다."></picture></a>
</p>


#### 댓글에서 PR까지

팀은 Mina의 질문을 계기로 보기마다 필터를 따로 저장하기로 했습니다. 이 결정을 **ATL-128** 이슈로 만들었습니다.

1. **합의한 내용을 이슈로 만듭니다.** 프로젝트의 글, 답글, 파일 댓글에서 [Create new issue](https://work-system.dalpha.so/ko/docs/projects/issues/)를 선택하세요. 담당자와 기한을 정하고 **My issues**에서 내 일을 모아 봅니다. 이슈에 다른 이슈로 답하면 작업을 나눌 수 있습니다.
2. **이슈 브랜치에서 작업합니다.** **Set as current issue**를 누르면 연결한 폴더에 이슈 브랜치를 만들거나 기존 브랜치로 전환합니다. Work System, 외부 편집기, 로컬 Agent 모두 같은 파일을 봅니다. 다른 브랜치에서 실수로 시작한 작업은 가져올 수 있고, 남겨 둔 변경은 원래 브랜치로 돌아올 때 복원됩니다.
3. **이슈에 PR로 답합니다.** 제출할 변경만 고릅니다. 동료는 **Reviews**에서 변경 전후를 비교하고 코드 한 줄이나 특정 셀에 댓글을 남깁니다. 수정 요청과 승인도 이슈 아래에 남습니다.

<p align="center">
  <a href="docs/assets/readme/issue.png"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/issue-dark.png"><img width="396" src="docs/assets/readme/issue.png" alt="채널 글에 연결된 이슈 ATL-128, 담당자와 기한입니다."></picture></a>
  <a href="docs/assets/readme/file-comment.png"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/file-comment-dark.png"><img width="396" src="docs/assets/readme/file-comment.png" alt="릴리스 노트의 한 문장을 인용해 복구 절차를 묻는 댓글입니다."></picture></a>
</p>

### 프로젝트 파일

**Project Files**에서 평소 편집기에 열어 두던 폴더를 사용합니다. 문서를 고쳐 저장하면 터미널의 `git diff`에도 변경 내용이 나타납니다. 아래 왼쪽에는 수정한 파일 두 개와 추가한 파일 하나가 표시됩니다. 오른쪽은 팀의 이슈 수를 차트로 보여 주는 Markdown 배포 체크리스트입니다.

<p align="center">
  <a href="docs/assets/readme/project-files.png"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/project-files-dark.png"><img width="100%" src="docs/assets/readme/project-files.png" alt="ATL-128 브랜치에서 연 Markdown 배포 체크리스트와 파일 트리의 변경 표시 세 개입니다."></picture></a>
</p>

- **문서 편집** · [Markdown](https://work-system.dalpha.so/ko/docs/files/markdown/)에서 `/`로 표와 콜아웃, 체크리스트를 넣고 `[[`로 파일을 연결합니다. 편집 도중 외부에서 같은 파일을 바꾸면 어느 쪽을 남길지 선택합니다.
- **문장에 댓글 달기** · 코드나 문장을 선택하고 `⌘⇧M`을 눌러 [인용 댓글](https://work-system.dalpha.so/ko/docs/files/comments/)을 씁니다. 인용문을 누르면 원래 위치로 돌아갑니다. 파일에는 댓글 표시가 섞이지 않습니다.
- **[PDF와 미디어](https://work-system.dalpha.so/ko/docs/files/media/) 검토** · `⌘F`로 PDF를 검색하고, 이미지를 확대하거나 첨부한 음성과 영상을 재생합니다.

#### PR에 담을 변경 선택

[로컬 폴더](https://work-system.dalpha.so/ko/docs/files/browse/)에서 파일의 변경 전후를 비교합니다. 아래는 보기마다 필터 설정을 따로 저장하도록 고친 예입니다.

<p align="center">
  <a href="docs/assets/readme/file-diff.png"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/file-diff-dark.png"><img width="100%" src="docs/assets/readme/file-diff.png" alt="filters.ts에서 저장 키에 보기 ID를 추가한 변경 전후를 비교합니다."></picture></a>
</p>

[PR 작성 화면](https://work-system.dalpha.so/ko/docs/projects/changes/)에서 구현 코드와 릴리스 노트만 골라 [리뷰를 요청](https://work-system.dalpha.so/ko/docs/projects/reviews/)합니다. 아직 작업 중인 단축키 문서는 내 Mac에 남습니다.

<p align="center">
  <a href="docs/assets/readme/select-changes.png"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/select-changes-dark.png"><img width="100%" src="docs/assets/readme/select-changes.png" alt="세 파일 중 두 개만 선택해 PR 초안을 작성합니다."></picture></a>
</p>

### Structured Data

워크스페이스를 만들면 PostgreSQL 데이터베이스가 함께 생깁니다. [기존 PostgreSQL을 연결](https://work-system.dalpha.so/ko/docs/data/databases/)할 수도 있습니다. [Supabase의 테이블 편집기](https://supabase.com/docs/guides/database/tables)처럼 스키마를 살펴보고, 행을 필터링하고, 셀을 편집하거나 SQL을 실행하세요. 고객 상태가 바뀐 이유는 해당 행의 대화에서 확인할 수 있습니다.

<p align="center">
  <a href="docs/assets/readme/structured-data.png"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/structured-data-dark.png"><img width="100%" src="docs/assets/readme/structured-data.png" alt="ATL-124에서 연 고객 테이블에 필터, 구조 탭, 고객별 담당자와 행별 댓글 수가 보입니다."></picture></a>
</p>

[Entity](https://work-system.dalpha.so/ko/docs/data/entities/)는 고객 ID처럼 같은 키를 가진 여러 표의 행과 대화를 모아 줍니다. [Metric](https://work-system.dalpha.so/ko/docs/data/metrics/)으로 매출 계산 방식을 한 번 정의해 두면 월별로 보든 고객군별로 보든 같은 기준으로 집계할 수 있습니다.

<p align="center">
  <a href="docs/assets/readme/entity.png"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/entity-dark.png"><img width="396" src="docs/assets/readme/entity.png" alt="Stark Logistics 고객 정보에 관련 거래 내역과 논의가 연결됩니다."></picture></a>
  <a href="docs/assets/readme/metric.png"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/metric-dark.png"><img width="396" src="docs/assets/readme/metric.png" alt="SQL로 매출 지표를 정의하고 월별 추이를 미리 확인합니다."></picture></a>
</p>

#### 데이터베이스 변경 PR

**GitHub 계정이나 Git 저장소 없이도 [데이터 전용 PR](https://work-system.dalpha.so/ko/docs/data/changes/)을 만들고 병합할 수 있습니다.** 파일도 바꿨다면 함께 검토하세요. 아래 PR에는 Markdown 보고서와 보고서가 참조하는 테이블 두 개가 함께 들어 있습니다.

<p align="center">
  <a href="docs/assets/readme/mixed-review.png"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/mixed-review-dark.png"><img width="100%" src="docs/assets/readme/mixed-review.png" alt="병합 준비가 끝난 PR에 Markdown 보고서와 테이블 두 개가 함께 있습니다."></picture></a>
</p>

1. Structured Data에서 이슈를 고릅니다. 셀을 편집하거나 SQL을 실행하고 [테이블 구조](https://work-system.dalpha.so/ko/docs/data/tables/)를 바꿉니다. 제출하기 전까지 변경 사항은 내 기기에 저장됩니다.

   <p align="center">
     <a href="docs/assets/readme/table-editor.png"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/table-editor-dark.png"><img width="100%" src="docs/assets/readme/table-editor.png" alt="고객 표에서 수정한 셀, 삭제한 행, 추가한 행을 구분합니다."></picture></a>
   </p>

2. 검토할 테이블을 고릅니다. 동료는 바뀐 셀에 직접 댓글을 달거나 열 정의가 어떻게 달라졌는지 나란히 비교합니다.

   <p align="center">
     <a href="docs/assets/readme/row-review.png"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/row-review-dark.png"><img width="396" src="docs/assets/readme/row-review.png" alt="고객 상태를 바꾼 행에 리뷰어가 의견을 남깁니다."></picture></a>
     <a href="docs/assets/readme/schema-review.png"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/schema-review-dark.png"><img width="396" src="docs/assets/readme/schema-review.png" alt="주문 테이블의 열 타입 변경과 열 추가 및 삭제를 비교합니다."></picture></a>
   </p>

3. 충돌을 해결하고 병합합니다. 나중에 되돌릴 수 있는 변경은 **History → Revert**에서 원래 값으로 복원하는 수정안을 만들어 다시 검토합니다.

#### Markdown에서 실행하는 SQL

**병합 전에 보고서의 숫자가 어떻게 달라질지 미리 봅니다.** 예를 들어 가격을 바꾸는 PR의 설명에 매출 집계 쿼리를 넣으면 새 가격 기준으로 차트가 그려집니다. 일반 스레드에서 같은 쿼리를 실행하면 현재 가격 기준으로 매출을 볼 수 있습니다.

<p align="center">
  <a href="docs/assets/readme/data-changes.png"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/data-changes-dark.png"><img width="396" src="docs/assets/readme/data-changes.png" alt="PR에 포함된 고객 데이터와 주문 테이블 구조 변경입니다."></picture></a>
  <a href="docs/assets/readme/report.png"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/report-dark.png"><img width="396" src="docs/assets/readme/report.png" alt="보고서에 월별 매출이 선 그래프로 표시됩니다."></picture></a>
</p>

[Evidence](https://github.com/evidence-dev/evidence)처럼 Markdown과 SQL로 보고서를 만듭니다. 이슈가 있는 워크스페이스에서 아래 예제를 문서나 스레드에 붙여 넣으면 상태별 이슈 수가 막대그래프로 표시됩니다. 기본 제공 읽기 전용 뷰에서 각자 볼 권한이 있는 이슈만 집계합니다.

````markdown
```sql issues_by_status
SELECT status, count(*) AS total
FROM work_system.issues
GROUP BY status
ORDER BY total DESC, status
```

{% bar_chart data="issues_by_status" x="status" y="total" title="Issues by status" /%}
````

이 예제에서 SQL 편집기는 상태별로 네 행을 반환합니다. Markdown은 같은 결과를 막대그래프로 보여줍니다.

<p align="center">
  <a href="docs/assets/readme/sql-editor.png"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/sql-editor-dark.png"><img width="396" src="docs/assets/readme/sql-editor.png" alt="SQL 편집기에서 이슈 수를 상태별로 집계합니다."></picture></a>
  <a href="docs/assets/readme/markdown-chart.png"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/markdown-chart-dark.png"><img width="396" src="docs/assets/readme/markdown-chart.png" alt="release-status.md에 같은 쿼리의 결과가 막대그래프로 표시됩니다."></picture></a>
</p>

[쿼리 블록](https://work-system.dalpha.so/ko/docs/data/queries/)으로 표와 차트, 드롭다운을 만들 수 있습니다. 다른 쿼리에서는 `{{ issues_by_status }}`로 위 결과를 참조할 수 있습니다.

문서에 쿼리를 여러 개 넣으면 주요 지표와 월별 추이를 한 화면에서 볼 수 있습니다.

<p align="center">
  <a href="docs/assets/readme/monthly-report.png"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/monthly-report-dark.png"><img width="100%" src="docs/assets/readme/monthly-report.png" alt="Markdown 보고서에서 매출과 주문 수, 여섯 달의 추이를 비교합니다."></picture></a>
</p>

### AI 모델과 Agent

**공용 모델**은 채널을 요약하고 PR 설명을 작성합니다. **로컬 Agent**는 Mac에서 Codex나 Claude Code로 실행합니다. 구독 계정이나 API 키를 연결하거나, Codex에서 Ollama나 LM Studio를 통해 도구 호출을 지원하는 로컬 모델을 쓸 수 있습니다. 팀이 [클라우드 Agent](https://work-system.dalpha.so/ko/docs/agents/cloud/)를 연결하면 공개 스레드에서 이름을 멘션해 부를 수 있습니다.

**AI Models & Agents → Activity**에서 진행 중인 작업, 내 결정을 기다리는 요청, 끝난 작업을 모아 봅니다. 작업을 선택하면 해당 대화로 돌아갑니다.

<p align="center">
  <a href="docs/assets/readme/agent-activity.png"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/agent-activity-dark.png"><img width="100%" src="docs/assets/readme/agent-activity.png" alt="Activity에서 승인을 기다리는 Codex, 마이그레이션을 확인하는 Claude Code와 완료된 작업 두 건을 보여 줍니다."></picture></a>
</p>

- **Agent가 본 내용 확인** · [Context](https://work-system.dalpha.so/ko/docs/agents/context/)에서 요청과 함께 전달된 채널 요약, 최근 활동과 글을 살펴봅니다. 작업 기록을 펼쳐 읽은 파일, 실행한 명령과 도구의 결과도 확인합니다.
- **다른 방안 검토** · 첫 작업이 진행되는 동안 이전 질문에서 [별도 대화](https://work-system.dalpha.so/ko/docs/agents/run/)를 시작해 다른 방법을 시도합니다. 대화는 나뉘어도 두 Agent는 같은 로컬 폴더를 사용합니다.
- **승인과 공유** · 글 게시나 커밋 푸시 등에 [승인 규칙](https://work-system.dalpha.so/ko/docs/agents/mcp/)을 설정합니다. 로컬 Agent와 나눈 대화는 [비공개로 시작](https://work-system.dalpha.so/ko/docs/threads/private/)합니다. 글 하나만 공개하거나 그 아래 답글까지 공개하고 작업 기록을 포함할지도 고를 수 있습니다.

<p align="center">
  <a href="docs/assets/readme/sharing.png"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/sharing-dark.png"><img width="396" src="docs/assets/readme/sharing.png" alt="원글만 공개하거나 답글과 작업 기록을 함께 공개할 수 있습니다."></picture></a>
  <a href="docs/assets/readme/work-log.png"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/work-log-dark.png"><img width="396" src="docs/assets/readme/work-log.png" alt="펼친 작업 기록에서 맥락, 명령, 데이터 조회와 수정한 파일을 확인합니다."></picture></a>
</p>

[다른 Mac에서 대화를 이어갈 수 있습니다](https://work-system.dalpha.so/ko/docs/agents/sessions/). 실행 중인 작업과 제출하지 않은 파일 변경은 원래 Mac에 남습니다.

### Custom Apps와 플러그인

**Custom Apps**에서 팀이 설치한 플러그인과 [기본 제공 앱](plugins)인 Markdown, PDF, Media를 엽니다. 릴리스 노트가 어느 저장소에 있는지 기억나지 않을 때는 Markdown에서 한 번 검색해 [여러 프로젝트의 문서](https://work-system.dalpha.so/ko/docs/plugins/overview/)를 함께 찾을 수 있습니다.

<p align="center">
  <a href="docs/assets/readme/custom-apps.png"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/custom-apps-dark.png"><img width="100%" src="docs/assets/readme/custom-apps.png" alt="기본 Markdown 앱으로 Atlas와 Handbook에서 배포 문서를 찾습니다. 왼쪽에 팀이 설치한 Board와 CRM도 있습니다."></picture></a>
</p>

자주 쓰는 앱은 사이드바에 고정하고, 글을 쓸 때는 `$`로 앱을 추가하세요. 로컬 Agent가 작업 폴더에서 릴리스 노트를 읽을 수도 있고, 플러그인으로 고객을 조회해 답글에 직접 조작할 수 있는 카드를 띄울 수도 있습니다.

<p align="center">
  <a href="docs/assets/readme/private-thread.png"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/private-thread-dark.png"><img width="396" src="docs/assets/readme/private-thread.png" alt="비공개 답글에서 Agent가 배포 전 확인할 일을 정리합니다."></picture></a>
  <a href="docs/assets/readme/widget.png"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/widget-dark.png"><img width="396" src="docs/assets/readme/widget.png" alt="CRM 위젯에 고객별 담당자와 상태가 나타납니다."></picture></a>
</p>

#### 플러그인과 커스텀 파일 확장자

**Custom Apps → Browse plugins**에서 이름과 카테고리, 확장자로 [커뮤니티 플러그인](https://github.com/dalphakr/work-system-plugin)을 찾을 수 있습니다. 독립 도구, 스레드 위젯, 파일 편집기를 추가해 보세요. `.xlsx`를 검색하고 GridCraft 옆의 **Install**을 누르세요. 지원 형식과 Agent 스킬을 확인한 뒤 **Add**를 누르면 팀에서 함께 쓸 수 있습니다. 프로젝트의 Excel 파일을 편집하면 Git에서 변경을 확인할 수 있습니다. 첨부 파일은 읽기 전용으로 미리 봅니다.

지원하는 편집기에서 **Save a copy**를 누르면 프로젝트에 새 파일을 만들거나 **Download**로 기기에 받을 수 있습니다. 같은 기기에서 프로젝트를 다시 열면 현재 권한을 확인하고 선택했던 미디어를 다시 연결합니다. **Print…**로 문서를 인쇄하고 파일 메뉴의 **Open in**에서 새 탭이나 분할 보기를 선택할 수 있습니다.

영상 편집 플러그인에서 렌더링이나 편집용 저해상도 프록시 생성을 요청하면 **Background jobs**에 나타납니다. 이때부터 원래 탭을 닫아도 됩니다. 결과물을 저장할 때까지 Work System은 열어 두세요.

[플러그인 기여 가이드](https://github.com/dalphakr/work-system-plugin/blob/main/CONTRIBUTING.md)에는 HTML과 JavaScript로 독립 화면을 만들어 등록하는 예제가 있습니다.

![Work System 프로젝트의 Excel 파일을 연 GridCraft](https://raw.githubusercontent.com/dalphakr/work-system-plugin/v0.1.0/docs/gridcraft.png)

Work System은 [ChatGPT 플러그인 패키지 형식](https://developers.openai.com/plugins/build/plugins)을 그대로 사용합니다. 루트의 `plugin.json`에 앱 정보를 적고, `mcp.json`에 MCP 서버 설정을, `skills/`에 Agent가 따를 작업 지침을 넣을 수 있습니다. 위젯은 MCP Apps나 [`window.openai.callTool`](apps/web/src/features/plugins/openai-compat.js)을 통해 스레드 안에서 도구를 호출합니다.

팀이 만든 플러그인은 [프로젝트 폴더나 ZIP으로 배포](https://work-system.dalpha.so/ko/docs/plugins/manage/)할 수 있습니다. 외부 MCP 서버도 연결할 수 있습니다. [커스텀 파일 확장자](https://work-system.dalpha.so/ko/docs/plugins/custom-files/)를 정의하면 Git 폴더 하나를 파일처럼 열고 편집할 수 있습니다. 이 저장소에 두 가지 실행 예제가 들어 있습니다.

| 예제 | 디스크에 저장되는 형식 | 앱에서 할 수 있는 일 |
| --- | --- | --- |
| [CRM](apps/local/skills/work-system-plugin/examples/crm) | JSON 파일이 든 `.company` 폴더 | 고객 정보 편집, 영업 현황 조회, 스레드에 고객 카드 표시 |
| [Board](apps/local/skills/work-system-plugin/examples/board) | SQLite DB가 든 `.board` 폴더 | Todo, Doing, Done 사이에서 카드 이동 |

**CRM**에서는 고객사 파일을 영업 단계별로 모아 보고 카드를 눌러 해당 고객 정보를 엽니다.

<p align="center">
  <a href="docs/assets/readme/crm-pipeline.png"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/crm-pipeline-dark.png"><img width="100%" src="docs/assets/readme/crm-pipeline.png" alt="CRM 예제에서 고객사 파일을 영업 단계별로 분류합니다."></picture></a>
</p>

**Board**에서는 SQLite에 저장된 파일을 세 열의 작업 보드로 엽니다.

<p align="center">
  <a href="docs/assets/readme/board.png"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/board-dark.png"><img width="100%" src="docs/assets/readme/board.png" alt="SQLite에 저장된 release.board 파일이 세 열의 작업 보드로 열립니다."></picture></a>
</p>

#### Agent와 플러그인 만들기

[플러그인 제작 가이드](https://work-system.dalpha.so/ko/docs/plugins/build/)에서는 `campaign.json`과 `brief.md`로 예산 관리 화면을 만듭니다. 사람은 화면에서 금액을 조정하고, Agent는 같은 파일을 직접 수정합니다. 변경 이력은 Git에 남습니다.

![채널별 예산과 집행액을 보여주는 Campaigns 플러그인 예시](docs/assets/campaign-ko.png)

### 검색과 탭

`⌘K`로 글과 답글에서 원하는 문구를 [검색](https://work-system.dalpha.so/ko/docs/navigation/search/)합니다. 작성자, 프로젝트, 날짜, 글 종류로 결과를 좁힙니다. 결정 사항을 찾았다면 작업 중인 파일 옆에서 확인하세요.

- **잠깐 볼 때** · 링크를 길게 눌러 Drawer에서 미리 보고 `Esc`로 돌아갑니다.
- **나란히 비교할 때** · [분할 화면](https://work-system.dalpha.so/ko/docs/navigation/tabs/)에 이슈와 파일을 함께 띄웁니다. 각 화면에서 독립적으로 앞뒤로 이동할 수 있습니다.
- **여러 파일에서 참고할 때** · `⌘⇧J`로 이슈를 플로팅 탭으로 옮깁니다. 다른 파일을 읽다가 `⌘J`를 누르면 그 위에 이슈가 다시 나타납니다.

`⌃1`부터 `⌃6`까지 순서대로 Home, DM, Project Files, Structured Data, AI Models & Agents, Custom Apps를 엽니다. 실수로 닫은 탭은 `⌘⇧T`로 다시 엽니다.

## 업무 기록이 저장되는 곳

대화와 이슈, 리뷰는 [팀이 운영하는 서버](https://work-system.dalpha.so/ko/docs/concepts/ownership/)에 저장됩니다. 파일은 Git과 각자의 Mac에, 표는 PostgreSQL에 남습니다. 로컬 Agent와 나눈 대화는 본인 계정으로 비공개 동기화됩니다. 외부 모델을 사용하면 해당 요청에 필요한 맥락이 모델에 전달됩니다.

## 시작하기

한 대의 Mac에서 시작하려면 **Work System Server**를 설치하세요. 앱과 서버, PostgreSQL이 함께 들어 있습니다. 데스크톱 앱은 **Apple Silicon Mac과 macOS 15 이상**에서 실행됩니다.

| 사용 환경 | 최신 버전 다운로드 | 첫 단계 |
| --- | --- | --- |
| 혼자 쓰거나 Mac 한 대를 팀 서버로 사용 | [Work System Server](https://github.com/dalphakr/work-system/releases/latest/download/Work-System-Integrated-macOS-arm64.dmg) | [워크스페이스 만들기](https://work-system.dalpha.so/ko/docs/start/create/) |
| 기존 팀에 참여 | [Work System](https://github.com/dalphakr/work-system/releases/latest/download/Work-System-macOS-arm64.dmg) | [초대 링크 열기](https://work-system.dalpha.so/ko/docs/start/join/) |
| Linux에서 팀 서버 운영 | [Docker 빌드 파일](https://github.com/dalphakr/work-system/releases/latest/download/Work-System-Server-Docker.tar.gz) | [서버 실행](https://work-system.dalpha.so/ko/docs/hosting/docker/) 후 Mac 접속용 앱에서 설정 코드 입력 |

두 Mac 앱 모두 GitHub Releases를 통한 서명된 업데이트를 지원합니다. **접속용 Work System 0.1.1685 이하**를 사용 중이면 [최신 릴리스](https://github.com/dalphakr/work-system/releases/latest)에 `desktop-update.json`이 포함된 뒤 해당 버전의 접속용 앱을 한 번 직접 설치하세요. 이후 업데이트는 GitHub에서 직접 받습니다.

**새로 시작할 때**는 소유자 계정을 만드세요. **초대받았다면** 초대 링크를 열고 내 계정을 설정하세요.

**휴대폰에서 쓰려면** [iPhone 또는 Android 앱을 빌드](apps/mobile/README.md)하고 같은 워크스페이스 주소와 계정으로 로그인하세요. 이동 중에도 대화에 참여하고 이슈를 수정하거나 파일과 데이터베이스의 내용을 확인할 수 있습니다.

<p align="center">
  <a href="docs/assets/readme/setup.png"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/setup-dark.png"><img width="396" src="docs/assets/readme/setup.png" alt="워크스페이스 이름과 소유자 정보를 입력하는 설정 화면입니다."></picture></a>
  <a href="docs/assets/readme/invitation.png"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/invitation-dark.png"><img width="396" src="docs/assets/readme/invitation.png" alt="초대받은 팀원이 이름과 비밀번호를 입력해 Studio에 참여합니다."></picture></a>
</p>

새 워크스페이스를 만들 때는 채널 요약과 PR 설명에 쓸 [공용 모델](https://work-system.dalpha.so/ko/docs/agents/models/)을 연결합니다. 구독 계정, API 키 또는 로컬 모델을 사용할 수 있습니다.

내 Mac에서 Agent를 실행하려면 **AI Models & Agents → Agents → Add agent**에서 실행 프로그램과 모델을 고르세요.

<p align="center">
  <a href="docs/assets/readme/workspace-model.png"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/workspace-model-dark.png"><img width="396" src="docs/assets/readme/workspace-model.png" alt="구독, API 키 또는 로컬 모델로 공용 모델을 등록합니다."></picture></a>
  <a href="docs/assets/readme/local-agent.png"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/local-agent-dark.png"><img width="396" src="docs/assets/readme/local-agent.png" alt="로컬 Agent가 사용할 Codex와 모델을 선택합니다."></picture></a>
</p>

### 설치 후 첫 작업

- **새 워크스페이스에서** 채널이나 나와의 DM에 [첫 글](https://work-system.dalpha.so/ko/docs/start/first-thread/)을 쓰고 답글별로 주제를 나눠 보세요. GitHub 계정이 없어도 됩니다.
- **[Codex나 Claude Code를 연결](https://work-system.dalpha.so/ko/docs/agents/local/)했다면** 답글에서 **Write with AI**를 선택하고 “합의한 내용과 아직 정하지 못한 일을 나눠 줘”라고 요청해 보세요.
- **[프로젝트 폴더를 연결](https://work-system.dalpha.so/ko/docs/projects/setup/)했다면** 스레드 옆에 문서를 열고 Agent에게 합의한 내용과 다른 부분을 찾아 [수정안을 제안](https://work-system.dalpha.so/ko/docs/start/first-change/)해 달라고 해보세요.

<p align="center">
  <a href="docs/assets/readme/write-with-ai.png"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/write-with-ai-dark.png"><img width="100%" src="docs/assets/readme/write-with-ai.png" alt="Write with AI에서 Codex에게 아직 결론을 내리지 못한 안건을 묻습니다."></picture></a>
</p>

## 개발과 기여

[아키텍처](docs/architecture.md)에서 [데스크톱 앱](apps/desktop), [웹 클라이언트](apps/web), [로컬 런타임](apps/local), [서버](apps/server)의 역할을 확인하세요. Node.js 22.24.0과 [package.json](package.json)에 고정된 pnpm 버전으로 `pnpm install --frozen-lockfile`을 실행하고 변경한 패키지를 검사합니다.

[기여 방법](CONTRIBUTING.md) · [이슈](https://github.com/dalphakr/work-system/issues) · [보안 문제 비공개 신고](SECURITY.md) · [macOS 빌드와 배포](ops/release-mac.md) · [릴리스](https://github.com/dalphakr/work-system/releases)

## 라이선스

Copyright © 2026 주식회사 달파 (DALPHA Inc.) and Jinsu Choi.

Work System은 [Elastic License 2.0(ELv2)](LICENSE)에 따라 소스 코드를 공개합니다. 개인이나 조직이 자신의 업무를 위해 직접 설치하고 운영할 수 있습니다. 회사 규모와 관계없이 영리 목적의 업무에도 쓸 수 있습니다.

Work System의 주요 기능을 상당 부분 이용할 수 있는 호스팅 또는 관리형 서비스를 제3자에게 제공할 수 없습니다. 무료 서비스에도 같은 제한이 적용됩니다.

[라이선스 적용 범위](NOTICE)는 권리자가 허락할 수 있는 모든 과거·현재·향후 커밋과 릴리스입니다. 이미 부여된 권리는 그대로 유지됩니다. 제3자 자료와 별도 라이선스가 있는 구성 요소에는 각각의 조건이 적용됩니다.

[상표 사용 안내](TRADEMARK.md) · [제3자 고지](THIRD_PARTY_NOTICES.md)
