# Apple Silicon 클라이언트

MacBook에 설치하는 클라이언트 전용 Tauri 2 앱이다. 첫 실행에서 서버 주소나 초대 링크를 입력한다. WebView는 앱에 포함된 웹 화면을 열고 명령과 WebSocket을 등록한 서버로 전달한다. 서버별 로그인 쿠키는 WebView가 보관한다.

로컬 기능은 등록한 서버의 `me.get`으로 확인한 구성원에 바인딩한다. 웹의 `window.workSystemLocal.discovery()`는 현재 실행의 loopback 주소와 토큰, `chooseFolder()`는 macOS 선택기에서 고른 폴더의 일회용 grantId를 반환한다. 로그아웃과 앱 종료 시 연결을 닫는다. Node를 설치하지 않은 Mac에서도 동작하도록 실행 파일과 로컬 패키지를 함께 묶는다.

## 저장한 워크스페이스 전환

같은 서버의 두 회원을 구별할 때 서버 주소와 워크스페이스 ID, 회원 ID를 함께 쓴다(02 A-13). 등록 선택 화면에서 한 행을 여는 동안 그 행에 진행 표시를 두고 다른 선택·등록 변경은 잠시 막는다. 작업이 실패하면 현재 탭과 저장한 등록을 유지한 채 다른 행을 선택하거나 같은 행을 다시 열 수 있다. 주소 변경은 행의 `Options`에서 연다. 워크스페이스 메뉴와 단축키도 전환 중 같은 창의 중복 선택을 무시한다. 앱이 받은 링크는 진행 중인 전환을 기다린다(A-58).

`connect`와 `select_registration`의 실패 응답은 `code`와 사용자에게 표시할 `reason`이다. 자동 복원 중 키체인에 접근할 수 없을 때는 두 설치본의 기존 신호 `registration_locked`를 유지한다. 네트워크 단절·시간 초과, 서버의 접근 거절, 응답 형식 오류, 키체인과 탭 저장 실패를 구분한다. 서버 응답 본문, 회원 정보, 로컬 경로와 원래 예외는 이 응답에 싣지 않는다. 서버 확인 단계에서 HTTP 401·403이나 5xx를 받으면 HTTP로 다시 연결하지 않는다.

접속용과 통합형 모두 등록 목록 조회, 자동 복원, 직접 선택, 저장과 삭제에서 macOS 키체인 접근 요청 창을 열지 않는다. 접근할 수 없는 등록은 보존한다. 접근 거절을 계정 삭제로 처리하거나 평문 저장소로 전환하지 않는다. 다른 계정을 선택하거나, 접근이 가능해진 뒤 원래 계정을 다시 열 수 있다. 키체인의 권한과 잠금 설정은 변경하지 않는다.

## 검사와 설치본

`pnpm --filter @work-system/desktop check`는 Rust 포맷, 프런트엔드 lint와 격리된 서버를 사용하는 실제 로컬 런타임 연동 검사를 실행한다. Rust 검사와 배포 빌드는 Mac mini의 공용 순번에 맞춰 저장소 최상위에서 실행한다.

```sh
export CARGO_HOME="/Volumes/Samsung SSD 980 PRO 1TB Media/work-system-build/cargo"
export CARGO_TARGET_DIR="/Volumes/Samsung SSD 980 PRO 1TB Media/work-system-build/desktop-target"
export CARGO_BUILD_JOBS=2
python3 scripts/run-exclusive.py pnpm --filter @work-system/desktop native:check
python3 scripts/run-exclusive.py pnpm --filter @work-system/desktop build
```

Apple Silicon용 설치 파일은 `$CARGO_TARGET_DIR/release/bundle/dmg/`, 앱은 같은 번들의 `macos/`에 생성된다. 데스크톱 빌드는 서명에 기록된 한글 파일 이름을 보존하도록 APFS 이미지에 앱과 Applications 링크를 담는다. 내부 서명한 DMG와 마운트한 앱의 서명을 모두 확인한 뒤 설치 파일을 최종 경로에 놓는다.

포장 검사는 외장 디스크의 DMG를 `/private/tmp/ws-dmg-XXXXXX/mnt`에 읽기 전용으로 마운트한다. 검사마다 전용 디렉터리를 만들고 해제 후 지운다. 마운트나 해제가 실패하면 포장 로그에 `hdiutil`의 오류가 남는다.

## 통합 앱의 첫 기동과 호스트 명령

`pnpm --filter @work-system/desktop build --integrated`는 Work System Server.app을 만든다. 번들 ID는 `app.work-system.integrated`다. 네이티브 앱은 자신의 데이터 폴더 아래 `server/serve.lock`을 잡고 내장 PostgreSQL과 서버를 시작한다. 첫 기동에서 사용한 루프백 포트는 `server/config.json`에 저장해 다시 연결할 때 사용한다. 등록의 워크스페이스·회원·슬롯과 세션은 통합 앱의 Keychain 서비스가 보관한다. Developer ID 빌드의 서비스 이름은 `app.work-system.integrated.credentials.registrations.developer-id.v1`이다.

기동할 때마다 네이티브 앱이 난수 32바이트를 만든다. 런처는 이를 base64url로 인코딩해 서버 자식의 FD 3에 개행 없이 쓰고 닫는다. 현재 내장 등록의 웹 화면은 네이티브 IPC에서 받은 단일 명령용 티켓을 게이트웨이에 보낸다. 게이트웨이는 티켓과 명령을 대조하고 해당 서버로 보낼 요청에만 `X-Work-System-Host-Proof`를 추가한다. Owner와 Agent 권한은 서버가 기존 세션과 위임 토큰으로 확인한다.

현재 등록에 바인딩된 로컬 Runtime은 별도의 양방향 FD 3을 쓴다. 호스트는 `bind.hostCommandsVersion=1`로 지원을 알린다. 요청은 줄 단위 JSON `{id,command,input,runToken?}`, 응답은 `{id,status,body}`이다. 사용자 승인은 현재 회원의 쿠키를 쓰고 위임 읽기·미리보기·실행은 해당 실행의 토큰을 쓴다. 이 채널은 Runtime이 종료되거나 등록이 바뀌면 닫힌다.

통합본은 쓰기 미리보기에 쓰는 임시 PostgreSQL을 프로필의 `write-overlays` 아래 세대별로 둔다. 서버 종료나 부모 연결 단절 시 미리보기를 닫고 임시 데이터를 회수한다. 이 수명주기는 #1522의 SQL 실행 권한을 부여하지 않는다. 폐기형 프로필에서 `python3 scripts/run-exclusive.py --slot python3 apps/desktop/test/overlay-lifetime.py <결과를_저장할_디렉터리>`로 확인한다.
