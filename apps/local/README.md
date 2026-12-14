# 로컬 런타임 연결

데스크톱은 Node 22.18 이상으로 `apps/local/src/main.ts`를 직접 실행한다. 경로는 인자 하나로 넘기고 stdin과 stdout을 파이프로 유지한다. `WORK_SYSTEM_LOCAL_ORIGIN`은 접속을 허용할 웹뷰의 정확한 Origin 하나다. 예를 들어 `tauri://localhost` 또는 실제 웹 서버의 origin을 넣는다.

준비가 끝나면 stdout의 첫 JSON 줄은 `{"type":"ready","version":1,"baseUrl":"http://127.0.0.1:<port>","token":"<secret>"}`이다. 데스크톱은 이 값을 해당 로그인 세션의 신뢰된 웹뷰에만 IPC로 제공한다. 토큰은 실행마다 새로 만들어지므로 로그, URL, 디스크에 남기지 않는다. 계정이나 서버를 바꾸거나 로그아웃할 때는 프로세스를 종료하고 새 세션으로 실행한다. stdin EOF 또는 SIGTERM은 종료 신호다.

연결 확인은 `POST <baseUrl>/api/commands/local.ping`, JSON 본문 `{}`다. 모든 명령에 `Authorization: Bearer <token>`, `Content-Type: application/json`, 브라우저가 붙이는 Origin이 필요하다. 성공하면 결과 자체(연결 확인은 `{"version":1}`), 실패하면 `{"error":{"code":"…","message":"…"}}`가 온다. 로컬 주소는 운영체제가 할당한다.

## 계정과 폴더 연결

부모는 로그인한 구성원을 확인한 뒤 stdin에 JSON 한 줄을 쓴다. `{"type":"bind","requestId":"1","serverOrigin":"https://work.example","accountId":"member-id"}`. 응답은 stdout의 `{"type":"response","requestId":"1","result":{"bound":true}}`다. 한 프로세스는 한 번만 바인딩할 수 있다. 테스트·배포 시 네이티브 부모가 `WORK_SYSTEM_LOCAL_DATA_DIR`로 앱 데이터 위치를 지정할 수 있다.

등록별 부모 요청의 키는 `{origin,workspaceId,memberId}`다. 새 부모는 bind에 workspaceId를 포함한다. 같은 origin·member의 기존 등록이 정확히 하나이고 그 workspaceId와 일치한다고 Keychain에서 확인한 경우에만 `legacyUnique:true`를 보낸다. 이전 저장소는 그 경로에서 귀속을 기록하므로 기존 하네스 연결 ID와 작업 폴더를 유지한다.

