# Mac mini 운영

저장소에서 `python3 ops/service.py install`을 실행하면 현재 macOS GUI 계정에 서버 LaunchAgent(`app.work-system.serve`) 하나를 등록한다. 이 계정은 Git으로 origin을 읽을 수 있어야 한다. 설치 때 발견한 Node와 pnpm의 경로를 사용한다. 로그인 중에는 창을 닫아도 서비스가 유지된다.

서버는 `~/Library/Application Support/Work System/Server`에 설정, 로그, 릴리스와 DB를 둔다. 운영 포트는 최초 설치 때 할당되며 `config.json`에서 확인할 수 있다. 운영은 main을 따라가지 않는다. 인수한 커밋을 `deploy`로 지정할 때만 바뀐다(P-205 A-1).

새 릴리스를 적용할 때 서버를 잠깐 정지하고 DB를 APFS 복제한다. 복제본에서 후보가 기동되는지 검사한 후 운영 포트에서 다시 확인한다. 실패하면 원래 DB로 직전 릴리스를 다시 시작한다. `active.json`과 `previous.json`은 커밋과 데이터 디렉터리의 쌍이다.

### 인수한 커밋으로 전환

```sh
python3 ~/Library/Application\ Support/Work\ System/Server/service.py deploy <40자 커밋 SHA>
```

올리는 커밋은 서명 설치본을 인수할 때 격리 서버로 띄운 서버의 커밋이다. 릴리스 브랜치에 있는 커밋도 받는다. 서버만의 급한 수정은 그 커밋으로 격리 서버를 띄워 기동과 로그인을 확인한 뒤 올린다.

`deploy`는 서버 에이전트가 실행 중일 때만 진행한다. origin의 모든 브랜치를 `Server/main.git`에 받아 커밋을 찾고, 그 커밋의 `ops/service.py`가 설치 사본과 다르면 빌드하지 않고 멈춘다. 그다음 `Server/releases/<커밋>`에 꺼내 의존성 설치, 서버 릴리스 stamp, 웹 build를 하고 빈 데이터로 띄운 서버의 `/healthz`와 첫 페이지(브라우저용 앱 안내 페이지)를 검사한다. 통과하면 `pending.json`에 커밋을 적고 서버 에이전트가 전환을 마칠 때까지 최대 600초 기다린다. 성공하면 새 커밋과 DB 디렉터리를, 실패하면 `serve.log`와 `logs/candidate.log`를 보라는 오류를 출력한다. 어느 단계에서 실패해도 운영 판은 바뀌지 않는다. 원인을 고친 뒤 같은 명령을 다시 실행하면 된다. 이미 운영 중인 커밋을 지정하면 아무것도 하지 않는다.

### 설치 사본 교체

LaunchAgent는 저장소가 아니라 `install` 때 복사한 `Server/service.py`를 실행한다. 릴리스가 바뀌어도 이 사본은 그대로라서, `deploy`는 지정한 커밋의 `ops/service.py`와 설치 사본을 바이트 단위로 대조한다. 다르면 `Installed service.py … differs from ops/service.py at …`로 멈춘다. 그 커밋의 체크아웃에서 `python3 ops/service.py install`을 실행한 뒤 `deploy`를 다시 실행한다. 사본이 바뀌면 설치기는 서버 에이전트를 다시 등록하므로 운영 서버가 잠깐 재시작되지만 운영 판은 바뀌지 않는다. 이전 규칙으로 남긴 `failed.json`과 `outdated.json`도 지운다.

이 판부터 `install`은 예전 설치가 등록한 갱신 에이전트(`app.work-system.update`)를 내리고 `~/Library/LaunchAgents/app.work-system.update.plist`도 지운다. 이 변경 이전의 `ops/service.py`가 든 커밋에서 `install`하면 갱신 에이전트가 다시 등록되어 main을 따라가므로, 릴리스 브랜치에도 이 판의 `ops/service.py`를 넣는다.

### 서버 출력

서버 프로세스의 표준 출력과 오류는 `Server/logs/`에 남는다. 운영 서버는 `server.log`, 전환 전 후보 검사는 `candidate.log`, `deploy`의 기동 검사는 `deploy-probe.log`다. 기동마다 시각, 커밋, 주소, DB 디렉터리를 한 줄 적는다. 파일이 10MB를 넘으면 `*.1.log`로 한 벌 옮기고 비운다. 기동 검사가 `Server exited before readiness`나 `Release did not serve healthz`로 실패하면 그 파일의 마지막 40줄이 `serve.log`나 `deploy` 출력의 오류에 함께 남는다.

### 이전 릴리스로 되돌리기

