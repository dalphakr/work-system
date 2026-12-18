<h1 align="center">
  <img src="docs/assets/work-system.png" width="40" height="40" align="center" alt="">
  Work System
</h1>

<p align="center">
  <strong>Codex나 Claude Code로 혼자 시작한 대화가 팀의 스레드가 됩니다.</strong><br>
  Work System은 내 Mac이나 팀 서버에서 직접 운영하는 협업 도구입니다.<br>
  사람과 AI가 한 스레드에서 논의하고, 그 결정으로 달라진 파일과 데이터를 함께 검토합니다.
</p>

<p align="center">
  <a href="https://work-system.dalpha.so/ko/">제품 데모</a> ·
  <a href="#시작하기">다운로드 및 설치</a> ·
  <a href="https://work-system.dalpha.so/ko/docs/">사용 가이드</a> ·
  <a href="README.en.md">English</a>
</p>

[![봄 세일 예산을 두고 Codex와 나눈 대화가 팀의 결정, Issue, PR과 병합으로 이어지는 과정. 클릭하면 홈페이지에서 데모를 볼 수 있습니다.](docs/assets/thread-ko.png)](https://work-system.dalpha.so/ko/)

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

## 팀이 직접 운영하는 작업 공간

- **대화와 Agent**<br>
  채널, DM, 파일 댓글 어디에서든 답글에 다시 답글을 달아 주제별로 논의를 이어갑니다. [로컬 Agent와 나눈 대화](https://work-system.dalpha.so/ko/docs/threads/private/)는 공개할 범위를 직접 정하고, 공개 스레드에서는 [팀의 클라우드 Agent](https://work-system.dalpha.so/ko/docs/agents/cloud/)를 멘션해 부를 수 있습니다.
- **프로젝트 파일**<br>
  [GitHub 저장소를 Mac의 작업 폴더와 연결](https://work-system.dalpha.so/ko/docs/projects/setup/)합니다. Markdown 문서를 편집하고 PDF, 이미지, 오디오와 영상을 열어 [파일에 댓글](https://work-system.dalpha.so/ko/docs/files/comments/)을 남길 수 있습니다.
- **데이터와 SQL**<br>
  내장 PostgreSQL이나 [팀이 연결한 데이터베이스](https://work-system.dalpha.so/ko/docs/data/databases/)의 특정 행에 스레드를 열 수 있습니다. [SQL 쿼리](https://work-system.dalpha.so/ko/docs/data/queries/)를 문서와 스레드에 넣어 결과를 표나 차트로 공유할 수 있습니다.

### 팀 전용 플러그인

광고팀이라면 Git에 있는 `campaign.json`과 `brief.md`를 묶어 `spring-sale.campaign`이라는 파일 하나로 열 수 있습니다. 마케터는 화면에서 예산을 조정하고, Agent는 같은 폴더의 파일을 읽고 수정합니다.

[![팀이 직접 만든 Campaigns 플러그인 예시. 채널별 예산과 집행액을 비교하고 변경한 금액을 확인합니다.](docs/assets/campaign-ko.png)](https://work-system.dalpha.so/ko/docs/plugins/custom-files/)

위 화면은 팀이 [Agent와 함께 만들 수 있는 플러그인 예시](https://work-system.dalpha.so/ko/docs/plugins/build/)입니다. [기본 제공 앱](plugins)은 Markdown, PDF, Media입니다.

## 개발과 기여

[아키텍처](docs/architecture.md)에서 [데스크톱 앱](apps/desktop), [웹 클라이언트](apps/web), [로컬 런타임](apps/local), [서버](apps/server)가 어떻게 연결되는지 확인하세요.

[기여 방법](CONTRIBUTING.md) · [이슈](https://github.com/dalphakr/work-system/issues) · [보안 문제 비공개 신고](SECURITY.md) · [macOS 빌드와 배포](ops/release-mac.md) · [릴리스](https://github.com/dalphakr/work-system/releases)
