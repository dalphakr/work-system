---
name: work-system-plugin
description: Work System 프로젝트 저장소에서 MCP 기반 플러그인과 커스텀 파일 유형을 만들거나 수정한다. 기존 Markdown 문서나 일반 웹 화면만 고칠 때는 이 스킬을 적용하지 않는다.
---

# Work System 플러그인 만들기

요청받은 프로젝트의 플러그인 경로(예: `plugins/crm`)에서 작업한다. 폴더 파일 유형, 상세, 문서 안 미리보기, 목록이 필요하면 [CRM 예제](examples/crm/plugin.json)와 [호스트 연동 계약](references/host-contract.md)을 읽고 맞는 부분을 가져온다. 번들 밖의 작업 공간 경로, 계정 자격 증명, 설치 설정을 예제에 넣지 않는다.

- 루트의 `plugin.json`과 `mcp.json`을 함께 유지한다. 파일 유형과 메뉴는 `extensions["work-system"]`, MCP 화면은 도구의 `_meta.ui.resourceUri`와 진입점 메타데이터로 등록한다. CRM을 만들 때 `company`를 `kind: folder`로 선언하고 `profile.json`과 `entity.json`을 필수 경로로 지정한다. 고객을 새로 만들면 템플릿의 두 JSON 파일과 `notes.md`가 함께 복사된다.
- 커스텀 확장자마다 해당 확장자를 처리하는 File 진입점을 하나 등록한다. Preview 진입점은 선택이다. Preview를 제공하지 않는 파일을 문서나 스레드에 넣으면 호스트가 아이콘과 이름을 담은 파일 칩으로 표시한다(P-060).
- File과 Preview에서 호스트가 전달한 `resourceUri`를 사용한다. 실제 파일 목록과 내용은 호스트가 권한과 출처를 판단해 반환한다. File 화면에서 쓰기 가능 표시와 읽은 `etag`를 확인한 뒤 브리지로 저장한다. 사용자 파일 저장에 플러그인 서버의 데이터 폴더를 쓰지 않는다.
- 화면은 `allow-forms` 없는 sandbox iframe에서 실행되어 `<form>`의 submit이 일어나지 않는다. 입력은 버튼의 click과 입력란의 Enter로 처리한다. Board 예시의 카드 추가가 예시다.
- Global의 파일 행을 누르면 호스트의 `work-system/open`으로 그 파일의 File 화면을 연다. 행 요소와 요청에 목록 항목의 `location`을 함께 쓰는 방법은 호스트 연동 계약에 있다. 목록에 있는 파일을 읽지 못해도 행을 지우지 않고 목록 항목의 이름으로 남겨 같은 방법으로 열게 한다. 로컬 폴더가 없는 기기에서는 호스트가 File 화면에 폴더 연결 안내를 보인다.
- 화면에서 만든 댓글은 연결된 파일의 댓글 브리지로 보낸다. 모델에 보여 줄 읽기 도구에는 `readOnlyHint: true`를 붙이며, 쓰기 도구에는 호스트의 호출자 메타데이터와 승인 흐름을 적용한다.
- 기기에서 실행하는 도구(`runOn: "device"`)는 격리된 프로세스에서 돌아 프로젝트 파일에 직접 접근할 수 없다. 프로젝트 파일에 기록해야 하면 모델 인자로 경로를 받지 않고, `resourceUri`에서 프로젝트 기준 경로를 만들어 호출 처리 중에 호스트에 `work-system/files/append({callId, path, text})`를 요청한다. `callId`는 호스트가 호출마다 넣는 `_meta["work-system/run"]`(`projectId`, 작업 폴더 `cwd`, `callId`)에서 읽는다. 호스트가 그 실행의 작업 폴더 안인지 확인하고 쓴다. `ref`가 붙은 URI는 쓰지 않는다. 화면은 같은 파일을 호스트의 `resources/read`로 읽는다. CRM의 `log_activity`가 고객 폴더의 `activity.jsonl`에 기록하는 방식이 예시다.
- 예제를 복사해 만들 때 아이콘, 파일 유형, 템플릿, 상태, 화면 리소스, 도구 설명을 함께 바꾼다. 서버 기동과 진입점 리소스를 먼저 검사한다. 구성원은 데스크톱의 `Load from folder…`에서 개발 모드로 확인하고, PR 병합 후 저장소 폴더에서 설치하거나 갱신한다.

[시연 파일](fixtures/crm-project/)은 고객 파일을 만든 뒤의 상태를 재현할 때 사용한다. 새 고객 만들기부터 확인할 때는 템플릿을 쓰고, 이미 있는 시연 파일을 복사하지 않는다.
