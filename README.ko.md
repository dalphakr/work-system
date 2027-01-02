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
  <img width="100%" src="docs/assets/workspace-ko.png" alt="왼쪽 프로젝트 채널에는 광고 예산 차트가 보입니다. 오른쪽에서는 동료의 제안을 바탕으로 Agent가 예산 조정 전후를 비교합니다.">
</picture>

## Work System을 만든 이유

팀에서 AI와 일하다 보면 같은 일을 두 번 설명하게 됩니다. 먼저 팀이 논의한 내용을 정리해 AI에게 건넵니다. 작업이 끝나면 AI와 어떤 대안을 검토했고 왜 이 방법을 골랐는지 다시 동료에게 설명합니다.

Work System에서는 **팀의 스레드가 곧 AI Agent의 작업 세션입니다.** 동료가 남긴 제안에 답하듯 Agent에게 일을 맡기면 앞선 논의가 함께 전달됩니다. Agent와 여러 안을 비공개로 검토한 뒤에는 필요한 답변을 원래 스레드에 공개해 팀과 논의를 이어갈 수 있습니다.

팀이 합의한 대로 문서와 코드, 데이터가 바뀌었는지 확인할 때도 이 대화가 필요합니다. 그래서 결정이 담긴 답글을 이슈로 만들고 그 아래에서 파일과 데이터베이스의 변경 내역을 함께 검토할 수 있게 했습니다. 나중에 문서 한 줄이나 표의 값 하나가 왜 바뀌었는지 궁금하면 그때의 논의까지 거슬러 올라갈 수 있습니다.

