<h1 align="center">
  <img src="docs/assets/work-system.png" width="40" height="40" align="top" alt="">
  Work System
</h1>

<p align="center">
  <strong>혼자 쓰던 AI 세션이 팀의 스레드가 됩니다.</strong><br>
  Work System은 내 Mac이나 팀 서버에서 직접 운영하는 협업 도구입니다.<br>
  Codex나 Claude Code와 나눈 대화에서 Issue를 만들고 파일과 DB 변경을 한 PR로 검토하세요.
</p>

<p align="center">
  <a href="https://work-system.dalpha.so/ko/">데모</a> ·
  <a href="#시작하기">설치</a> ·
  <a href="https://work-system.dalpha.so/ko/docs/">사용 가이드</a> ·
  <a href="README.en.md">English</a>
</p>

[![봄 세일 예산을 두고 Codex와 나눈 대화가 팀의 결정, Issue, PR과 병합으로 이어지는 과정. 클릭하면 홈페이지에서 데모를 볼 수 있습니다.](docs/assets/thread-ko.png)](https://work-system.dalpha.so/ko/)

<p align="center">
  <a href="#데이터베이스-변경도-pr로">데이터 PR</a> ·
  <a href="#markdown으로-만드는-대시보드">Markdown과 SQL</a> ·
  <a href="#chatgpt-플러그인-형식">플러그인</a> ·
  <a href="#팀이-정의하는-파일-확장자">커스텀 확장자</a>
</p>

## 봄 세일 예산이 바뀌기까지

> 지난 봄 세일 때 왜 유튜브 광고비를 줄였죠?

당시 광고비 1달러당 매출은 유튜브가 3.10달러, 메타가 4.60달러였습니다. 다음 캠페인을 맡은 동료는 스레드 하나에서 이 수치가 실제 예산 변경으로 이어진 과정을 확인할 수 있습니다.

1. **분석은 비공개로 시작합니다.** 마케터가 프로젝트 채널에서 **Write with AI**를 선택하고 Codex에게 남은 닷새 동안 광고비를 어떻게 쓸지 묻습니다. Codex는 캠페인 파일과 채널별 실적을 보고 유튜브에서 메타로 1,000달러를 옮기자고 제안합니다.
2. **동료는 제안에 바로 답합니다.** 마케터는 **Make public**에서 어디까지 공개할지, 작업 기록도 포함할지 정합니다. 동료가 “기존 방문자에게 보여 주는 유튜브 광고는 유지하자”고 답하고, 팀은 합의한 글을 [Issue로 만듭니다](https://work-system.dalpha.so/ko/docs/projects/issues/).
3. **파일과 데이터를 한 PR에서 검토합니다.** 마케터와 Agent가 Issue 브랜치에서 작업한 뒤 [PR을 엽니다](https://work-system.dalpha.so/ko/docs/projects/reviews/). 리뷰어는 기획서의 예산표와 `ad_sets` 테이블에서 바뀐 행을 나란히 살펴봅니다. 총예산은 30,000달러 그대로이고, 기존 방문자 대상 광고도 계속 집행됩니다.

다음 캠페인에서는 같은 스레드에서 “이번 달 실적으로 다시 계산해 줘”라고 요청할 수 있습니다. Agent는 채널 요약과 앞선 논의를 함께 받습니다. 답변을 읽다가 근거가 궁금하면 [어떤 대화와 파일을 참고했는지](https://work-system.dalpha.so/ko/docs/agents/context/) 확인하세요.

## 시작하기

데스크톱 앱은 **macOS 15 이상을 설치한 Apple Silicon Mac**에서 실행됩니다. 아래 다운로드 링크는 항상 최신 정식 릴리스를 가리킵니다.

| 사용 환경 | 다운로드 | 첫 단계 |
| --- | --- | --- |
| 내 Mac에서 시작 | [Work System Server](https://github.com/dalphakr/work-system/releases/latest/download/Work-System-Integrated-macOS-arm64.dmg) | 통합 앱에서 [워크스페이스 만들기](https://work-system.dalpha.so/ko/docs/start/create/) |
| 팀 서버에 접속 | [Work System](https://github.com/dalphakr/work-system/releases/latest/download/Work-System-macOS-arm64.dmg) | [초대 링크로 참여하기](https://work-system.dalpha.so/ko/docs/start/join/) |
| Linux 서버에서 운영 | [Docker 빌드 파일](https://github.com/dalphakr/work-system/releases/latest/download/Work-System-Server-Docker.tar.gz) | [서버 설치](https://work-system.dalpha.so/ko/docs/hosting/docker/) 후 Mac 접속용 앱에서 설정 코드 입력 |

한 대의 Mac을 팀 서버로 쓰려면 그 Mac에만 통합 앱을 설치하고 팀원은 접속용 앱을 설치하세요. 새 워크스페이스를 만들 때는 채널 요약과 PR 설명에 쓸 [공용 모델](https://work-system.dalpha.so/ko/docs/agents/models/) 하나를 연결하세요. 구독 계정, API 키 또는 로컬 모델을 쓸 수 있습니다.

GitHub를 연결하기 전에도 [첫 스레드](https://work-system.dalpha.so/ko/docs/start/first-thread/)를 만들 수 있습니다. 평소 쓰는 [Codex나 Claude Code를 연결](https://work-system.dalpha.so/ko/docs/agents/local/)한 뒤 그 글에서 **Write with AI**를 선택해 “지금까지 합의한 내용과 아직 정하지 못한 일을 나눠 줘”라고 요청해 보세요.

## 데이터베이스 변경도 PR로

**GitHub 계정이나 Git 저장소 없이도 [데이터만 담은 PR](https://work-system.dalpha.so/ko/docs/data/changes/)을 만들고 병합할 수 있습니다.** 봄 세일 예산을 조정한다면 유튜브 광고 한 건을 중지하고 메타 광고 두 건을 추가한 내역만 올릴 수 있습니다. 같은 Issue에서 기획서도 고쳤다면 파일 변경까지 한 PR에 담을 수 있습니다.

[Supabase의 테이블 편집기](https://supabase.com/docs/guides/database/tables)처럼 **Structured Data**에서 PostgreSQL 테이블을 열고 셀을 직접 편집하거나 SQL을 실행하세요. [내장 DB와 외부 PostgreSQL](https://work-system.dalpha.so/ko/docs/data/databases/)을 모두 지원합니다.

- **변경과 리뷰** · Issue에서 수정한 값은 먼저 내 기기에 저장됩니다. PR에 담을 표를 고르면 동료는 바뀐 셀과 테이블 구조를 비교하고, 특정 금액에 바로 댓글을 달 수 있습니다.
- **충돌과 되돌리기** · 두 사람이 같은 셀을 바꿨다면 어느 값을 남길지 고릅니다. 적용한 뒤에도 **History**에서 되돌릴 수 있는 변경을 골라 원래 값으로 복원하는 PR을 올릴 수 있습니다.
- **[Entity](https://work-system.dalpha.so/ko/docs/data/entities/)와 [Metric](https://work-system.dalpha.so/ko/docs/data/metrics/)** · 광고 세트 ID로 여러 표에 흩어진 집행 내역과 대화를 모읍니다. ‘집행 중인 광고의 하루 예산’ 같은 지표는 한 번 정의해 여러 보고서에서 같은 기준으로 계산합니다.

## Markdown으로 만드는 대시보드

[Evidence](https://github.com/evidence-dev/evidence)처럼 Markdown에 이름을 붙인 SQL을 쓰고, 그 결과로 표와 차트를 그립니다. [광고 세트 예제](https://work-system.dalpha.so/ko/docs/data/tables/)를 만든 뒤 `brief.md`나 스레드에 아래 블록을 넣으면 채널별 하루 예산이 막대그래프로 표시됩니다.

````markdown
```sql channel_budget
SELECT channel, sum(daily_budget) AS total
FROM public.ad_sets
WHERE status = 'active'
GROUP BY channel
ORDER BY channel
```

{% bar_chart data="channel_budget" x="channel" y="total" /%}
````

**같은 쿼리로 병합 결과를 미리 볼 수 있습니다.** 일반 스레드에서는 원본을 읽고, PR 본문에서는 제안한 변경까지 반영해 보여줍니다. 결과는 읽는 사람의 DB 권한을 따릅니다.

| 하루 예산 | 일반 스레드 | PR 본문 |
| --- | ---: | ---: |
| 메타 | 952달러 | 1,152달러 |
| 유튜브 | 280달러 | 80달러 |
| 구글 | 564달러 | 564달러 |
| 틱톡 | 520달러 | 520달러 |
| **합계** | **2,316달러** | **2,316달러** |

유튜브에서 메타로 하루 200달러씩, 닷새 동안 총 1,000달러를 옮기는 안입니다. 병합하면 일반 스레드에서도 새 예산을 조회할 수 있습니다.

[쿼리 블록](https://work-system.dalpha.so/ko/docs/data/queries/)에 드롭다운을 연결해 독자가 채널을 고르게 하거나, 다른 쿼리에서 `{{ channel_budget }}`을 참조해 전체 합계를 표시할 수도 있습니다.

## ChatGPT 플러그인 형식

Work System은 [ChatGPT 플러그인 패키지 형식](https://developers.openai.com/plugins/build/plugins)을 그대로 사용합니다. 패키지 루트의 `plugin.json`에 앱 정보를 적습니다. MCP 서버 설정은 `mcp.json`에, Agent가 따를 작업 지침은 `skills/`에 넣을 수 있습니다. 위젯은 MCP Apps나 [`window.openai.callTool`](apps/web/src/features/plugins/openai-compat.js)을 통해 스레드 안에서 도구를 호출하고 결과를 표시합니다.

[CRM 예제](apps/local/skills/work-system-plugin/examples/crm) 하나로 고객 목록을 사이드바에서 열고, 스레드에서 고객을 검색해 카드로 보여 주고, `.company` 파일을 열어 고객 정보를 편집할 수 있습니다. [프로젝트 폴더나 ZIP으로 팀에 배포](https://work-system.dalpha.so/ko/docs/plugins/manage/)하면 이전 버전으로 되돌릴 수도 있습니다.

### 팀이 정의하는 파일 확장자

팀이 [커스텀 확장자](https://work-system.dalpha.so/ko/docs/plugins/custom-files/)를 정의하면 Git의 폴더 하나가 앱에서 파일 하나로 열립니다. 광고팀은 `campaign.json`과 `brief.md`가 든 `spring-sale.campaign`을 열어 예산을 조정합니다. Agent는 같은 폴더의 파일을 직접 수정하고, 팀은 Git에서 변경 이력을 확인합니다.

[![광고팀이 만든 Campaigns 플러그인 예시. 채널별 예산과 집행액을 비교하고 변경한 금액을 확인합니다.](docs/assets/campaign-ko.png)](https://work-system.dalpha.so/ko/docs/plugins/build/)

위 화면은 [Agent와 함께 만들 수 있는 플러그인 예시](https://work-system.dalpha.so/ko/docs/plugins/build/)입니다. 저장소에는 [고객 프로필을 담은 `.company`](apps/local/skills/work-system-plugin/examples/crm/plugin.json)와 [SQLite로 카드를 관리하는 `.board`](apps/local/skills/work-system-plugin/examples/board) 예제도 있습니다.

## 파일 옆에서 이어가는 대화

- 채널과 DM에서 답글에 다시 답글을 달아 주제를 나눕니다. [비공개로 검토한 대화](https://work-system.dalpha.so/ko/docs/threads/private/)는 공개 범위를 직접 정하고, 공개한 스레드에서는 팀의 [클라우드 Agent](https://work-system.dalpha.so/ko/docs/agents/cloud/)를 멘션해 부를 수 있습니다.
- [GitHub 저장소를 Mac 폴더에 연결](https://work-system.dalpha.so/ko/docs/projects/setup/)하면 [기본 제공 앱](plugins)으로 Markdown, PDF, 이미지, 오디오와 영상을 열 수 있습니다. Markdown에서 `[[`를 입력해 [프로젝트 안의 다른 파일](https://work-system.dalpha.so/ko/docs/files/markdown/)을 찾아 연결하세요.
- 문서나 코드에서 한 문장을 선택하고 `⌘⇧M`을 누르면 [인용한 구절에 댓글](https://work-system.dalpha.so/ko/docs/files/comments/)을 달 수 있습니다. 댓글에서 인용문을 누르면 해당 문장으로 돌아갑니다. [분할 화면이나 플로팅 탭](https://work-system.dalpha.so/ko/docs/navigation/tabs/)에 논의를 열어 둔 채 여러 파일을 오가며 작업할 수 있습니다.

## 개발과 기여

[아키텍처](docs/architecture.md)에서 [데스크톱 앱](apps/desktop), [웹 클라이언트](apps/web), [로컬 런타임](apps/local), [서버](apps/server)가 어떻게 연결되는지 확인하세요.

[기여 방법](CONTRIBUTING.md) · [이슈](https://github.com/dalphakr/work-system/issues) · [보안 문제 비공개 신고](SECURITY.md) · [macOS 빌드와 배포](ops/release-mac.md) · [릴리스](https://github.com/dalphakr/work-system/releases)
