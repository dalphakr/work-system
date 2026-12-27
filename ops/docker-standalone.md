# 서버 Docker 이미지 단독 실행 안내

Work System 서버 Docker 이미지를 Docker Compose 없이 컨테이너 단독으로 실행하는 방법(P-208 ②)을 정리한다. AWS ECS/Fargate처럼 컨테이너만 올리는 서비스나 단일 Docker 호스트에서 바로 쓸 수 있다.

> 공개 컨테이너 저장소(`ghcr.io`, Q-60)에 이미지를 올리기 전에는 저장소 루트의 `Dockerfile`로 직접 빌드해서 사용한다.

## 빠른 시작

### 1. 이미지 빌드

릴리스 버전과 커밋 SHA를 함께 넘기면 기본 제공 플러그인(Markdown, Media, PDF)과 `release.json`이 이미지에 담긴다.

```sh
VERSION="$(node ops/release-version.mjs)"
COMMIT="$(git rev-parse HEAD)"

docker build \
  --build-arg "WORK_SYSTEM_RELEASE_VERSION=${VERSION}" \
  --build-arg "WORK_SYSTEM_RELEASE_COMMIT=${COMMIT}" \
  -t work-system-server:latest \
  .
```

### 2. 단독 실행 (내장 PostgreSQL)

`DATABASE_URL`을 지정하지 않으면 컨테이너 안에서 내장 PostgreSQL 18.7이 함께 기동된다.

```sh
docker volume create work-system-data

docker run -d \
  --name work-system-server \
  --restart unless-stopped \
  -p 127.0.0.1:3000:3000 \
  -v work-system-data:/data \
  -e WORK_SYSTEM_PUBLIC_URL=https://workspace.example.com \
  -e WORK_SYSTEM_TRUSTED_PROXIES=10.0.0.0/16 \
  work-system-server:latest
```

### 3. 단독 실행 (외부 PostgreSQL · AWS RDS)