되돌리기의 기본은 DB 사본을 바꾸지 않고 앱만 이전 판으로 내리는 `python3 ~/Library/Application\ Support/Work\ System/Server/service.py deploy <이전 SHA>`다(D6, P-213). 전진 전용 이관 실행기 도입 이후 릴리스 사이에서 새 판이 적용한 이관 파일이 모두 `additive`이면 이전 판 서버가 현재 DB를 그대로 열고, 전환 뒤에 쌓인 메시지·파일·설정과 기본 RDB의 구성원 데이터도 잃지 않는다. 아래의 `rollback`(DB 사본 교체)은 새 판에 `breaking` 이관이 있거나 이전 판이 이관 실행기·`ws_require_release`(#1380) 도입 전 릴리스여서 앱만 내릴 수 없을 때만 쓰는 비상용 절차다. DB 사본 교체는 전환 뒤에 새 판에서 쓴 제품 데이터와 기본 RDB의 구성원 데이터를 모두 전환 직전으로 되돌린다.

운영 전환은 기존 DB를 복제한 새 디렉터리에서 새 릴리스를 띄운다. `previous.json`의 DB 디렉터리는 전환 직전에 서버를 멈춘 상태 그대로 남는다. 되돌릴 때는 이 쌍으로 돌아간다. 전환 뒤에 새 판에서 쓴 메시지, 파일, 설정은 이전 DB에 없으므로 되돌린 뒤에는 보이지 않는다. 새 판의 DB 디렉터리는 `previous.json`으로 옮겨져 다음 전환까지 보존된다.

1. 실행 중인 `deploy`가 끝났는지 확인하고 서버를 멈춘다.
   ```sh
   launchctl bootout "gui/$(id -u)/app.work-system.serve"
   ```
2. 설치된 사본으로 되돌린다. 서버 에이전트나 `deploy`가 실행 중이면 명령이 거부된다.
   ```sh
   python3 ~/Library/Application\ Support/Work\ System/Server/service.py rollback
   ```
   `active.json`과 `previous.json`을 맞바꾸고 대기 중인 `pending.json`을 지운다.
3. 서버를 다시 등록하고 `/healthz`와 데스크톱 앱의 로그인을 확인한다. 운영은 다음 `deploy`까지 이 판에 머문다.
   ```sh
   launchctl bootstrap "gui/$(id -u)" ~/Library/LaunchAgents/app.work-system.serve.plist
   ```

이전 서버를 새 판의 DB에 그대로 띄울 수는 없다. 기동 이관은 저장된 스키마와 자기 스키마의 차이를 계산하는데, 새 판이 추가한 테이블이나 열이 있으면 `Destructive schema changes require an explicit migration.`으로 기동을 멈춘다. 8678c841에서 73c92d98로 넘어갈 때도 `account`, `agent-runs`, `conversations` 스키마에 추가가 있어 위의 쌍으로만 되돌릴 수 있다.

`rollback`이 돌아갈 수 있는 판은 `previous.json`의 판 하나뿐이다. 갱신 에이전트가 main을 따라가던 때는 몇 분 사이에 두 번 병합되면 설치 전 판도 `previous.json`에서 밀려났다. 12월 1일 install 직후 e3800443와 ec7fb01f가 연달아 전환되어 설치 전 8678c841의 DB가 이렇게 지워졌다. 지금은 `previous.json`에서 밀려난 DB 디렉터리를 지우지 않고 `Server/db-retired/<시각>-<커밋 12자>-<디렉터리>`로 옮긴다. 최근 6개까지 3일간 남기고, 그보다 오래됐거나 많은 디렉터리는 다음 전환 때 지운다. 내장 디스크 여유가 5GiB보다 적으면 오래된 것부터 더 지운다. 전환에 실패한 후보의 DB는 전처럼 바로 지운다. DB는 APFS 복제라 보존한 디렉터리 하나가 실제로 차지하는 공간은 이후 바뀐 블록만큼이다. 12월 1일 연속 전환한 두 운영 DB(744MiB)를 8KiB 페이지로 대조하면 106MiB가 달랐고 그중 64MiB가 WAL이었다.

전환할 때마다 서버를 멈춘 직후의 운영 DB를 `Server/backups/<시각>-<커밋 12자>-<디렉터리>`로 한 번 더 복제한다(P-205 A-3). 복제에 실패하면 그 전환은 실패로 처리하고 운영 판을 바꾸지 않는다. 이 사본은 7일 동안 남고 개수 상한이 없으며, 7일이 지난 것만 다음 전환 때 지운다. 위의 여유 공간 정리는 `db-retired`만 지우고 `backups`는 건드리지 않는다. `deploy`는 빌드 전과 전환 대기 직전에 여유 공간을 확인한다. `db-retired`를 다 지워도 내장 디스크 여유가 5GiB보다 적으면 `Only … GiB is free …`로 멈추고 아무것도 전환하지 않는다. 이때는 디스크의 다른 파일을 정리하고 다시 `deploy`한다. 백업은 지우지 않는다.

보존한 DB는 같은 커밋의 서버로만 열 수 있고, 그 커밋의 `Server/releases/<커밋>`은 이미 지워졌을 수 있다. 데이터를 꺼내야 할 때는 운영을 멈추지 않고 그 커밋의 체크아웃에서 `pnpm install --frozen-lockfile`과 웹 build를 한 뒤, 보존 디렉터리를 `cp -c`로 복제한 사본에 `WORK_SYSTEM_DATA_DIR`를 맞추고 `HOST=127.0.0.1`과 빈 `PORT`로 `pnpm --filter @work-system/server start`를 실행해 읽는다. 운영을 그 판으로 되돌려야 하면 실행 중인 `deploy`가 끝났는지 확인하고 서버 에이전트를 멈춘 뒤, 같은 체크아웃을 `Server/releases/<전체 커밋>`에 두고 `.work-system-built` 파일을 만든 다음, 보존 디렉터리를 `Server/db/`로 옮기고 `previous.json`을 `{"sha": "<전체 커밋>", "database": "<디렉터리>"}`로 바꾼 뒤 위의 `rollback`부터 진행한다. 그 DB 뒤에 쓴 데이터는 사라진다.

GitHub 비밀 봉인(#1269)은 서버 기동 때 DB 안의 GitHub App 비밀과 구성원 토큰을 `sealed:v1:` 값으로 바꾼다. 키는 같은 데이터 디렉터리의 `auth.secret`이다. 위 절차로 되돌리면 이전 DB는 봉인 전 상태라서 따로 할 일이 없다. 스키마가 같은 두 판 사이에서 #1269 이전 판을 봉인된 DB로 띄워야 할 때만, 서버를 멈춘 상태에서 #1269 이후 판의 체크아웃에서 `WORK_SYSTEM_DATA_DIR="<Server/db/데이터 디렉터리>" pnpm --filter @work-system/server unseal-github-secrets`를 먼저 실행한다. 한 트랜잭션으로 바꾸고 다시 실행해도 바뀌는 것이 없다. #1269 이후 판을 다시 띄우면 기동 때 다시 봉인한다.

용도별 키 파생(#1348) 뒤의 판은 새로 쓰거나 바꾸는 모델 자격 증명, GitHub 웹훅 비밀, GitHub 비밀을 `auth.secret`에서 HKDF로 파생한 키로 봉인하고 값 앞에 `v2.`를 붙인다. 이전 형식의 값은 그대로 읽는다. #1348 이전 판은 `v2.` 값을 읽지 못하므로, 위의 `previous.json` 쌍으로 되돌리면 이전 DB에는 `v2.` 값이 없어 따로 할 일이 없지만 #1348 뒤에 쓴 DB를 #1348 이전 판으로 띄우는 것은 지원하지 않는다. 그런 DB에서 `unseal-github-secrets`를 실행할 때는 #1348 이후 판의 체크아웃을 쓴다. 모델 자격 증명과 웹훅 비밀은 평문으로 되돌리는 도구가 없다. #1348 뒤에 만든 초대 링크도 #1348 이전 판에서는 열리지 않는다.

설치 DB를 여는 도구(`unseal-github-secrets`, `reset-owner`)는 DB의 스키마를 바꾸지 않는다. 체크아웃의 스키마가 그 DB를 만든 판과 다르면 `This checkout's schema differs from the installed database. Use the release that created it.`로 멈추므로, 그 DB를 쓰는 릴리스(`releases/<sha>`)나 같은 커밋의 체크아웃에서 실행한다. 스키마는 서버 기동(`start.ts`)만 맞춘다.

### 운영 DB의 스키마 보호

릴리스(`releases/<sha>`)의 서버가 설치 데이터 디렉터리(`Server/db/<이름>`)를 열 때 모든 연결에 `work_system.release=<sha>` 설정을 싣고, 기동마다 DB에 `ws_require_release` 이벤트 트리거(`ddl_command_start`, 항상 실행)를 만들거나 맞춘다. 이 설정이 없는 연결의 `CREATE`, `ALTER`, `DROP`, `GRANT` 같은 스키마 변경은 `Schema changes on this database run only from its installed release.`로 거절된다. 이전 체크아웃의 코드나 psql이 운영 클러스터에 붙어도 기동 이관을 포함한 스키마 변경이 일어나지 않는다. 트리거가 없던 DB는 이 판 이후의 릴리스가 다음에 기동할 때 생긴다. 후보 검사 때 갱신기가 만드는 빈 임시 DB와 개발용 데이터 디렉터리에는 두지 않는다.

- 행의 읽기와 쓰기(`SELECT`, `INSERT`, `UPDATE`, `DELETE`)는 막지 않는다. `unseal-github-secrets`와 `reset-owner`는 이 범위라서 그대로 쓴다.
- 사고를 막는 장치다. 세션에서 `SET work_system.release`를 직접 하거나 superuser가 트리거를 끄면 통과한다.
- 트리거가 생긴 DB는 이 판 이전의 릴리스로 띄울 수 없다. 이전 판은 기동할 때 `ws_schema_version`을 만드는 문부터 거절된다. 위의 `previous.json` 쌍으로 되돌릴 때는 이전 DB가 전환 전에 복제된 것이라 영향이 없다.
- 이 판부터 기동 이관은 바꿀 것이 없으면 스키마 변경 문을 보내지 않는다. 그래서 위의 보존 DB 읽기처럼 같은 커밋의 체크아웃으로 사본을 띄우는 절차는 트리거가 있어도 그대로 된다. 스키마가 다른 체크아웃은 이관 문에서 거절된다.

운영 데이터를 조사할 때는 읽기 전용 역할 `ws_readonly`로 붙는다. 이 역할은 모든 표를 읽을 수 있고(`pg_read_all_data`) 기본 트랜잭션이 읽기 전용이다. 비밀번호는 같은 데이터 디렉터리의 `readonly.secret`이며 릴리스가 기동할 때 만들고 맞춘다. psql은 Homebrew의 `libpq`를 쓴다. 운영 DB 조사는 PM의 요청을 받아 배포 담당이 한다.

```sh
data="$HOME/Library/Application Support/Work System/Server/db/<active.json의 database>"
port=$(sed -n 4p "$data/postgres/postmaster.pid")
PGPASSWORD=$(cat "$data/readonly.secret") /opt/homebrew/opt/libpq/bin/psql -h 127.0.0.1 -p "$port" -U ws_readonly -d postgres
```

브라우저 로그인 종료(#1243)는 기동 이관에서 `client = 'web'` 세션을 한 번 지우고 `ws_schema_version.web_sessions_ended`를 남긴다. 위 절차로 되돌리면 이전 DB에는 그 세션이 남아 있어 전환 전 브라우저 로그인이 다시 유효해진다. 새 판의 DB에서 지운 세션은 복구되지 않는다.

`deploy`는 고정된 커밋을 꺼내 서버 릴리스 stamp를 작성한 뒤 그 체크아웃의 웹 build를 실행한다. 웹 build는 서버 stamp와 전달받은 웹 버전·빌드를 대조하고 세 패키지를 한 번 포장한다. stamp 없는 개발·데스크톱 웹 빌드는 이 단계를 건너뛴다.

기본 플러그인은 각 서버 릴리스의 `apps/server/dist/included-plugins/`에 들어간다. `deploy`는 후보 커밋을 임시 체크아웃에 열고 고정된 잠금 파일로 의존성을 설치한다. Media는 커밋된 `plugins/media/`를 사용하고, Markdown과 PDF는 각각 `@work-system/markdown-screen`과 `@work-system/pdf-screen`의 build를 실행해 해당 패키지의 `dist/`를 담는다. 세 패키지의 File·Preview·Global HTML을 확인한 뒤 실제 배포 바이트와 파일 모드로 Git 트리 해시를 검증한다. 같은 디렉터리의 `index.json`에 소스 커밋과 패키지별 이름·버전·트리 해시가 모두 있어야 릴리스가 전환된다.

File과 Preview는 두 Markdown 확장자, 열여덟 Media 확장자, PDF를 각각 모두 지원해야 한다. 웹 build는 현재 운영 판과 직전 운영 판의 카탈로그를 다시 열어 배포 커밋과 파일 해시를 확인한다. 검증한 사본의 SHA-256과 이전에 승계한 기록은 다음 판의 `index.json` 안 `history`에 담는다. 서버는 이 기록으로 예전 공식 설치의 ID와 주소를 이어 간다. 이전 공식 카탈로그가 훼손됐으면 후보 검사를 중단한다.

운영 자격 증명은 계정 소유자만 읽을 수 있는 위치에 둔다. 제품의 조직 GitHub App과 워크스페이스 공용 모델 설정은 별도로 등록한다.

운영 설치 후 `python3 ops/accounts.py`를 실행하면 첫 소유자를 만든다. 식별자와 비밀번호는 기기 소유자의 `~/Library/Application Support/Work System/Server/owner-access.json`(0600)에 저장한다. 소유자가 실제 워크스페이스 공용 모델을 등록한 다음 같은 명령을 다시 실행하면 초대 링크로 두 번째 계정을 만들고 두 계정의 로그인을 확인한다.

검증한 MacBook 설치본을 게시할 때는 `python3 ops/service.py publish-desktop --dmg "<설치 파일>" --sha256 "<검증한 SHA-256>"`을 실행한다. 기존 앱 서버의 `/downloads/Work-System-macOS-arm64.dmg`가 설치본을 제공한다. 설치 파일은 릴리스 밖에 보관하며 갱신과 롤백 후에도 같은 주소를 사용한다.

### 서명된 Mac 갱신 파일

Apple Silicon 빌드는 main 커밋의 첫 부모 이력 길이를 사용해 `0.1.N` 버전을 정한다. 빌드 번호는 커밋 SHA 앞 12자리다. `pnpm --filter @work-system/desktop build`가 이 값을 웹과 앱에 함께 넣는다. 서버 갱신 작업은 같은 방식으로 `apps/server/dist/release.json`을 만든다.

자동 갱신 릴리스를 빌드할 때는 `APPLE_SIGNING_IDENTITY`에 배포용으로 승인받은 macOS 코드 서명 ID를 지정한다. 연속된 두 설치본이 키체인에서 같은 앱으로 인식되는지 기존 등록으로 확인한다. ad hoc 서명은 빌드마다 앱의 식별 기준이 달라져 갱신 뒤 키체인 접근 승인을 다시 요구한다.

### 서명 키체인 해제

서명 ID의 개인 키는 빌드 전용 키체인 `~/Library/Keychains/work-system-release-build.keychain-db`에 있다. 이 키체인은 잠자기와 7200초 무활동 뒤 잠기므로 서명 빌드 직전에 연다. 암호는 로그인 키체인의 generic password(service `app.work-system.release-keychain`, account `local-release-builder`)에 있다. 사용자는 이 암호를 모르며 사용자에게 해제를 요청하지 않는다.

1. `/usr/bin/security find-generic-password -s app.work-system.release-keychain -a local-release-builder -w ~/Library/Keychains/login.keychain-db`를 표준 입력을 닫고 실행해 암호를 읽는다. 값은 출력하거나 기록하지 않는다.
2. Security 프레임워크를 Python ctypes 등으로 직접 호출한다. `SecKeychainSetUserInteractionAllowed(false)`, `SecKeychainOpen`, `SecKeychainUnlock(ref, 길이, 암호, true)`, `SecKeychainGetStatus` 순서다. 상태 7은 열림, 2는 잠김이다.
3. 올바른 암호에 `SecKeychainUnlock`이 -25293을 돌려주면 자격 증명을 다시 넣는다. `SecKeychainGetDLDBHandle`로 받은 핸들과 암호를 담은 `CSSM_ACCESS_CREDENTIALS`(샘플 목록은 WORDID `0x00010001`, WORDID 79, 암호 DATUM 순서)로 `CSSM_DL_Authenticate(handle, 1, &creds)`를 호출한 뒤 `SecKeychainUnlock(ref, 0, NULL, false)`를 호출한다.
4. `security show-keychain-info`, `security unlock-keychain` 같은 대화형 명령은 쓰지 않는다. Mac mini 화면에 암호 창이 뜨고 명령이 멈춘다. 암호 창이 떴으면 SecurityAgent를 강제로 종료하지 않는다. 강제 종료 뒤에는 올바른 암호로도 해제가 실패했고 3번 절차로 복구했다.

서명은 `apps/desktop/scripts/build-release.mjs`의 `codesign`과 `apps/desktop/scripts/credential-service.mjs`에서 일어난다. 해제한 직후 같은 셸에서 빌드를 시작한다.

### Developer ID 서명과 공증

배포용 Mac 앱에 넣을 Node는 저장소 루트에서 `ops/node/build-macos-runtime.sh "$build_dir"`로 준비한다. `build_dir`에는 Node 소스와 빌드 결과를 보관할 디렉터리를 지정한다. 빌드가 끝나면 `WORK_SYSTEM_NODE_PREFIX="$build_dir/install"`을 내보낸 뒤 아래 서명 절차를 진행한다. 앱에는 이 경로의 `bin/node`와 `LICENSE`가 함께 들어간다. 같은 경로의 `node-provenance.json`에는 공식 소스 주소와 소스·패치·바이너리·라이선스의 SHA-256이 기록된다.

Developer ID로 포장할 때는 선택한 Node가 호스트명과 커널 버전 조회를 거절하는 환경에서도 `node:os`를 불러오고 플러그인의 격리 홈을 사용할 수 있는지 확인한다. `WORK_SYSTEM_NODE_PREFIX`를 생략하면 빌드에 사용한 Node로 같은 검사를 수행한다.

`WORK_SYSTEM_DEVELOPER_ID`를 지정하면 빌드가 Apple Developer ID로 서명한다. 위의 내부 인증서와 빌드 전용 키체인은 쓰지 않는다. 두 변수가 없으면 내부 인증서 경로 그대로 빌드한다.

사용자가 Mac mini에 미리 준비할 것은 세 가지다.

1. Developer ID Application 인증서와 개인 키를 로그인 키체인에 넣는다. 키체인 접근에서 개인 키의 접근 제어에 `/usr/bin/codesign`을 추가하면 서명할 때 암호 창이 뜨지 않는다.
2. `xcrun notarytool store-credentials work-system-notary`로 공증 자격 증명을 키체인 프로필로 저장한다. Apple ID와 앱 암호 또는 App Store Connect API 키를 쓴다.
3. Team ID(10자리)를 확인한다. 인증서 이름 `Developer ID Application: <이름> (<Team ID>)`의 괄호 안 값이다.

빌드와 게시는 아래 순서로 한다.

```sh
export WORK_SYSTEM_DEVELOPER_ID="Developer ID Application: <이름> (<Team ID>)"
export WORK_SYSTEM_NOTARY_PROFILE=work-system-notary
pnpm --filter @work-system/desktop build
node apps/desktop/scripts/sign-release.mjs "$dmg" "$metadata"
python3 ops/service.py publish-update --dmg "$dmg" --metadata "$metadata" --developer-id-team <Team ID>
```

빌드는 앱 안의 실행 코드(`work-system-node`, 자격 증명 XPC 서비스, 앱)를 안쪽부터 hardened runtime과 타임스탬프로 서명하고 기존 entitlements(`Node.entitlements`)를 붙인다. 공증 프로필이 있으면 앱과 DMG를 각각 `notarytool submit --wait`로 공증하고 티켓을 붙인 뒤 `spctl`이 두 파일을 `source=Notarized Developer ID`로 받아들이는지 확인한다. 자격 증명 XPC 서비스는 Team ID와 소스로 캐시해 인증서를 갱신해도 같은 CodeDirectory를 유지한다.

`--developer-id-team`은 처음 Developer ID 판을 게시할 때만 준다. 게시기는 직전 게시본의 서명 기준 대신 이 Team ID의 Developer ID 기준으로 새 앱을 검사한다. 직전 게시본이 이미 같은 팀이면 게시를 거부한다. 내부 인증서 판의 설치 앱은 새 서명을 자기 서명 기준으로 받아들이지 않아 자동 갱신되지 않는다. 사용자는 이 DMG를 한 번 내려받아 설치하고, 그다음 Developer ID 판부터는 자동 갱신된다.

키체인 항목은 저장한 앱의 서명에 묶여 Developer ID 판이 이전 판의 등록을 읽거나 지울 수 없다. 그래서 Developer ID 판은 등록을 별도 키체인 서비스(`app.work-system.desktop.credentials.registrations.developer-id.v1`)에 저장한다. 재설치한 앱은 빈 등록 목록으로 시작하고, 사용자는 워크스페이스 주소를 다시 추가해 로그인한다. 폴더 연결과 로컬 데이터는 origin·workspace·member로 찾으므로 같은 계정으로 로그인하면 그대로 이어진다. 이전 판의 키체인 항목은 그대로 남고 새 앱은 읽지 않는다.

설치본 검증을 마친 뒤 빌드 기기에서 아래 명령을 실행한다. 서명기는 DMG를 읽기 전용으로 마운트해 앱 식별자, 버전과 인증서 기반 코드 서명을 확인한다. Ed25519 개인 키는 빌드 계정의 `~/Library/Application Support/Work System Release Signing/ed25519.pem`에 소유자만 읽고 쓸 수 있게 보관한다. 앱 안에는 공개 키가 들어간다.

```sh
node apps/desktop/scripts/sign-release.mjs "$dmg" "$metadata"
python3 ops/service.py publish-update --dmg "$dmg" --metadata "$metadata"
```

게시는 서명·크기·SHA-256을 다시 검사한다. 직전의 정식 갱신 설치본이 있으면 macOS가 그 앱에 부여한 designated requirement를 읽어 새 앱이 충족하는지 검증한다. 검사를 통과하면 `/downloads/releases/<빌드>/`에 설치본과 서명 정보를 둔다. 같은 빌드 주소의 내용은 바꿀 수 없다. 파일 준비가 끝나면 `desktop-release.json`과 고정 DMG 주소를 한 릴리스로 전환한다. 갱신 지원 전 설치본은 이 DMG를 한 번 수동 설치해야 한다.

공용 구독용 Codex는 설치할 때 `--version`을 확인한 실행 파일을 `WORK_SYSTEM_SERVER_CODEX_PATH`으로 전달한다. 운영 CLI의 `CODEX_HOME`은 `WORK_SYSTEM_DATA_DIR/server-codex/credentials`다. 계정 상태는 DB와 같은 단위로 보존·복구된다. 빈 DB 기동 검사는 임시 데이터 디렉터리를 사용한다. 구독 로그인은 MacBook에서 워크스페이스 관리자가 시작한다.

### 공개 HTTPS 주소

Mac mini에서 `python3 ops/service.py sync-public-url`을 실행하면 현재 터널 에이전트의 `127.0.0.1:4040/api/tunnels`를 조회한다. 운영 포트의 loopback HTTP 서버를 대상으로 하는 HTTPS origin이 하나일 때 해당 주소를 설정에 저장한다. 이 명령은 실행 중인 프로세스에 영향을 주지 않는다.

운영 서버를 시작할 때 설정값과 터널의 현재 주소가 일치하면 `WORK_SYSTEM_PUBLIC_URL`을 전달한다. 터널이 내려갔거나 주소가 달라지면 공개 URL 없이 로컬·LAN에서 기동한다.

### 고정 도메인으로 전환할 때 Origin 제거 옵션 해제

아래 절차는 이전 독립 서버의 전환 절차다. 통합형 Mac 서버의 공개 HTTPS 주소 설정은 [통합형 앱 문서](../docs/integrated-app.md)를 따른다. 앱 갱신은 워크스페이스 도메인과 별개로 [GitHub 릴리스](release-mac.md)를 사용한다.

1. 사용자가 지정한 고정 도메인을 터널에서 사용할 수 있는지 확인한다. PM과 전환 시각을 정하고, 진행 중인 GitHub App 생성·설치·계정 인증이 끝났는지 확인한다. 임시 터널을 먼저 재시작하면 주소가 달라져 기존 GitHub App의 콜백이 끊길 수 있다.
2. 합의한 시간에 고정 도메인을 기존 운영 포트로 연결하고, 이 전환에서 터널의 요청 `Origin` 제거 옵션을 해제한다. `python3 ops/service.py sync-public-url`의 결과가 지정한 HTTPS origin과 정확히 일치하는지 확인한다. 다른 주소이거나 후보가 여러 개이면 공개 URL·콜백 전환을 중단한다.
3. 같은 전환 시간에 Work System 서버와 조직 소유 GitHub App의 설정을 함께 갱신한다. `launchctl kill SIGTERM "gui/$(id -u)/app.work-system.serve"`로 **Work System 서버 LaunchAgent만** 새 `WORK_SYSTEM_PUBLIC_URL`로 기동한다. GitHub App의 **Callback URL**과 **Setup URL**을 `<고정 HTTPS origin>/github/callback`으로 갱신하고, Work System 관리자도 기존 App의 등록 정보에 같은 콜백을 저장한다(`projects.github.configure`).
4. 아래 검증을 마친 뒤 PM이 고정 주소를 사용자에게 전달하고 계정 연결을 재개한다.

전환 후 아래 항목을 확인한다.

- 로컬과 LAN에서 `/healthz`가 200을 반환한다. 공개 HTTPS 주소에서는 브라우저가 보낸 `Origin`이 유지된 상태로 `server.getInfo`가 JSON을 반환하고 시험 구성원 로그인이 성공한다. 세션 쿠키의 `Secure`와 `HttpOnly` 속성, 같은 세션의 `me.get` 응답을 확인한다.
- 설치된 데스크톱 앱에서 공개 주소로 워크스페이스를 열고 로그인 화면, 인증된 HTTP 명령의 JSON 응답, 실시간 WebSocket의 101 전환을 확인한다.
- GitHub App 생성 manifest의 `redirect_url`, `callback_urls`, `setup_url`과 구성원 OAuth의 `redirect_uri`가 모두 현재 공개 주소의 `/github/callback`을 사용해야 한다. 승인된 연결을 확인할 때는 GitHub에서 반환된 뒤 원래 Work System 탭에 완료 상태가 표시되는지 본다. `github_callback_mismatch`가 나오면 GitHub와 Work System 양쪽의 저장값을 대조한다.

### 기본 RDB의 사용자 SQL 역할 (P-213 D5)

내장 PostgreSQL은 첫 기동 때 전용 로그인 역할과 읽기·쓰기 역할을 만든다. 로그인 비밀번호는 데이터 디렉터리의 `sql-sandbox.secret`에 저장되므로 DB 사본과 함께 보존한다. 사용자 SQL 연결은 제품 연결 풀과 별도로 최대 두 개를 사용한다.

외부 PostgreSQL에서 슈퍼유저 권한이 없는 제품 DB 소유자로 설치판을 시작하려면 DBA가 먼저 대상 DB에 #1380 DDL 가드를 설치한다. 아래 `PRODUCT_ROLE`은 실제 제품 DB 소유자 이름이다. 초기 설치는 객체가 없고 CREATE가 소유자에게만 허용된 `public`에서 시작한다. 이후 제품 이관은 `work_system_internal`에서 실행한다.

```sh
psql "$DBA_URL" -X -v ON_ERROR_STOP=1 -v owner="$PRODUCT_ROLE" --single-transaction <<'SQL'
SET LOCAL work_system.release = 'dba-install';
CREATE SCHEMA IF NOT EXISTS work_system_internal AUTHORIZATION :"owner";
\i packages/db/sql/release-guard.sql
SQL
```

설치판은 기동할 때 DBA가 설치한 가드의 대상과 활성 상태를 확인한다. 외부 DB의 조사 계정과 비밀번호는 DBA가 관리한다. 조사가 필요하면 읽기 전용 계정에 `pg_read_all_data`와 `default_transaction_read_only=on`을 설정한다.

제품이 첫 이관을 마친 뒤 사용자 SQL을 제공할 때는 DBA가 아래 명령을 한 번 실행한다. 스크립트는 클러스터에 같은 이름의 역할이 있으면 오류로 중단한다. 기존 역할을 다른 앱이 사용 중인지 먼저 확인한다. PostgreSQL 18에서 실행하는 예다.

```sh
psql "$DBA_URL" -X -v ON_ERROR_STOP=1 --single-transaction -c "SET LOCAL work_system.release = 'dba-install'" -f packages/db/sql/user-sql-roles.sql
psql "$DBA_URL" -X -c '\password ws_sql_sandbox'
```

`user-sql-roles.sql`은 데이터베이스 소유자(`datdba`)에게 `ws_sql_reader`와 `ws_sql_writer`의 `INHERIT TRUE, SET TRUE` 멤버십을 함께 부여해 비슈퍼유저 제품 연결에서도 원본 쓰기·표 읽기·행 추적 트리거 부착이 동작하게 한다. 제품 연결이 슈퍼유저가 아닌 외부 DB에서 원본의 기존 행을 수정·삭제·Revert하려면(P-279) 첫 이관 뒤 DBA가 아래 전역 행 추적 감시 SQL을 한 번 실행한다. 슈퍼유저 연결에서는 서버가 기동 시 자동으로 만든다.

```sh
psql "$DBA_URL" -X -v ON_ERROR_STOP=1 -f packages/db/sql/original-row-tracking.sql
```

DB-15에서 제품 DB 소유자로 기동한 설치판은 처음 한 번 현재 primary의 읽기·쓰기 세대를 등록한다. 세 역할과 비밀번호를 이미 갖춘 설치에도 적용한다. 역할 준비가 끝나면 같은 Owner 세션에서 Database settings의 Refresh를 누르고 SQL 편집기에서 `SELECT 1`과 Table 만들기·행 편집을 확인한다. 제품 연결이 DB 소유자가 아니면 릴리스 가드 소유 DBA가 다음 명령으로 최초 등록한다.

```sh
psql "$DBA_URL" -X -v ON_ERROR_STOP=1 -f packages/db/sql/external-read-resume.sql
```

역할·멤버십·가드 변경과 복원 전에 아래 명령이 성공해야 한다. 여러 앱이 같은 DB를 써도 한 번 실행한다. 클러스터 공용 역할을 쓰는 기본 DB가 여럿이면 해당 DB마다 완료한 뒤에 역할을 바꾼다. DBA는 중지부터 재개까지 작업자를 한 명으로 정한다. 중지 상태는 `work_system_external_read_control` 스키마에 보존하므로 역할·가드를 교체하는 동안 이 스키마를 유지한다.

```sh
psql "$DBA_URL" -X -v ON_ERROR_STOP=1 -f packages/db/sql/external-read-pause.sql
```

중지는 새 SQL 조회와 원본 쓰기를 막고 실행 중인 제한 읽기 연결에 취소를 보낸 뒤 진행 중인 읽기·쓰기 트랜잭션의 종료를 기다린다. 완료 뒤에는 앱을 재시작해도 닫힌 상태다. DBA가 작업을 마치고 역할·가드를 복원하면 같은 `external-read-resume.sql`을 실행한다. 매 요청에서 제품 세션과 실제 제한 연결의 DB·기동 시각·WAL 타임라인·DBA 발급 세대를 대조하고 역할과 가드 정의를 다시 검사한다.

primary 전환이나 PG 재시작 뒤에는 이전 세대로 조회와 원본 쓰기를 할 수 없다. HA 운영자가 이전 primary의 쓰기와 연결을 차단하고 모든 앱의 접속 주소가 새 primary를 향함을 확인한 뒤 새 primary에서 `external-read-resume.sql`을 실행하면 재개된다.

DQ-12의 일반 DDL 읽기 가드는 내장 설치의 릴리스 기동 시 갱신된다. 외부 기본 DB에서는 기존 릴리스 가드로 제품을 계속 기동할 수 있다. 새 읽기 계약을 사용하려면 위 DBA 설치 절차로 현재 판의 `release-guard.sql`을 적용한다. 설치·교체 시 독립 연결을 포함한 기존 DDL과 읽기가 끝난 상태여야 한다. 읽기 시 가드의 실제 함수 정의·이벤트·활성 범위를 확인하며, 이전 판과 미지원 판에서는 조회 콜백을 열지 않는다. 일반 DDL은 조회 종료까지 대기하고 DDL 트랜잭션끼리도 직렬화되므로, 긴 조회의 배치 시간 상한과 취소 처리는 실행 명령에서 관리한다.

서버 환경의 `WORK_SYSTEM_SQL_SANDBOX_PASSWORD`에는 위에서 설정한 sandbox 비밀번호를 넣는다. 기존 사용자 표는 DBA가 읽기·쓰기를 허용할 객체의 권한을 각 역할에 부여한다. `ws_sql_writer`가 새로 만드는 표와 스키마에는 `ws_sql_reader`의 읽기 권한이 자동으로 붙는다. `work_system_internal` 스키마에 대한 권한은 세 역할 모두에 부여하지 않으며, `work_system_ref`에는 `ws_sql_writer`에만 스키마 `USAGE`와 다섯 앵커 표의 `REFERENCES (id)`를 부여한다.

Database settings와 명령 구현은 서버에서 `openDatabase(...).userSql.available()`로 준비 여부를 확인할 수 있다. 비밀번호나 역할이 없거나 역할 권한이 맞지 않으면 기본 RDB의 SQL 실행 및 구조 변경을 사용할 수 없다. 제품 명령은 기존 제품 연결을 사용한다.

### DB-06 참조 앵커 정리 역할

내장 DB에서는 서버 기동 시 `ws_anchor_cleanup` 로그인과 `anchor-cleanup.secret`을 준비한다. DB를 복원할 때 이 파일도 같은 데이터 디렉터리에서 복원한다. `DATABASE_URL`을 쓰는 설치에서는 DBA가 #1497 이관 후 대상 DB에서 아래 명령을 한 번 실행한다. 역할 이름이 이미 있으면 설치 SQL이 중단되므로 해당 역할의 용도를 먼저 확인한다.

```sh
psql "$DBA_URL" -X -v ON_ERROR_STOP=1 --single-transaction -c "SET LOCAL work_system.release = 'dba-install'" -f packages/db/sql/reference-cleanup-role.sql
psql "$DBA_URL" -X -c '\password ws_anchor_cleanup'
```

외부 서버 환경의 `WORK_SYSTEM_ANCHOR_CLEANUP_PASSWORD`에 이 역할의 비밀번호를 설정하고 서버를 재시작한다. 자격이 준비되기 전에도 제품 삭제와 정리 작업 접수는 커밋된다. 서버는 전용 연결 하나로 기동 시점부터 처리 가능한 작업을 차례로 가져온다. 제약 실패는 DB가 다음 시도 시각을 기록하며 다른 작업은 계속 진행한다. 작업이 없거나 연결 오류가 나면 5초 후 다시 확인한다. 종료 때는 새 작업을 받지 않고 진행 중인 호출이 끝난 뒤 풀을 닫는다.

`20261202T1315_anchor_reference_privileges` 이관은 기존 `ws_sql_writer` 역할에 `work_system_ref` 스키마 `USAGE`와 다섯 앵커 표의 `REFERENCES (id)`만 부여한다. 역할을 나중에 준비하는 외부 DB에서는 같은 릴리스의 `packages/db/sql/user-sql-roles.sql`을 사용한다. `ws_sql_writer`에 앵커 표 읽기·쓰기·스키마 `CREATE` 권한을 주거나 `ws_sql_reader`·`ws_sql_sandbox`에 `work_system_ref` 권한을 주면 안 된다.

### DB-05 구성원 뷰와 열람 서명 키

`20261202T0700_members_view` 이관은 예약 스키마 `work_system`과 읽기 전용 `members` 뷰를 만든다. 같은 이름의 사용자 스키마가 있으면 이관이 중단되므로 DBA가 소유권과 데이터를 확인한 뒤 충돌을 해결한다. 이관 시 읽기·쓰기 역할이 이미 있으면 뷰에 USAGE(스키마)와 SELECT를 부여한다. 역할을 나중에 만드는 외부 DB에서는 같은 릴리스의 `packages/db/sql/user-sql-roles.sql`을 사용한다. 두 역할 모두 뷰를 변경할 권한은 없어야 한다.

`20261202T0800_project_views`는 같은 스키마에 `projects`와 `project_members`를 추가한다. 기존 제한 역할에는 이관이 SELECT를 부여한다. 이후 역할을 준비하는 DBA는 갱신된 역할 스크립트를 사용한다. 두 뷰는 명부와 서명 용도를 구분하며 같은 DB 백업에서 키와 세션을 복원한다. `work_system_internal.project_lifecycle`은 이관 뒤의 생성 및 보관 전이 시각을 저장한다. 기존 행에서 알 수 없는 시각은 NULL로 남는다.

`20261202T0815_channels_view`는 읽기 전용 `work_system.channels`와 채널용 서명 검증 뷰를 만든다. 읽기·쓰기 역할의 SELECT는 기존 설치에서 이관이 부여하고 이후 역할을 준비하는 외부 DBA는 같은 릴리스의 역할 스크립트를 사용한다. 채널 생성 시각은 저장된 값을 유지한다. 기존 보관 시각에는 기록이 없어 NULL로 두고, 이후 실제 보관 전이는 같은 트랜잭션에서 `channel_archive_times`에 기록한다.

서명 키와 HMAC 검증용 패드는 이관 시 기본 DB 안에서 한 번 생성해 `work_system_internal.sql_viewer_key`에 보관한다. DB 백업에 이 표를 포함하고 세션·구성원 데이터와 같은 시점으로 복원한다. 비밀을 출력하거나 환경 변수로 옮기는 단계는 없다. 호스트의 인증 세션과 정리된 읽기 연결은 서로 다른 자격을 쓴다. 되돌리기는 전환 전 `previous.json` 쌍을 사용한다.

별도 비로그인 서비스 계정으로 새 단일 내장 PG를 설치하고 기본 RDB 읽기를 인수하는 절차는 [전용 serve 설치와 백업 복구](managed-serve.md)에 있다.

통합 Mac 서버의 일관된 백업에는 DB와 같은 설치 데이터 디렉터리의 `shared-address.json`(설정한 적이 있는 경우) 및 `address-identity.pem`(0600)을 포함한다. 새 주소를 추가하거나 재시작할 때 신원 키를 교체하지 않는다. 키가 다른 복구본은 기존 등록에서 같은 서버로 검증할 수 없다. 앱 업데이트 출처와 접속 등록은 공유 주소 설정과 별도로 유지한다.