- `{type:"countLocalWork",key,legacyUnique,requestId}`는 원격 접속 없이 `{agentThreads,dataChanges}`를 반환한다. 공개 HTTP에는 제거 명령이 없다.
- `{type:"removeIfUnchanged",key,legacyUnique,expectedCounts,requestId}`는 재집계하여 달라졌으면 `{removed:false,counts}`, 제거됐으면 `{removed:true}`를 반환한다. 부모가 등록 단위로 재바인딩과 제거를 직렬화하고 대상 sidecar의 종료를 기다린 뒤 호출한다. 사용 중이거나 이전 저장소의 귀속을 확인할 수 없으면 실패 응답을 보낸다.
- `local.data.listBranches`와 등록 집계는 등록의 private.sqlite 내 working_data_changes 원본에서 RDB·브랜치별 행 수를 읽는다. 화면이 넘긴 `expectedMemberId` 또는 `expectedWorkspaceId`가 현재 등록과 다르면 브랜치 목록을 반환하지 않는다. 각 행은 변경 ID, branch, 프로토콜의 dataChange JSON을 담는다.
- `local.data.getChanges`는 현재 기기 등록의 RDB·브랜치 변경과 내용 해시를 돌려준다. `local.data.record`는 이 해시와 요청 ID로 `row.insert/update/delete`와 `dataHistory.revert`의 계산 결과를 같은 등록에 저장한다. 같은 요청을 재전송하면 처음 기록한 개수를 돌려주며, 오래된 해시로 새 요청을 보내면 충돌을 반환한다. 수정·삭제에는 편집을 시작할 때 받은 `originalRowId`, 선택한 키의 열 순서와 타입, 이전 값을 함께 저장한다.
- 08 DV-07·DV-13의 `local.data.discard`는 확인창을 연 시점의 등록·RDB·브랜치, 스냅숏 해시와 선택한 변경 ID·버전을 받는다. 행·구조는 한 항목, 표와 전체는 그때 표시한 항목 목록으로 보낸다. 기기는 같은 SQLite 트랜잭션에서 일치하는 항목만 지우고 요청 ID별 남은 개수를 기록한다. 다른 판이나 미확정 업로드·반영에 포함된 항목은 409로 돌려준다. Issue 지정 해제 뒤에도 작성자가 Diff에서 버리거나 옮길 수 있다.
- 08 DV-13·DV-14의 `local.data.move`는 같은 등록·RDB에서 출발지의 확인 해시와 ID·버전 목록, `destinationBranch`와 `destinationHash`를 받는다. 기기는 `dataBranch.checkMove`에서 목적지 접근과 DV-09 최종 행 수를 확인하고 두 판과 대기 중 전송을 다시 대조한다. 출발지 정리, 목적지 합치기, 요청 ID별 영수증은 한 SQLite 트랜잭션이다. 같은 요청을 재전송하면 출발지에 남은 개수 `{changeCount}`를 다시 받는다. 같은 RDB·Schema·이름·OID의 행은 기존 목적지 표 ID로 묶어 한 번에 선택한다. Agent 변경의 브랜치·순번·표 ID를 옮길 때는 회원 세션의 `data.attestMovedRecordings`로 원래 실행의 귀속과 양쪽 최종 순서를 결속한다. 표 ID를 바꿀 때에는 같은 물리 표의 기존 목적지 행이 근거다. 기기는 두 판과 근거 행·버전·서명을 커밋 직전에 다시 확인하고 변경·증명·이동 영수증을 함께 저장한다. 새 증명이 없는 Issue의 예전 서명은 해당 판과 함께 보존한다.
- `local.data.upload`의 `create_pull_request`는 선택한 대상의 행 변경, 변경 ID·버전과 요청 ID를 같은 등록에 먼저 보관하고 `pullRequest.createData`로 보낸다. 이 명령이 없는 서버에서는 기기 변경을 보존한다. 응답을 잃으면 원래 요청으로 재시도한다. 수락 응답에 일치한 버전만 지우고 보내는 도중 생긴 변경은 기기에 남긴다.
- 같은 Issue의 열린 데이터 PR에는 `destination: "add_to_pull_request"`, `pullRequestId`, 확인한 `expectedDataVersion`을 보낸다. 편집을 시작할 때 서버는 열람 가능한 PR의 변경부터 겹치고 그 위에 현재 기기의 변경을 적용한다. 키를 바꿔도 같은 원본 행의 변경은 하나로 합친다. 기기에서 추가한 행은 추가 변경 ID로 식별한다. 응답을 기다리는 동안 편집한 내용은 다음 업로드에 남는다.

데스크톱에서 실제 폴더 선택기를 열어 고른 경로를 `{"type":"folder","requestId":"2","path":"/절대/경로"}`로 보낸다. 응답의 `result.grantId`를 웹뷰에 돌려준다. HTTP의 `local.connectFolder`는 폴더 경로를 받지 않고 이 일회용 선택 결과와 `projectId, method, repository, defaultBranch`를 받는다. `repository`는 GitHub의 `owner/repo`다. 새 연결은 저장소 루트 전체를 사용한다. 기존 기기의 연결 정보는 계속 읽을 수 있다. Clone은 선택한 상위 폴더 아래에 저장소 이름으로 받는다. 기존 폴더는 Git 루트와 origin 주소를 대조한다. 바인딩과 선택기 응답을 웹 요청으로 대체하지 않는다.

08 DA-04·05의 MCP 도구 `data_list_local_changes`는 현재 등록의 SQLite에서 `changes`와 `hash`를 읽는다. 명시한 Issue 또는 Original을 사용하고, 브랜치를 생략하면 프로젝트 채널·파일 댓글의 실제 체크아웃에서 Issue를 찾는다. 현재 Issue가 없거나 다른 채널이면 Original을 읽는다. 기억한 Issue 지정이 해제된 경우에는 같은 원글이 여전히 열리고 Issue가 아님을 확인한 뒤 그 체크아웃을 Original로 기억한다.

04 9-7·9-15의 `data_discard_local_changes`는 같은 브랜치 판정과 기기의 `local.data.discard`를 쓴다. `scope`에 전체(`{kind:"all"}`), 표(`{kind:"table",targetId}`), 변경 ID 목록(`{kind:"changes",ids}`) 중 하나를 명시한다. 첫 호출이 돌려준 범위·건수를 확인한 뒤 같은 입력에 `confirm_token`과 요청 이유를 더한다. 실행·등록·RDB·브랜치·스냅숏·선택 버전에 결속된 단회 토큰이며 재편집 뒤에는 다시 확인한다. 반영 또는 업로드 영수증이 대기 중인 항목은 기기에 남는다. 오프라인에서는 같은 등록에서 열람권을 확인한 범위만 사용할 수 있다.