[스레드 예시 둘러보기 →](https://work-system.dalpha.so/ko/#/t/one-thread) · [시작하기 →](#시작하기)

## 주요 기능

[스레드](#스레드와-채널) · [프로젝트](#프로젝트와-git) · [AI](#ai-모델과-agent) · [회의 전사](#회의-전사) · [파일](#프로젝트-파일) · [플러그인](#custom-apps와-플러그인) · [데이터](#structured-data) · [검색과 탭](#검색과-탭)

### 스레드와 채널

**채널에 올린 글, 파일에 남긴 댓글, 이슈, 풀 리퀘스트(PR)가 모두 [스레드](https://work-system.dalpha.so/ko/docs/concepts/threads/)입니다.** 어디서 시작한 논의든 그 자리에서 팀원과 의견을 나누고, 앞선 대화를 바탕으로 Agent에게 일을 맡길 수 있습니다.

#### 깊이 제한 없는 답글

**답글도 하나의 스레드입니다.** 한 질문에 여러 제안이 올라오면 각 제안을 따로 열어 논의할 수 있습니다. 한 제안에서 다시 여러 쟁점이 생겨도 각 의견이 어느 쟁점에 대한 답인지 분명합니다.

어느 답글을 열어도 처음 질문부터 그 답글까지 이어진 대화가 함께 보입니다. 뒤늦게 합류한 팀원도 다른 제안에 달린 답글을 일일이 읽지 않고 결정의 근거를 확인할 수 있습니다.

![한 질문에 두 제안이 달렸습니다. 실내로 옮기자는 제안을 오른쪽에 열자 실습실과 인쇄실의 정원을 비교한 답글이 보입니다.](docs/assets/readme/file-threads-ko.png)

#### 비공개 스레드

공개 글 바로 아래에 나만 볼 수 있는 [비공개 스레드](https://work-system.dalpha.so/ko/docs/threads/private/)를 열 수 있습니다. 여기에 메모를 남기거나 로컬 Agent와 함께 제안을 검토하세요. 나중에 그 글로 돌아오면 팀이 나눈 대화와 내가 따로 검토한 내용을 나란히 볼 수 있습니다.

직접 공개하기 전까지 비공개 답글은 다른 팀원의 답글 목록과 검색 결과에 나타나지 않습니다. 다른 팀원에게 보이는 답글 수도 그대로입니다.

![왼쪽의 공개 질문 아래에서 작성자가 비공개 스레드를 열었습니다. 오른쪽의 체크리스트와 메모는 작성자에게만 보입니다.](docs/assets/readme/personal-replies-ko.png)

#### 채널 글을 DM으로 공유하기

채널에서 본 글을 동료와 따로 의논하려면 [DM으로 공유](https://work-system.dalpha.so/ko/docs/threads/messages/)하세요. 이후 대화는 DM에만 남습니다. 상대방이 원문을 열려면 해당 채널을 볼 권한이 있어야 합니다. 원문의 **Shares** 탭에는 내가 볼 수 있는 후속 대화가 모입니다.

![왼쪽 DM에 공유된 글에서 오른쪽의 원래 논의와 이슈를 연 화면](docs/assets/readme/shared-thread-ko.png)

#### 파일과 데이터의 댓글 채널

**프로젝트 파일마다 [댓글 채널](https://work-system.dalpha.so/ko/docs/files/comments/)이 있습니다.** 문서 곳곳에 달린 댓글이 이 채널에 모입니다. 댓글 속 인용문을 누르면 문서의 해당 위치로 이동합니다. 반대로 문서에서 강조된 부분을 누르면 그 문장을 두고 나눈 대화가 열립니다. 댓글은 파일과 별도로 저장되므로 원문은 그대로입니다.

![왼쪽 문서에서 강조된 세 구절과 각 구절을 인용한 오른쪽 댓글 채널](docs/assets/readme/document-comments-ko.png)

데이터베이스와 스키마, 테이블에도 각각 댓글 채널이 있습니다. 표에서는 [특정 행에 달린 댓글](https://work-system.dalpha.so/ko/docs/data/tables/)만 모아 볼 수도 있습니다. 수정이 필요하면 공개된 논의를 프로젝트 채널로 가져와 이슈로 만들 수 있습니다.

#### 팀과 Agent가 함께 보는 채널 요약

워크스페이스에 연결한 AI 모델이 채널에서 오간 대화를 요약합니다. 채널 참여자는 [요약을 직접 수정](https://work-system.dalpha.so/ko/docs/agents/context/)해 팀에서 합의한 내용과 아직 논의 중인 내용을 구분해 둘 수 있습니다.

채널에서 Agent에게 일을 맡기면 현재 스레드뿐 아니라 채널 요약과 그 이후에 달라진 내용도 함께 전달됩니다. 덕분에 다른 스레드에서 내린 결정도 일일이 설명할 필요 없이 다음 작업에 반영할 수 있습니다.

### 프로젝트와 Git

**프로젝트 하나에 GitHub 저장소 하나를 연결해 팀원들과 공유합니다.** 프로젝트 채널에서 무엇을 바꿀지 함께 논의하고, 파일은 각자의 Mac에서 수정합니다. 이미 쓰던 [작업 폴더를 연결](https://work-system.dalpha.so/ko/docs/projects/setup/)하거나 Work System에서 저장소를 새로 내려받을 수 있습니다.

프로젝트 채널에서 [글이나 답글을 이슈로 바꾸면](https://work-system.dalpha.so/ko/docs/projects/issues/) 그 글에 이슈 번호가 붙습니다. 담당자와 기한을 정하고 진행 상황을 확인할 수 있습니다. 여러 사람이 일을 나눠 맡을 때는 답글로 하위 이슈를 만들 수 있습니다.

작업할 이슈를 선택하면 Work System이 해당 이슈의 Git 브랜치로 전환합니다. 같은 이슈를 맡은 팀원들은 이 브랜치에 각자 수정한 내용을 올립니다. 이슈를 바꿀 때는 아직 커밋하지 않은 변경을 가져갈지, 기존 브랜치에 남겨 둘지 선택할 수 있습니다.

#### 이슈에 답글로 올리는 PR

이슈의 답글 입력창에서 [수정한 파일을 골라 PR을 보내면](https://work-system.dalpha.so/ko/docs/projects/changes/) Work System이 변경 사항을 커밋하고 GitHub에 푸시한 뒤 PR을 엽니다. **이 PR은 원래 이슈에 답글로 달립니다.**

같은 이슈에서 수정한 데이터베이스 행도 PR에 함께 담을 수 있습니다. 팀원들은 처음 논의한 내용과 실제 변경 내역을 나란히 보면서 파일의 특정 줄이나 표의 셀에 댓글을 달 수 있습니다.

![왼쪽의 예산 조정 이슈와 PR 답글을 오른쪽의 문서 두 줄, 데이터 세 행의 변경 내역과 대조합니다.](docs/assets/readme/issue-and-diff-ko.png)

#### PR Summary

[워크스페이스 모델](https://work-system.dalpha.so/ko/docs/agents/models/)이 수정한 파일을 목적별로 묶고, 열람 권한이 있는 데이터베이스의 변경 내용도 요약합니다. [요약에서 파일을 펼치면](https://work-system.dalpha.so/ko/docs/projects/reviews/) 설명에 해당하는 줄이 바로 보입니다.

![문서에서 옮긴 1,000달러와 광고 세트에서 하루 200달러씩 재배분한 내역이 같은 요약에 표시됩니다.](docs/assets/readme/pr-summary-lines-ko.png)

### AI 모델과 Agent

#### 로컬 Agent

내 Mac에 설치한 [Codex나 Claude Code](https://work-system.dalpha.so/ko/docs/agents/local/)를 Work System에 연결할 수 있습니다. **Agent는 내가 쓰는 작업 폴더와 현재 이슈의 Git 브랜치를 그대로 사용합니다.** Agent가 수정한 파일을 평소 쓰던 편집기에서 바로 열어 작업을 이어갈 수 있습니다.

프로젝트 채널의 글이나 답글에서 **Write with AI**를 선택하면 비공개 AI 스레드가 열립니다. Work System이 앞선 논의를 Agent에게 전달하므로 팀과 합의한 내용을 다시 설명할 필요가 없습니다.

Agent의 답변에서 [작업 기록](https://work-system.dalpha.so/ko/docs/agents/context/)을 펼치면 Agent가 어떤 대화를 전달받았고 어떤 파일을 읽거나 수정했는지 알 수 있습니다. 명령어나 도구 이름을 누르면 실행 결과도 볼 수 있습니다.

![왼쪽의 예산 조정 제안을 바탕으로 오른쪽 비공개 스레드에서 Agent가 기획서를 읽고 변경 전후를 비교합니다.](docs/assets/readme/private-agent-ko.png)

#### 사이드 채팅

[사이드 채팅](https://work-system.dalpha.so/ko/docs/agents/run/)을 열면 **진행 중인 작업을 멈추지 않고도 Agent에게 다른 일을 맡길 수 있습니다.** 새 비공개 스레드는 그때까지 나눈 대화를 이어받습니다. 이전 질문을 고쳐 다시 보낼 때는 그 질문 직전까지의 대화만 전달됩니다.

두 작업은 따로 진행되지만 같은 프로젝트 폴더를 사용합니다. 한쪽에서 수정한 파일은 다른 쪽에서도 볼 수 있습니다.

![왼쪽에서 대기 신청 기능을 확인한 뒤 자동 배정 구현을 요청했습니다. 테스트가 진행되는 동안 오른쪽 사이드 채팅에서는 같은 운영 규칙에 맞춰 참가자 안내 메일을 작성했습니다.](docs/assets/readme/agent-alternatives-ko.png)

#### AI 스레드 공유

**Agent와 나눈 대화는 비공개로 두고 수정한 파일만 PR로 올릴 수 있습니다.** 대화도 팀과 공유하려면 [**Make public**](https://work-system.dalpha.so/ko/docs/threads/private/)을 눌러 원래 채널에 공개할 내용을 선택하세요.

- **내 질문만 공개하면** Agent의 답변은 나만 볼 수 있습니다. 필요한 답글은 나중에 따로 공개할 수 있습니다.
- **대화 전체를 공개하면** 팀원들도 Agent의 답변과 사이드 채팅을 모두 볼 수 있습니다.

대화 전체를 공유하더라도 작업 기록은 비공개로 둘 수 있습니다. **Include work logs**를 끄면 Agent가 실행한 명령어와 그 결과, 파일 이름은 나만 볼 수 있습니다.

<p align="center">
  <img src="docs/assets/readme/agent-sharing-ko.png" width="556" alt="답글 네 개를 모두 공개하되 작업 기록은 제외하도록 설정한 화면">
</p>

#### 클라우드 Agent

팀이 연결한 [@Dot](https://work-system.dalpha.so/ko/docs/agents/cloud/)을 공개 스레드에서 멘션하면 Dot이 앞선 대화를 읽고 답합니다. 팀원 누구나 별도 설정 없이 같은 스레드에서 후속 질문을 할 수 있습니다.

![왼쪽에서 두 팀원이 수업별 예약 현황을 알립니다. 오른쪽에서 Dot이 여덟 명을 받을 수 있는 수업을 계산하고 동료가 시간을 정합니다.](docs/assets/readme/team-agent-ko.png)

### 회의 전사

**회의가 끝난 뒤에도 특정 발언에 바로 답글을 달 수 있습니다.** 채널 입력창에서 **Transcribe**로 녹음을 시작하면 발언이 실시간 자막으로 나타납니다. 대면 회의와 Mac에서 진행하는 온라인 회의를 녹음할 수 있고, 기존 녹음 파일도 불러올 수 있습니다.

![워크숍 안건을 논의한 채널에서 Transcribe를 선택하고 회의 녹음을 준비하는 모습](docs/assets/readme/meeting-input-ko.png)

녹음을 멈추면 채널에 스레드가 생깁니다. **Private**을 선택했다면 나만 볼 수 있습니다. 원할 때 이 스레드에서 모델을 골라 **Organize**를 누르면 주제마다 답글이 하나씩 달립니다. 회의 중에 같은 주제가 여러 번 나와도 해당 답글을 열면 관련 발언을 모아 볼 수 있습니다.

![왼쪽에서 토요일 수업 여덟 자리를 잡아 두자는 발언을 열었습니다. 오른쪽에는 인솔 교사까지 아홉 자리를 예약해 달라는 답글이 보입니다.](docs/assets/readme/meeting-thread-ko.png)

회의 원글이나 주제, 개별 발언에서 작성 시각 또는 **Private** 표시 옆의 파형 아이콘을 누르세요. **Original transcript**에서 회의 중에 오간 말을 시간순으로 읽을 수 있습니다.

기억나는 표현을 검색한 뒤 **Go to post**를 누르면 해당 발언으로 이동합니다. 그 발언을 열면 회의가 끝난 뒤에 달린 답글도 볼 수 있습니다.

<p align="center">
  <img src="docs/assets/readme/transcript-search-ko.png" width="734" alt="전사 원문에서 ‘12시 반’을 검색해 발언 시간과 화자, 해당 글로 이동하는 버튼을 확인하는 화면">
</p>

음성은 녹음한 기기에서 텍스트로 변환됩니다. **Organize**를 누를 때만 선택한 모델에 텍스트를 보냅니다. 녹음 원본은 기본적으로 그 기기에만 보관합니다. 설정에서 녹음을 지워도 전사 원문과 스레드는 남습니다. [전사 방법과 데이터 처리](docs/transcription-engine.md)

### 프로젝트 파일

**GitHub에서 내 Mac에 내려받은 파일을 Work System에서 바로 열고 수정할 수 있습니다.** [프로젝트 파일](https://work-system.dalpha.so/ko/docs/files/browse/)에는 연결한 작업 폴더의 내용이 그대로 보입니다. 저장하면 그 폴더의 파일이 바뀌므로 평소 쓰던 편집기로도 작업을 이어갈 수 있습니다.

스레드에서 파일 링크를 공유해도 아직 GitHub에 올리지 않은 수정 사항은 내 Mac에 남습니다. 내가 직접 고친 부분과 Agent가 수정한 부분을 마지막 커밋과 비교한 뒤, 팀과 함께 검토할 파일을 골라 PR을 올릴 수 있습니다.

![사이드바에 현재 이슈와 수정한 파일이 보입니다. 같은 Markdown 문서를 왼쪽에서는 블록으로 편집하고 오른쪽에서는 마지막 커밋과 비교합니다.](docs/assets/readme/working-copy-ko.png)

### Custom Apps와 플러그인

**프로젝트 파일에서 열리는 편집기와 뷰어는 플러그인입니다.** 위 화면에서 쓰는 기본 [Markdown 편집기](https://work-system.dalpha.so/ko/docs/files/markdown/)로 문서를 Notion처럼 블록 단위로 편집할 수 있습니다. 저장하면 같은 `.md` 파일에 변경 사항이 반영됩니다.

코드와 텍스트를 편집하는 [Text Editor](plugins/text-editor), [PDF 뷰어](https://work-system.dalpha.so/ko/docs/files/media/), 이미지와 오디오, 동영상을 여는 [Media](https://work-system.dalpha.so/ko/docs/files/media/)도 기본으로 제공합니다.

<details>
<summary>기본 편집기와 뷰어 화면 보기</summary>

**Markdown** · 블록 메뉴와 체크리스트, 표

![워크숍 계획서에서 체크리스트와 시간표를 편집하다가 블록 손잡이 옆에서 슬래시 메뉴를 연 모습](docs/assets/readme/markdown-blocks-ko.png)

**Text Editor** · 코드 한 줄과 그 줄에 달린 댓글

![왼쪽에는 잔여 좌석에 따라 버튼 문구를 정하는 TypeScript 코드가, 오른쪽에는 마감 시 표시할 문구를 논의한 답글이 보입니다.](docs/assets/readme/code-review-ko.png)

**PDF와 Media** · 문서와 이미지를 나란히 연 화면

![같은 프로젝트에서 행사 안내 PDF와 입장권 이미지를 나란히 연 모습](docs/assets/readme/studio-viewing.png)

</details>

#### 워크스페이스에 편집기 추가

[파일 확장자로 플러그인을 찾아](https://work-system.dalpha.so/ko/docs/plugins/manage/) 워크스페이스에 한 번 설치하면 팀원 모두가 **Custom Apps**에서 사용할 수 있습니다. Word 문서, Excel 통합 문서, PowerPoint 슬라이드, 벡터 그래픽도 같은 프로젝트 탭에서 편집할 수 있습니다.

| [Docs](https://github.com/dalphakr/work-system-plugin/tree/main/plugins/wordcraft) · Word 문서 | [Sheet](https://github.com/dalphakr/work-system-plugin/tree/main/plugins/gridcraft) · Excel 통합 문서 |
| --- | --- |
| [![Docs에서 Word 안내서의 한 구절을 선택해 글꼴과 서식을 편집하는 화면](https://raw.githubusercontent.com/dalphakr/work-system-plugin/main/plugins/wordcraft/docs/editor.png)](https://github.com/dalphakr/work-system-plugin/blob/main/plugins/wordcraft/docs/editor.png) | [![Sheet에서 예산에서 지출을 뺀 수식과 남은 금액을 함께 확인하는 화면](https://raw.githubusercontent.com/dalphakr/work-system-plugin/main/plugins/gridcraft/docs/editor.png)](https://github.com/dalphakr/work-system-plugin/blob/main/plugins/gridcraft/docs/editor.png) |
| **[Slides](https://github.com/dalphakr/work-system-plugin/tree/main/plugins/deckcraft) · PowerPoint 프레젠테이션** | **[Vector](https://github.com/dalphakr/work-system-plugin/tree/main/plugins/vectorcraft) · 벡터 그래픽** |
| [![Slides에서 표지의 도형을 선택해 크기와 위치, 색상을 조정하는 화면](https://raw.githubusercontent.com/dalphakr/work-system-plugin/main/plugins/deckcraft/docs/editor.png)](https://github.com/dalphakr/work-system-plugin/blob/main/plugins/deckcraft/docs/editor.png) | [![Vector에서 Illustrator 파일의 배지 번호를 선택해 글자를 편집하는 화면](https://raw.githubusercontent.com/dalphakr/work-system-plugin/main/plugins/vectorcraft/docs/editor.png)](https://github.com/dalphakr/work-system-plugin/blob/main/plugins/vectorcraft/docs/editor.png) |

[전체 플러그인 보기 →](https://github.com/dalphakr/work-system-plugin) · [플러그인 설치와 업데이트 →](https://work-system.dalpha.so/ko/docs/plugins/manage/)

#### 커스텀 파일과 전용 편집기

팀에서 쓰는 파일 형식에 맞춰 [Agent와 함께 전용 편집기를 만들 수 있습니다](https://work-system.dalpha.so/ko/docs/plugins/build/). [폴더를 파일 하나처럼 여는 플러그인](https://work-system.dalpha.so/ko/docs/plugins/custom-files/)을 쓰면 팀원은 여러 파일을 한 화면에서 편집하고 Agent는 폴더 안의 파일을 직접 수정합니다. Git에는 각 파일의 변경 이력이 따로 남습니다.

![캠페인 폴더 하나를 예산 편집기로 열어 채널별 지출과 광고비 대비 매출을 확인합니다.](docs/assets/readme/spring-sale-campaign-ko.webp)

[Campaigns 예시 열기](https://work-system.dalpha.so/ko/#/s/campaign) · [플러그인 기여하기](https://github.com/dalphakr/work-system-plugin/blob/main/CONTRIBUTING.md)

### Structured Data

내장 PostgreSQL을 쓰거나 [팀이 운영하는 데이터베이스를 연결](https://work-system.dalpha.so/ko/docs/data/databases/)하세요. 테이블의 한 행에서 대화를 시작할 수 있습니다. [Entity](https://work-system.dalpha.so/ko/docs/data/entities/)로 여러 테이블을 연결하면 같은 대상을 가리키는 행과 관련 대화를 한곳에서 볼 수 있습니다.

#### 데이터베이스 변경 PR

**데이터도 이슈별로 나눠 작업합니다.** 이슈 브랜치에서 [셀을 고치거나 SQL을 실행](https://work-system.dalpha.so/ko/docs/data/tables/)하면 원본을 그대로 두고 수정한 결과를 조회할 수 있습니다.

![광고 테이블에서 추가한 두 행은 초록색, 상태를 바꾼 셀은 주황색으로 표시됩니다.](docs/assets/readme/branch-table-ko.png)

GitHub 저장소 없이 [데이터만 PR로 올릴 수도 있습니다](https://work-system.dalpha.so/ko/docs/data/changes/). 검토자는 행과 셀의 변경 전후를 비교하고 특정 셀에 댓글을 달 수 있습니다. 승인하기 전에 테이블 구조가 어떻게 달라지는지도 확인할 수 있습니다.

**Comments & Activities**에서는 검토자가 남긴 의견과 해당 행의 변경 전후 값을 함께 볼 수 있습니다. 테이블 이름을 누르면 **Diff**에서 그 행이 보이고, **Open thread**를 누르면 해당 댓글에 이어진 논의가 열립니다.

![왼쪽에는 검토자의 의견과 광고 상태가 active에서 paused로 바뀐 내역이, 오른쪽에는 같은 댓글이 달린 행과 새 광고 두 건이 보입니다.](docs/assets/readme/row-comments-ko.png)

#### 문서와 스레드의 SQL 차트

[문서, 스레드, PR에 SQL 쿼리](https://work-system.dalpha.so/ko/docs/data/queries/)를 넣으면 결과를 표나 차트로 볼 수 있습니다. **일반 스레드에서 쿼리를 실행하면 원본 데이터를 조회합니다. PR 설명에서 같은 쿼리를 실행하면 제안한 변경 사항까지 반영한 결과가 나옵니다.** 승인 전에 실제 수치가 어떻게 달라질지 비교해 보세요.

![왼쪽은 원본으로 계산한 하루 예산, 오른쪽은 PR의 데이터 변경을 반영한 하루 예산입니다.](docs/assets/readme/compare-budgets-ko.png)

*왼쪽은 원본을 기준으로 계산한 값이고, 오른쪽은 PR을 반영했을 때의 값입니다.*

자주 쓰는 계산식은 [Metric](https://work-system.dalpha.so/ko/docs/data/metrics/)으로 정의해 여러 보고서에서 같은 기준으로 쓸 수 있습니다. 쿼리 결과는 각자의 데이터베이스 권한에 따라 달라집니다.

### 검색과 탭

채널과 DM에서 나눈 대화부터 파일 댓글, 이슈, PR까지 [한 번에 검색](https://work-system.dalpha.so/ko/docs/navigation/search/)할 수 있습니다. **답글에만 검색어가 있어도 그 답글이 결과에 나옵니다.** 검색 결과 옆에 답글을 열면 어떤 질문에서 시작된 논의인지 바로 확인할 수 있습니다.

#### 메인 탭과 분할 탭

채널, 문서, 이슈를 각각 **메인 탭**에 열어 두고 오갈 수 있습니다. 두 화면을 함께 보려면 메인 탭 하나를 둘로 나눠 **분할 탭**으로 쓰세요. 각 화면에 방문 기록이 따로 남습니다. 한쪽에서 링크를 따라가거나 뒤로 가도 반대쪽은 그대로입니다. 다른 탭으로 옮겼다가 돌아오면 두 화면이 다시 나란히 보입니다.

![상단의 가로 탭 목록에서 검색과 스레드가 한 쌍으로 묶여 있습니다. 왼쪽에는 ‘리타기팅’ 검색 결과가, 오른쪽에는 예산을 조정하기로 한 논의가 열려 있습니다.](docs/assets/readme/search-and-tabs-ko.png)

**Settings → Appearance → Tab list**에서 메인 탭 목록의 위치를 정할 수 있습니다. **Horizontal**은 창 위쪽에 탭을 가로로 나열합니다. **Vertical**은 왼쪽 사이드바에 세로로 표시해 탭이 많아도 제목을 훑어보기 좋습니다.

#### Drawer 탭

기본 설정에서는 스레드나 링크를 길게 누르면 현재 화면 오른쪽에 **Drawer 탭**이 열립니다. 원래 글을 읽던 위치를 그대로 두고 답글이나 연결된 문서를 잠깐 확인할 수 있습니다. 두 내용을 계속 비교하려면 Drawer에서 **Open in split view**를 선택해 분할 탭으로 전환하세요.

![왼쪽에는 세로 탭 목록이, 가운데에는 채널에 올린 예산 차트가 보입니다. 오른쪽 Drawer에는 예산 조정에 관한 답글과 이슈가 열려 있습니다.](docs/assets/readme/drawer-tab-ko.png)

#### 플로팅 탭

**플로팅 탭은 어느 메인 탭에서든 열 수 있습니다.** 자주 참고하는 이슈의 탭 메뉴에서 **Move to floating tab**을 선택하면 이슈가 창 아래쪽의 별도 탭 목록으로 옮겨집니다. 문서 위에 이슈를 띄워 내용을 확인하고, 잠시 접어 뒀다가 다른 파일 위에서 다시 펼칠 수 있습니다.

![상단에서 집행 계획 문서를 열고 아래쪽 목록에서 예산 조정 이슈를 다시 펼쳤습니다. 문서의 예산표와 이슈의 요청 내용을 함께 볼 수 있습니다.](docs/assets/readme/floating-tab-ko.png)

### 예시 프로젝트로 직접 해 보기

[팀의 예산 논의가 하나의 PR이 되기까지 →](docs/spring-sale.ko.md)

가이드에 있는 기획서와 PostgreSQL 데이터로 예산 조정안을 직접 만들어 보세요. Agent와 예산을 비교하고, 변경한 문서와 데이터를 한 PR에 담은 뒤 SQL로 총액을 검산합니다.

## 데이터 저장 및 관리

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