Structured Data의 SQL 조회와 원본 쓰기(Table 만들기, 행 추가·수정·삭제, 구조 변경, Issue 미리보기, 데이터 PR 병합, `Require review`를 끈 원본 반영, History·Revert)를 쓰려면 DBA가 [SQL 역할 및 행 추적 준비 절차](README.md#기본-rdb의-사용자-sql-역할-p-213-d5)에 따라 `release-guard.sql`, `user-sql-roles.sql`, (비슈퍼유저 DB의 경우) `original-row-tracking.sql`을 적용하고, `ws_sql_sandbox` 암호를 실행 환경의 `WORK_SYSTEM_SQL_SANDBOX_PASSWORD`로 전달한다. 미리보기용 격리 PostgreSQL overlay는 컨테이너 `/tmp` 아래에 첫 미리보기 때 열리고 정상 종료 시 정리된다.

`DATABASE_URL`을 지정하면 내장 PostgreSQL을 띄우지 않고 외부 PostgreSQL(PostgreSQL 18 권장)에 연결한다. **외부 DB를 써도 `/data` 영구 볼륨은 반드시 마운트해야 한다.**

```sh
docker run -d \
  --name work-system-server \
  --restart unless-stopped \
  -p 3000:3000 \
  -v work-system-data:/data \
  -e DATABASE_URL='postgres://work_system:<password>@db.example.internal:5432/work_system?sslmode=require' \
  -e WORK_SYSTEM_SQL_SANDBOX_PASSWORD \
  -e WORK_SYSTEM_PUBLIC_URL=https://workspace.example.com \
  -e WORK_SYSTEM_TRUSTED_PROXIES=10.0.0.0/16 \
  work-system-server:latest
```

### 4. 첫 실행과 소유자 설정 코드 확인

빈 DB로 처음 기동하면 서버가 표준 오류(`stderr`)에 8자리 설정 코드를 출력한다.

```sh
docker logs work-system-server 2>&1 | grep WORK_SYSTEM_SETUP_CODE
```

원격 주소로 접속한 첫 소유자는 데스크톱 앱에서 워크스페이스를 등록할 때 이 `WORK_SYSTEM_SETUP_CODE`를 입력한다. 설정 코드는 프로세스 메모리에만 저장되며 컨테이너를 재시작하면 새로 생성된다.

---

## 환경 변수

| 변수 | 필수 여부 | 기본값 | 설명 |
|---|---|---|---|
| `WORK_SYSTEM_PUBLIC_URL` | HTTPS 운영 시 필수 | 없음 | 외부에서 접속하는 공개 Origin(`https://workspace.example.com`). 자격 증명·쿼리·해시는 넣을 수 없다. 초대/비밀번호 재설정 링크, GitHub App 콜백·웹훅, 리버스 프록시 HTTPS 인식, 메일 발송 활성화에 사용한다. |
| `WORK_SYSTEM_TRUSTED_PROXIES` | 로드 밸런서·비루프백 프록시 뒤에서 필수 | 없음 | 신뢰할 리버스 프록시의 IP 또는 CIDR을 쉼표로 구분해 지정한다(예: `10.0.0.0/16`, `10.0.0.0/8,172.16.0.0/12,fd00::/8`). 미설정 시 루프백(`127.0.0.0/8`, `::1`)만 신뢰한다. `/0` 와일드카드(`0.0.0.0/0`, `::/0`)는 기동 시 거절된다. |
| `WORK_SYSTEM_TRUST_CLOUDFRONT_VIEWER_ADDRESS` | 선택 | 끔 | `"true"`일 때 신뢰 프록시(`WORK_SYSTEM_TRUSTED_PROXIES`)에서 온 요청의 `CloudFront-Viewer-Address` 헤더 IP를 사용자 주소(로그인 시도 제한)로 쓴다. CloudFront → 로드 밸런서 → 서버 구성에서만 켠다. 꺼져 있으면 `X-Forwarded-For` 처리만 한다. |
| `DATABASE_URL` | 선택 | 없음(내장 PG 18.7) | 외부 PostgreSQL 접속 문자열(예: RDS `postgres://user:pass@host:5432/db?sslmode=require`). |
| `WORK_SYSTEM_DATA_DIR` | 선택 | `/data` (이미지 기본) | 서버 영속 데이터와 비밀 키 디렉터리. 코드 기본값은 `~/.work-system`이지만 Docker 이미지는 `/data`로 설정한다. |
| `HOST` | 선택 | `0.0.0.0` (이미지 기본) | HTTP/WebSocket 리스닝 주소. 코드 기본값은 `127.0.0.1`이지만 Docker 이미지는 `0.0.0.0`으로 설정한다. |
| `PORT` | 선택 | `3000` | HTTP/WebSocket 단일 리스닝 포트(`0`~`65535`). |
| `SMTP_URL` | 선택 | 없음 | 초대·비밀번호 재설정 메일 발송용 SMTP 접속 URL(예: `smtps://user:pass@email-smtp.ap-northeast-2.amazonaws.com:465`). |
| `SMTP_FROM` | 선택 | 없음 | 메일 발신자 주소. `SMTP_URL`, `SMTP_FROM`, `WORK_SYSTEM_PUBLIC_URL` 셋 모두 설정해야 메일 발송이 활성화된다. |
| `WORK_SYSTEM_DESKTOP_DOWNLOAD_URL` | Optional | [Official GitHub download](https://github.com/dalphakr/work-system/releases/latest/download/Work-System-macOS-arm64.dmg) | External HTTPS URL without embedded credentials for the **Download for macOS** button on the workspace welcome page. It only affects this link. |
| `WORK_SYSTEM_RELEASE_FILE` | 선택 | `/app/apps/server/dist/release.json` | 서버 버전·빌드·`minClientVersion` 메타데이터 JSON 경로. |
| `WORK_SYSTEM_SERVER_CODEX_PATH` | 선택 | `PATH`의 `codex` | 공용 ChatGPT 구독용 서버 `codex` 실행 파일 절대 경로. Docker 이미지에는 `@openai/codex`가 기본 설치되어 있다. |
| `TMPDIR` | 선택 | OS 기본값 | 서버 Codex 등 하위 프로세스에 전달하는 임시 디렉터리. |
| `NODE_ENV` | 선택 | `production` (이미지 기본) | Node 실행 환경. |
| `WORK_SYSTEM_BROWSER_CLIENT` | 선택 (개발 전용) | 미설정 | `"1"`일 때만 브라우저용 정적 웹 클라이언트를 서빙한다. 운영에서는 설정하지 않는다(02 A-59). |
| `WORK_SYSTEM_PLUGIN_OCI` | 단독 실행 미사용 | 없음 | 리눅스 OCI 런타임 실행 파일 절대 경로. 단독 컨테이너에서는 미설정 상태다. |
| `WORK_SYSTEM_PLUGIN_IMAGE` | 단독 실행 미사용 | 없음 | 다이제스트 고정(`@sha256:...`) 플러그인 실행 컨테이너 이미지. 단독 컨테이너에서는 미설정 상태다. |
| `WORK_SYSTEM_PLUGIN_OCI_NETWORK` | 단독 실행 미사용 | 없음 | 호스트·링크로컬을 차단한 OCI 네트워크 이름(P-153). 단독 컨테이너에서는 미설정 상태다. |
| `WORK_SYSTEM_PLUGIN_ALLOW_LOCAL_NETWORK` | 단독 실행 미사용 | 미설정 | `"1"`이면 서버 실행 플러그인을 호스트·링크로컬 차단 없이 실행한다(07 PX-03, P-153). 리눅스에서는 `WORK_SYSTEM_PLUGIN_OCI_NETWORK`가 있어도 쓰지 않고 OCI 런타임의 기본 네트워크로 실행하며, macOS에서는 루프백 차단을 뺀다. 플러그인이 호스트의 다른 서비스와 클라우드 메타데이터 주소에 닿으므로 운영자가 위험을 알고 켤 때만 쓴다. 켜져 있으면 기동 로그에 경고를 남긴다. |

---

## 포트

- **`3000/tcp`** (`PORT`로 변경 가능): 서버의 모든 트래픽을 단일 TCP 포트로 처리한다.
  - 명령 API: `POST /api/commands/:name`
  - 실시간 이벤트 WebSocket: `GET /ws`, `GET /api/events`
  - MCP 엔드포인트: `POST /mcp`
  - 상태 확인: `GET /healthz`
  - `GET /` serves the workspace welcome page.
  - GitHub·OAuth 콜백 및 웹훅: `/github/webhook`, `/github/callback`, `/plugins/oauth/callback`
- 내장 PostgreSQL을 쓸 때는 컨테이너 내부 `127.0.0.1`의 임시 포트 1개만 추가로 사용하며 외부에 노출하지 않는다.

---

## 데이터 볼륨

컨테이너는 비루트 사용자 `node`(UID `1000`, GID `1000`)로 실행되므로 마운트한 볼륨은 `node` 사용자가 읽고 쓸 수 있어야 한다.

### `/data` (`WORK_SYSTEM_DATA_DIR`)

| 항목 | 내장 PG (`DATABASE_URL` 없음) | 외부 PG · RDS (`DATABASE_URL` 있음) | 설명 |
|---|---|---|---|
| `auth.secret` | 필수 보존 | **필수 보존** | 세션 쿠키 서명, 초대 토큰 HMAC, 공용 모델·GitHub 비밀·웹훅 키 암호화 키. 유실되거나 바뀌면 기존 세션과 암호화된 비밀이 모두 깨진다. |
| `plugins.secret`, `plugin-views.secret`, `plugin-download.secret` | 필수 보존 | **필수 보존** | 플러그인 비밀·화면 토큰·패키지 다운로드 서명 키. |
| `server-codex/` | 필수 보존 | **필수 보존** | 공용 ChatGPT 구독의 `CODEX_HOME` 자격 증명. |
| `anchor-cleanup.secret` | 필수 보존 | DBA가 서버 환경에 설정 | DB-06 전용 정리 역할의 비밀번호. [외부 DB 준비 절차](README.md#db-06-참조-앵커-정리-역할) |
| `postgres/`, `postgres.secret` | 필수 보존 | 생성되지 않음 | 내장 PostgreSQL 18.7 데이터 클러스터와 비밀번호. |

- **외부 PostgreSQL·RDS를 쓸 때**: 글, 스레드, 첨부 파일, 프로필 사진, 플러그인 패키지 본문은 모두 PostgreSQL 테이블에 저장되지만, 위 비밀 키 파일과 `server-codex/`가 `/data`에 저장되므로 EFS·EBS·영구 Docker 볼륨 등을 `/data`에 반드시 마운트해야 한다.
- **내장 PostgreSQL을 쓸 때**: `postgres/`가 파일 잠금과 로컬 디스크 특성을 타므로 네트워크 파일시스템(NFS/EFS) 대신 로컬 영구 볼륨(Docker 볼륨, EBS)을 사용한다.

---

## Mac client updates

The regular Mac client checks the signed [desktop-update.json](https://github.com/dalphakr/work-system/releases/latest/download/desktop-update.json) and downloads its installer directly from GitHub Releases. The workspace server still reports `minClientVersion` through `server.getInfo`. The container needs no installer volume. When upgrading, remove any old installer mount from the container configuration and leave its files intact.

If a client still looks for updates on the workspace server, [install the latest Mac client](https://github.com/dalphakr/work-system/releases/latest/download/Work-System-macOS-arm64.dmg) manually once. Future updates use GitHub even when the welcome page has a custom link.

---

## 상태 확인 주소 (`/healthz`)

- **경로**: `GET /healthz`
- **정상 응답**: HTTP `200`, 본문 `{"ok":true}`
- 이미지에 내장된 Docker `HEALTHCHECK` 기본값은 `interval=30s`, `timeout=5s`, `start-period=60s`, `retries=3`이다.
- **ALB / ECS Target Group 권장 설정**:
  - Health check path: `/healthz`
  - Healthy HTTP code: `200`
  - Interval: `30s`, Timeout: `5s`, Healthy threshold: `2`, Unhealthy threshold: `3`
  - ECS `healthCheckGracePeriodSeconds`: `60` 이상(첫 기동 시 DB 초기화/이관과 기본 플러그인 검증 시간 확보)

---

## 로드 밸런서 설정 (ALB 등)

1. **HTTPS 종료**: 로드 밸런서(예: AWS ALB + ACM 인증서)에서 TLS 443을 종료하고 대상 그룹의 컨테이너 HTTP `3000`으로 전달한다. 서버 컨테이너에는 반드시 `WORK_SYSTEM_PUBLIC_URL=https://<공개 도메인>`을 지정한다.
2. **신뢰 프록시 설정 (`WORK_SYSTEM_TRUSTED_PROXIES`)**:
   - ALB 같은 비루프백 프록시는 VPC 사설 IP로 컨테이너에 접속한다. `WORK_SYSTEM_TRUSTED_PROXIES`에 로드 밸런서가 위치하는 서브넷 또는 VPC CIDR(예: `10.0.0.0/16`)을 지정해야 서버가 `WORK_SYSTEM_PUBLIC_URL`의 HTTPS Origin과 `X-Forwarded-For` 클라이언트 주소를 신뢰한다.
   - `WORK_SYSTEM_TRUSTED_PROXIES`를 비워 두면 루프백(`127.0.0.0/8`, `::1`)만 신뢰하므로 비루프백 로드 밸런서 뒤에서 `POST /api/commands/*`와 `/ws`가 `403 Origin mismatch`로 거절된다.
   - 로드 밸런서는 원래 `Host` 헤더를 유지하거나(ALB 기본값) `X-Forwarded-Host`에 공개 호스트를 전달하고, `X-Forwarded-For`의 **맨 오른쪽**에 실제 클라이언트 IP를 덧붙여야 한다(ALB 기본값).
   - 보안 동작: 신뢰 범위 밖의 피어가 보낸 `X-Forwarded-Host`·`X-Forwarded-For`는 무시한다. 신뢰 프록시에서 온 요청이라도 `WORK_SYSTEM_PUBLIC_URL`과 다른 호스트는 HTTPS Origin으로 채택하지 않으며, `X-Forwarded-For`는 오른쪽에서 왼쪽으로 신뢰 프록시 홉만 건너뛰고 첫 비신뢰 주소를 취하므로 클라이언트가 앞쪽에 위조 IP를 넣어도 무시된다.
3. **WebSocket**:
   - `/ws`와 `/api/events`의 HTTP/1.1 `Upgrade: websocket` 요청을 그대로 통과시켜야 한다(AWS ALB는 기본 지원).
4. **Idle timeout**:
   - 실시간 WebSocket 연결이 유휴 상태에서 자주 끊기지 않도록 로드 밸런서의 idle timeout을 넉넉하게 올린다(예: AWS ALB 기본값 `60s` → `300s`~`3600s` 권장). 연결이 끊겨도 클라이언트는 마지막 이벤트 커서(`after`)로 자동 재연결한다.
5. **인스턴스 수**:
   - 내장 PostgreSQL은 단일 컨테이너만 실행한다.
   - 외부 PostgreSQL을 쓰더라도 단독 배포는 단일 태스크/컨테이너 실행을 기준으로 한다(설정 코드와 로그인 시도 제한이 프로세스 메모리에 있고, 기동 시 스키마 이관이 실행된다).

---

## 서버 실행 플러그인 제한

단독 Docker 컨테이너 실행 형태(P-208 ②)에서는 **서버에서 실행하도록 고른 플러그인(`Run on: Workspace server`)을 사용할 수 없다.**

### 이유

- Work System의 서버 실행 플러그인은 구성원이 추가한 임의 코드를 실행하므로 OS 수준 격리가 필수다(07 PX-03, P-153).
- 리눅스에서는 호스트의 OCI 런타임(`WORK_SYSTEM_PLUGIN_OCI`, 예: `docker`/`podman`), 다이제스트로 고정한 이미지(`WORK_SYSTEM_PLUGIN_IMAGE`), 그리고 호스트와 링크로컬(클라우드 메타데이터 `169.254.169.254` 등) 접근을 차단한 전용 네트워크(`WORK_SYSTEM_PLUGIN_OCI_NETWORK`)가 모두 필요하다. 운영자가 `WORK_SYSTEM_PLUGIN_ALLOW_LOCAL_NETWORK=1`로 차단을 끄면 차단 네트워크 없이 실행하지만, OCI 런타임과 이미지는 그대로 필요하다.
- Fargate처럼 컨테이너만 올리는 단독 실행 환경에는 호스트 OCI 데몬과 차단 네트워크가 없다.

### 동작

- 서버는 기동 시 실행 환경을 한 번 판정하고, OCI 격리 런타임이 없으면 로그에 비활성화 이유를 남긴다.
- `POST /api/commands/server.getInfo`와 `POST /api/commands/plugin.list` 응답에 선택 필드 `serverPlugins: { available: false, reason: "..." }`가 실린다.
- 서버 실행(`runOn: "server"`) 플러그인의 설치(`plugin.add`), 시작/도구 호출(`plugin.open`, `plugin.callTool`, `plugin.readResource`, `plugin.callRunTool`), 재시작(`plugin.restart`), 업데이트 스테이징(`plugin.checkForUpdates`)은 오류 코드 `plugin_unavailable`(HTTP `503`)와 사람이 읽을 이유로 즉시 거절된다.
- **정상 동작하는 기능**:
  - 기본 제공 플러그인(Markdown, Media, PDF)
  - 화면만 있는 패키지(`runOn: null`)
  - 각 구성원의 컴퓨터에서 실행하는 플러그인(`Run on: Each member's computer`, `runOn: "device"`)
  - 원격 MCP 서버(`source: "remote"`)
  - 대화, Issue, PR, GitHub 연동, 첨부 파일, 검색, 공용 모델 등 그 밖의 모든 기능
- 서버 실행 플러그인이 필요하면 EC2 한 대와 공식 Docker Compose(차단 네트워크 포함)를 쓰는 배포 형태(P-208 ①)를 사용한다.

---

## 새 버전 적용과 백업

### 백업

**`auth.secret`을 포함한 `/data` 볼륨과 PostgreSQL 데이터베이스는 반드시 같은 시점의 쌍으로 백업한다.**

- **내장 PostgreSQL 사용 시**:
  1. 데이터 정합성을 위해 서버를 정상 종료한다(`SIGTERM`으로 내장 PG까지 정리됨).
     ```sh
     docker stop -t 20 work-system-server
     ```
  2. `/data` 볼륨 전체(`postgres/`, `*.secret`, `server-codex/`)를 아카이브하거나 EBS 스냅샷으로 백업한다.
     ```sh
     docker run --rm \
       -v work-system-data:/data:ro \
       -v "$PWD/backups:/backup" \
       node:22-bookworm-slim \
       flock -n /data tar -czf "/backup/work-system-data-$(date +%Y%m%d-%H%M%S).tar.gz" -C /data .
     ```
- **외부 PostgreSQL · RDS 사용 시**:
  1. RDS 스냅샷을 생성하거나 `pg_dump --format=custom`으로 DB를 백업한다.
  2. 같은 시점에 `/data` 볼륨(`auth.secret`, `plugins.secret`, `plugin-views.secret`, `plugin-download.secret`, `server-codex/`)을 백업한다(EFS Backup / EBS 스냅샷 / `tar`).

### 새 버전 적용

1. 위 절차로 DB와 `/data` 볼륨의 백업을 먼저 확보한다.
2. 새 버전 이미지를 빌드하거나 받는다(`work-system-server:<새 버전>`).
3. 기존 컨테이너를 정상 종료한 뒤 제거한다.
   ```sh
   docker stop -t 20 work-system-server
   docker rm work-system-server
   ```
4. 같은 `/data` 볼륨과 환경 변수(`DATABASE_URL`, `WORK_SYSTEM_PUBLIC_URL`, `WORK_SYSTEM_TRUSTED_PROXIES` 등)로 새 이미지를 시작한다.
   - 서버는 기동 시 `openDatabase()`에서 스키마 차이를 계산해 안전한 추가 이관을 자동 적용하고, 파괴적 변경(`DROP`/`TRUNCATE`/`ALTER TYPE`)은 거부한다.
   - 기본 제공 플러그인(Markdown, Media, PDF)은 새 이미지에 포함된 릴리스로 자동 갱신된다.
5. 상태 확인과 릴리스 버전을 검증한다.
   ```sh
   curl -fsS http://127.0.0.1:3000/healthz
   curl -fsS -X POST -H 'content-type: application/json' -d '{}' \
     http://127.0.0.1:3000/api/commands/server.getInfo
   ```

### 이전 버전으로 되돌리기

새 버전이 DB에 테이블이나 열을 추가한 경우 이전 버전 서버는 파괴적 스키마 변경 보호 때문에 새 DB를 그대로 열 수 없다. 되돌려야 할 때는 컨테이너를 정지한 뒤 **전환 전에 백업해 둔 DB와 `/data` 볼륨 쌍을 복원**하고 이전 버전 이미지를 다시 시작한다.

### 내장 PostgreSQL의 제한 SQL

릴리스 이미지의 기본 명령은 node 사용자로 시작한다. 런처는 로컬 ext4, XFS, Btrfs 볼륨의 `/data` 디렉터리에 배타적 flock을 잡고, 이미지의 카탈로그와 빌드, 서버 자식과 실제 postmaster, 단일 워크스페이스, 제한 역할과 DDL 가드를 대조한다. 첫 Owner가 생기면 같은 기동에서 검사를 진행한다. 행 미리보기용 보조 PostgreSQL은 컨테이너 임시 디렉터리에서 시작한다. 원본 반영에는 현재 구성원의 RDB 권한과 검토 설정이 적용된다.

백업·복원·독립 관리 작업은 컨테이너가 정상 종료된 뒤 같은 디렉터리의 배타적 flock을 잡은 동안 수행한다. 잠금을 얻을 수 없으면 작업을 중단한다. 재기동은 새로 검증한 세대를 사용한다. 외부 DATABASE_URL, EFS/NFS와 다중 호스트의 제한 SQL에는 별도의 유지보수 통제가 필요하다.

내장 PostgreSQL이 같은 클러스터에서 실행 중이면 런처가 기동을 중단한다. 강제 종료 뒤에는 볼륨 잠금을 획득하고 PostgreSQL이 종료된 것을 확인한 뒤 서버가 남은 `postmaster.pid`를 정리한다.

이 경로로 처음 올리기 전에 이전 이미지와 정지한 원본 볼륨 사본을 함께 보관한다. 가드 설치 전 이미지로 되돌릴 때는 그 이미지와 전환 전 사본을 짝으로 사용한다.