오프라인에서는 같은 등록·회원·RDB·브랜치에서 마지막으로 확인한 권한을 사용한다. 서버 증명을 받은 행은 조회 도구를 미리 호출하지 않아도 된다. 이전 등록의 서명된 행은 같은 버전의 증거가 있는 경우에만 복구한다. Issue UUID와 Git 브랜치의 연결이 확인되지 않았으면 오프라인에서 이름으로 추측하지 않는다. 기기가 단절 중 발생한 회수를 확인하는 시점은 다음 통신이다. 거절을 받으면 오프라인 허용을 지우고 기기 변경은 보관한다.

08 DE-07의 기존 Table 설명을 저장할 때는 서버 `comment.set`이 계산한 변경을 `local.data.record`에 보낸다. 기기는 전후의 relationOid·definitionHash가 같은지 확인하고 설명과 구조 조회 시각을 함께 보관한다. 같은 물리 표의 행과 설명은 같은 대상 ID로 올린다. 업로드 응답을 잃은 뒤 다시 편집한 설명은 이전 ACK를 회수한 뒤에도 기기에 남는다.

08 EN-10의 Issue Entity 정의는 `entity.save`가 실제 변경을 계산했을 때 `local.data.record`에 보낸다. 같은 등록·RDB·Issue에서 같은 Entity의 기기 변경은 하나의 대상 ID를 사용한다. 기기는 서버가 계산한 Entity UUID, YAML, relationOid, 키 열 순서와 대표 열 번호를 보존한다. 이후 `local.data.upload`는 선택한 Entity와 Table을 같은 PR에 보내고, 서버가 수락한 변경 ID와 버전만 정리한다.

08 MT-07의 Issue Metric View는 `metricView.save`의 변경을 현재 등록·RDB·브랜치의 스냅숏 해시로 `local.data.record`에 기록한다. 같은 정의의 전송 전 편집은 첫 YAML과 변경 ID를 보존한 다음 버전으로 합친다. 게시된 정의를 편집할 때는 서버가 돌려준 대상 ID를 사용한다. `local.data.upload`는 선택한 대상의 변경 ID와 버전만 서버 응답과 대조한다. 전송 중에 고친 YAML은 별도 변경으로 기록되어 이전 응답을 받은 뒤에도 남는다.

08 완료 9.3에서 실행 중인 Agent는 `table_alter`의 `addColumn`과 `data_execute`의 UPDATE를 같은 Issue에 기기 변경으로 기록한다. 서버가 계산한 열 정의를 해당 실행에 결속하고, 값이 달라진 행 수와 로컬 Diff의 목적지를 기기에 저장한다. Diff는 그 행 버전의 기록 증명으로 같은 등록의 실행을 찾아 기록 당시의 Agent 이름을 표시한다. 실행 이름이 없는 과거 기록에는 이름을 붙이지 않는다.

08 완료 9.4의 `data_apply`는 현재 기기 Original의 선택 행과 버전을 확인한다. 미리보기에서는 원본과 기기 영수증을 그대로 두고, 확인·승인 뒤 기기 증명을 붙여 같은 실행의 위임 토큰으로 반영한다. 응답을 잃으면 같은 요청과 승인 호출을 다시 보내 수락된 버전만 정리한다.

08 DA-06·DR-07에서 Agent가 명시한 Issue의 행을 수정하면 기기는 그 브랜치의 판을 조회하고, 해당 실행으로 최종 행의 증명을 받아 SQLite에 함께 기록한다. `local.data.upload`는 선택된 버전의 증명을 업로드 요청과 함께 보관한다. 같은 요청을 다시 보내면 최초 증명을 사용하고 서버가 수락한 버전만 정리한다.

08 DE-06의 `table_create`는 기기의 데이터 브랜치에서 새 표를 제안한다. 서버가 계산한 열 정의와 구조 조회 시각을 실행에 묶어 확인한 뒤, 기기는 최종 변경과 그 증명을 함께 기록한다. Issue에서 선택한 새 표를 기존 PR에 더하면 검토자는 기록 당시의 Agent를 확인할 수 있다. 브랜치를 생략하면 DA-05의 현재 Issue 또는 Original을 사용한다.

08 DA-04의 `entity_save`, `entity_link`, `entity_unlink`는 실행 중인 Agent의 Entity 정의 변경을 기기에 기록한다. 서버가 `entity.save`·`entity.link`·`entity.unlink`로 계산한 변경을 그 실행에 결속한 증명이 있어야 기록하고, 기기는 기록자를 그 Agent로 남긴다. Entity 변경은 행을 바꾸지 않으므로 작업 기록의 행 수는 남기지 않는다.

같은 DA-04의 `metric_view_save`, `metric_view_delete`는 Agent의 Metric View 정의 변경을 같은 방식으로 기록한다. 서버의 `metricView.save`·`metricView.delete` 계산을 실행에 결속한 증명이 있어야 하고, 증명은 서버가 계산한 이전 YAML을 포함하므로 Agent의 편집은 앞선 변경에 합치지 않고 같은 대상의 다음 변경으로 남는다. 구성원의 이후 편집도 Agent가 기록한 변경에 합치지 않는다. 정의 삭제(`after: null`)도 기기에 기록하고 PR로 올린다.


## Private Agent 대화

bind에 선택한 서버 세션의 `sessionCookie`를 함께 전달하면 런타임이 로컬 기록 직후 `thread.syncPrivate`를 호출한다. 쿠키는 네이티브 파이프와 해당 origin의 HTTP 요청에서만 사용한다. `me.get`으로 구성원을 대조하고 전송 실패는 로컬 SQLite outbox에서 재시도한다. 글 ID와 revision을 함께 확인한 응답만 처리하므로 재시작하거나 응답이 유실돼도 같은 글에 이어 쓴다. 서버의 공개 전환은 별도 명령이다.

`local.agent.inspect`는 설치된 하네스의 연결 ID와 모델을 반환한다. `local.agent.start`에 channelId, projectId(프로젝트 밖은 null), harness(codex 또는 claude), connectionId, model, prompt를 전달한다. `auth.delegate`가 발급한 mcpToken을 전달하면 그 실행의 Work System MCP가 연결된다. reply, read, approve, stop은 Work System의 threadId를 받는다. 실행 ID와 하네스 세션 ID는 기기와 계정에 귀속된다. 다른 서버 또는 계정에 전달하지 않는다.

`local.setCurrentIssue`는 `{projectId,issueKey,branch,changes?}`를 받는다. `branch`에는 `projects.issue.ensureBranch`가 반환한 이름을 그대로 넣는다. 예를 들어 `PAY-003`에서 서버가 `pay-003-add-retry`를 반환하면 제목이 바뀐 뒤에도 같은 이름으로 체크아웃하고 push한다. 제목 조각이 없는 `pay-003`과 이전에 할당된 `issue/pay-003`도 사용할 수 있다.

## 프로젝트와 기기 간 세션 재개

Codex는 app-server 초기화에서 experimentalApi를 협상한다. 연결한 저장소의 실제 경로와 프로젝트 이름으로 project/create를 호출하며, 계정·프로젝트에서 파생한 idempotencyKey를 쓴다. 다음 실행에는 project/read로 저장된 연결을 확인하고 이름이나 경로가 바뀌면 project/update로 맞춘다. 새 세션에는 thread/start의 projectId와 cwd를 함께 보낸다. 해당 메서드를 제공하지 않는 버전에서는 같은 cwd로 열고 다음 시작 시 등록을 다시 시도한다. Claude Code는 연결한 프로젝트를 cwd로 사용한다.

다른 기기에서 받은 대화는 계정별 앱 데이터 아래 session-cache의 Work System JSONL로 보관한다. 한 줄에는 역할, 대화 본문, 원글과 부모 ID, 작성자, 시각, 공개 범위가 들어간다. 실행·승인과 추론 요약은 재개 이력에서 제외한다. 같은 기기는 하네스의 세션 ID를 재사용한다.

기존 세션 ID가 없는 기기에서 Codex는 새 스레드를 연 뒤 공식 thread/inject_items에 사용자와 assistant 역할의 Responses 메시지를 넣는다. Claude Code는 공식 stream-json의 user 입력에 과거 대화의 역할과 출처를 읽기 전용 Context로 붙인다. Claude Code의 --resume은 그 기기에 있는 세션 ID를 받는다. Work System은 두 방식 모두 사용자에게 받은 새 프롬프트에서 실행을 시작한다.

다른 기기의 AI 스레드를 처음 이어 쓸 때는 복원한 원글과 답글 ID를 제외하고 서버에서 현재 맥락을 조립한다. 하네스가 입력을 받은 뒤 이 기기의 기준점을 저장한다. 다음 실행은 그 뒤의 변경분만 요청한다. 대기 중 취소된 요청의 늦은 응답은 버리고, 재시도할 때 이미 받은 입력은 그대로 쓴다. 아직 받지 못한 입력은 이전 기준점에서 다시 요청한다. 구 서버가 복원한 글을 최초 조립에 다시 넣었다고 보고하면 해당 묶음은 중복 전달하지 않고 기준점만 남긴다.

설치본에서 확인한 인터페이스는 Codex CLI 0.171.0-alpha.13.2의 `codex app-server generate-ts --experimental`과 Claude Code 2.1.330의 `claude --help` 및 stream-json initialize다.
