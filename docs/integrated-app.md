# 서버와 클라이언트 통합본 설계안

기준 커밋: `931536e0529c` (`origin/main`, 2026-12-02)

이 문서는 Work System의 **서버와 클라이언트 통합본(이하 통합본)** 설계안이다(P-156 ⑨, P-209). 이 문서는 설계 검토와 의사결정을 위한 것이며, 구현은 포함하지 않는다.

## 범위와 근거

- **최종 산출물 방향**: Work System은 서버 전용(Docker), 클라이언트 전용(macOS 앱), 서버+클라이언트 통합본(macOS 앱) 세 가지로 배포하며, 통합본은 설치 한 번으로 끝나는 완성형 앱이어야 한다(`docs/개괄.md`, `docs/상세 기획/01. 워크스페이스.md`).
- **v0.1 범위 (P-156 ⑨, P-209, Q-60)**:
  1. 앱을 처음 실행하면 내장 서버와 내장 PostgreSQL이 자동으로 뜨고 이 기기의 앱에 자동 등록되어, 서버 주소 입력 없이 소유자 만들기 화면에서 시작한다(`02 A-11`).
  2. 같은 네트워크(LAN)의 다른 컴퓨터가 초대 링크로 접속한다(P-209 ①).
  3. 인터넷에서의 접속은 소유자가 직접 마련한 공개 주소(도메인·리버스 프록시·외부 터널)를 설정에 입력해 쓴다(P-209 ②).
  4. 새 버전은 Work System의 공개 배포 주소(GitHub Releases, 공개 전에는 빌드 설정 주소 — Q-60)에서 받아 적용 전 데이터를 백업하고 자동 적용한다(P-209 ③, `02 R-01`~`R-10`).
  5. 공개 주소를 한 곳에서 바꾸는 구조를 먼저 만들어, 추후 내장 터널을 붙일 자리를 둔다(P-209 ④, 보고함 `Gemini · 통합본 내장 터널 조사.md`).
- **대상 플랫폼**: macOS Apple Silicon(`arm64`), macOS 15.0 이상(`apps/desktop/src-tauri/tauri.conf.json`, `02 R-10`).

---

## 1. 앱에 서버와 PostgreSQL을 넣는 방식

근거: `docs/architecture.md`(실행 단위·실행 규약), `docs/개괄.md`, `02 R-01`·`R-10`, `07 PX-03`, `08 DB-03`, P-150, P-155, P-209.

### 1.1 서버 패키징 방식 선택지 비교

| 선택지 | 구성 | 장점 | 단점 |
|---|---|---|---|
| **A. `esbuild` 단일 번들 + 최소 외부 런타임 (추천)** | `apps/server/src/start.ts`를 `esbuild`로 `server.mjs` 1개로 번들. 네이티브·동적 로딩 패키지(`@napi-rs/image`, `embedded-postgres`, `drizzle-kit`)와 `ops/build-server-release.mjs` 산출물(`included-plugins/`, `release.json`)만 함께 포함 | 기존 `apps/desktop/scripts/prepare.mjs`의 `local.mjs`·`host.mjs`와 동일한 패턴. `tsx`·`@esbuild/darwin-arm64`(10.10 MiB) 및 수천 개의 `node_modules` 소형 파일 제거 → 서명·공증·압축 속도 및 크기 유리 | `drizzle-kit/api`와 네이티브 애드온의 `import.meta.url` 기준 경로(`catalogDirectory`, `release.json`)를 번들 레이아웃에 맞춰 명시적으로 지정해야 함(`WORK_SYSTEM_RELEASE_FILE`, 카탈로그 경로 옵션) |
| **B. `Dockerfile` 방식 (TS 원문 + `tsx` + `--prod node_modules`)** | `apps/server`, `packages/*` TS 원문과 프로덕션 `node_modules`, `tsx`를 번들에 복사 | 서버 실행 코드 변경이 거의 없음 | `tsx`(0.39 MiB)와 `@esbuild/darwin-arm64`(10.10 MiB, 추가 Mach-O 서명 대상)가 들어가고, 수천 개의 파일이 앱 번들에 포함돼 공증·DMG 복사·`renamex_np` 스테이징이 느려짐 |
| **C. Node SEA(Single Executable Application) 별도 서버 바이너리** | 서버 전용 Node 실행 파일 별도 생성 | 서버 단독 실행 형태 | 이미 `work-system-node`가 앱에 들어 있어 약 105.5 MiB(압축 39.3 MiB)의 Node 런타임이 이중 포함됨 |

**추천**: **선택지 A**. `apps/desktop/scripts/bundle-host.mjs`와 동일한 `esbuild` 파이프라인(`target: "node22.18"`, `format: "esm"`, `platform: "node"`, `createRequire` 배너)으로 `server.mjs`를 만든다. 참고로 `drizzle-kit@0.31.11`의 `api.mjs`(2,946,338 B)는 Node 내장 모듈과 `drizzle-orm`만 참조하고 `esbuild`/`tsx`를 쓰지 않으므로, 구현 단계에서 `drizzle-kit/api`를 `server.mjs`에 직접 인라인 번들해 CLI용 `bin.cjs`(3.69 MiB)와 CJS 사본(`api.js` 2.96 MiB)을 추가로 줄일 수 있다.

### 1.2 Node 런타임 공유

현재 클라이언트 전용 앱은 이미 `Contents/MacOS/work-system-node` (`node` v22.18.0, `apps/desktop/src-tauri/bundle.json:6-8`)를 sidecar로 포함한다.

| 선택지 | 설명 | 추가 DMG 크기 |
|---|---|---|
| **A. 기존 `work-system-node` 1개 공용 (추천)** | `host.mjs`, `local.mjs`, `updates/worker.mjs`와 동일한 `work-system-node`로 `server.mjs`를 실행 | **0 B** |
| **B. 서버용 Node 바이너리 별도 번들** | `work-system-server-node` 별도 포함 | 약 +39.28 MiB (비압축 105.51 MiB) |

**추천**: **선택지 A**. 서버 실행 플러그인(`07 PX-03`, `packages/plugin-runtime/src/sandbox.ts:132-152`)은 macOS에서 `/usr/bin/sandbox-exec`로 `process.execPath`를 호출하므로, `server.mjs`를 `work-system-node`로 실행하면 별도 시스템 Node 설치 없이 서버 실행 플러그인도 동작한다. 단, `sandbox-exec` 프로파일이 `.app/Contents/MacOS/work-system-node` 실행·읽기를 허용하는지 단계 1에서 확인한다.

공용 ChatGPT 구독용 `codex` 바이너리는 P-155에 따라 12월 5일 뒤 Sign in with ChatGPT 전환을 시험할 예정이고, macOS에서는 사용자가 설치한 ChatGPT 앱(`/Applications/ChatGPT.app/.../codex`)이나 `PATH`를 자동 탐색하므로(`apps/server/src/modules/account/server-codex/rpc.ts:24-45`), 통합본 DMG에는 묶지 않는다.

### 1.3 내장 PostgreSQL 바이너리 (`@embedded-postgres/darwin-arm64@18.7.0-beta.19`)

설치된 `@embedded-postgres/darwin-arm64@18.7.0-beta.19`를 실측한 결과 세 가지 핵심 사실이 확인됐다.

1. **중복 `.dylib` 17개(178.53 MiB)**: `native/pg-symlinks.json`이 빈 배열(`[]`)이어서 버전별 공유 라이브러리(`libicudata.dylib`·`.77.dylib`·`.77.1.dylib` 각 62.8 MiB 등 17개 파일)가 심볼릭 링크가 아닌 **중복 일반 파일**로 풀려 있다.
2. **전부 Universal(x86_64 + arm64) 바이너리**: 고유 Mach-O 파일 112개(`bin/{postgres,initdb,pg_ctl}` 3개 + `lib/*.dylib`·`lib/postgresql/*.so` 109개)가 모두 Universal 바이너리이며 EnterpriseDB Corporation(`26QKX55P9K`) 서명이 붙어 있다.
3. **`@loader_path/../lib` RPATH 내장**: `otool -l`로 확인한 결과 `bin/postgres`와 `bin/initdb`의 `LC_RPATH`가 `@loader_path/../lib`이고 모든 비시스템 의존성이 `@rpath/*.dylib`로 링크되어 있다. 따라서 Hardened Runtime이 `DYLD_LIBRARY_PATH`를 제거해도 상대 경로로 라이브러리를 정상 로드한다.

| 선택지 | 비압축 크기 | UDZO DMG 크기 | 서명·공증 및 장단점 |
|---|---|---|---|
| **A. 원형 그대로 번들** | 322.34 MiB (337,993,398 B) | 130.55 MiB (136,886,565 B) | 중복 dylib 178.53 MiB와 불필요한 x86_64 슬라이스가 그대로 들어가 DMG가 218 MB 이상으로 비대해짐 |
| **B. `native/lib` 중복 `.dylib` 심볼릭 링크화 + Universal 유지** | 143.66 MiB (150,637,927 B) | 58.45 MiB (61,285,627 B) | EnterpriseDB 원본 서명을 보존할 수 있으나, 불필요한 x86_64 슬라이스(~28 MiB DMG)가 남고 앱 번들 내 서명 팀 ID가 혼재됨 |
| **C. `native/lib` 심볼릭 링크화 + `lipo -thin arm64` + Work System Developer ID 재서명 (추천)** | **72.24 MiB (75,746,663 B)** | **30.09 MiB (31,551,422 B)** | Apple Silicon 전용(`02 R-10`)에 맞춰 DMG 크기 약 100 MiB 절감. 모든 실행 코드가 단일 Developer ID 팀으로 일관 서명됨 |

**추천**: **선택지 C**. 빌드 스크립트에서 `native/lib/`의 동일 해시 `.dylib`를 가장 긴 버전 파일(예: `libicudata.77.1.dylib`)을 가리키는 상대 심볼릭 링크로 교체하고, 고유 Universal Mach-O 112개에 `/usr/bin/lipo -thin arm64`를 적용한 뒤 Work System의 Developer ID로 재서명한다. (`packages/db/src/connection.ts:197-209`의 `EmbeddedPostgres`는 `autoRehydrateSymlinks: true`이지만 `pg-symlinks.json`이 비어 있고 이미 상대 심볼릭 링크가 존재하므로 그대로 동작한다. 단, 번들이 읽기 전용 `/Applications`에 놓이므로 통합본에서는 `autoRehydrateSymlinks: false`로 명시한다.)

### 1.4 번들 배치와 서명·공증 대상

현재 `apps/desktop/scripts/developer-id.mjs:129-165`의 `signForDistribution()`은 `Contents/MacOS`, `Contents/Frameworks`, `Contents/XPCServices`만 서명한다. 통합본에서 추가되는 실행 코드는 다음과 같다.

| 대상 | 파일 수 | 현재 상태 | 서명 요구사항 |
|---|---|---|---|
| `pg/native/lib/**/*.dylib`, `lib/postgresql/*.so` | 고유 109개 (심볼릭 링크 17개 제외) | Universal, EnterpriseDB 서명 | `lipo -thin arm64` 후 `--force --options runtime --timestamp` (Work System Developer ID) |
| `pg/native/bin/{postgres,initdb,pg_ctl}` | 3개 | Universal, EnterpriseDB 서명 | `lipo -thin arm64` 후 `--force --options runtime --timestamp` (`Node.entitlements` 불필요) |
| `@napi-rs/image-darwin-arm64/image.darwin-arm64.node` | 1개 (15.47 MiB) | thin arm64, **adhoc 서명** | `--force --options runtime --timestamp` (Work System Developer ID). `otool -L` 확인 결과 시스템 프레임워크만 링크하며, **같은 Developer ID로 서명해야** `work-system-node`가 Hardened Runtime 라이브러리 검증을 끄지 않고(`developer-id.h:12`의 `!(entitlement["com.apple.security.cs.disable-library-validation"] exists)` 유지!) `.node`를 `dlopen`할 수 있다 |
| `Contents/MacOS/work-system-node` | 1개 | 기존과 동일 | `--options runtime --timestamp --entitlements Node.entitlements` |
| `Contents/XPCServices/WorkSystemCredentials.xpc` | 1개 | 통합본 전용 ID로 빌드 (7절) | `--options runtime --timestamp` |
| 최상위 `.app` 번들 | 1개 | — | 안쪽 바이너리를 모두 서명한 뒤 마지막에 서명, `codesign --verify --deep --strict` + `notarytool` + `stapler` + `spctl` |

**번들 내 디렉터리 배치 주의**: macOS 번들 구조 규약상 `Contents/Resources/` 아래에 Mach-O 바이너리가 들어 있으면 Apple 공증(`notarytool`)이나 `codesign` 엄격 검증에서 "unsealed contents / nested code in Resources" 오류가 날 수 있다. 따라서 실행 바이너리와 공유 라이브러리는 **`Contents/Frameworks/work-system-server/`** (또는 `Contents/Helpers/work-system-server/`) 아래에 `pg/bin`, `pg/lib`, `native/image.darwin-arm64.node`로 두고, 비실행 데이터(`server.mjs`, `included-plugins/`, `release.json`, `pg/share`)는 `Contents/Resources/runtime/server/`에 두는 구성을 기본으로 하되, `postgres`가 `bin/` 기준 `../share/postgresql`을 찾는 동작(`initdb -L` 또는 `Contents/Frameworks/work-system-server/pg/{bin,lib,share}` 일체 배치)을 단계 1 PoC에서 실제 공증(`notarytool submit`)으로 확정한다.

### 1.5 설치본 크기 실측 방법과 예상치

**측정 기준과 방법 (커밋 `931536e0`, macOS Apple Silicon)**:
1. 기준선(클라이언트 전용 DMG): `931536e0:docs/status.md:11` 기록 — Developer ID 서명·공증 완료된 `0.1.1030`(`278d58ba2d65`) Apple Silicon DMG = **`60,074,689` 바이트 (57.29 MiB / 60.07 MB)**.
2. `ops/build-server-release.mjs`: 실제로 `pnpm --filter @work-system/server exec tsx ../../ops/build-server-release.mjs --version 0.1.1236 --commit 931536e0529ca5d1e82f3ca22b951d72cd128932`를 실행해 `apps/server/dist/`를 생성하고 바이트를 측정.
3. 서버 번들: `esbuild`로 `apps/server/src/start.ts`를 ESM 번들(`@napi-rs/image`, `embedded-postgres`, `@embedded-postgres/darwin-arm64`, `drizzle-kit`, `drizzle-kit/api`, `esbuild` external)해 측정.
4. DMG 압축 크기: `apps/desktop/scripts/build-release.mjs:109`와 동일한 `/usr/bin/hdiutil create -fs APFS -format UDZO`로 각 구성요소와 합산 페이로드를 실제 DMG로 압축해 바이트를 측정.

| 구성요소 | 비압축 크기 (바이트 / MiB) | APFS UDZO DMG 크기 (바이트 / MiB) | 비고 |
|---|---|---|---|
| **기준선: 클라이언트 전용 DMG (`0.1.1030`)** | — | **60,074,689 B (57.29 MiB)** | `931536e0:docs/status.md:11` 실측 (`work-system-node` 포함) |
| *(참고)* `work-system-node` (Node v22.18.0) | 110,635,104 B (105.51 MiB) | 41,183,615 B (39.28 MiB) | 클라이언트 앱에 이미 포함 → **추가분 0 B** |
| `ops/build-server-release.mjs` 산출물 (`included-plugins/` + `release.json`) | 22,408,432 B (21.37 MiB) | 9,921,745 B (9.46 MiB) | `markdown/` 8.37 MiB (4파일), `media/` 0.03 MiB (3파일), `pdf/` 12.96 MiB (15파일), `index.json` 332 B, `release.json` 46 B |
| `@napi-rs/image-darwin-arm64@1.16.0` | 16,223,625 B (15.47 MiB) | 7,088,592 B (6.76 MiB) | `image.darwin-arm64.node` 16,222,608 B (+ JS 래퍼 78,092 B) |
| `esbuild` `server.mjs` | 7,473,960 B (7.13 MiB) | 1,958,541 B (1.87 MiB) | `apps/server/src/start.ts` + 워크스페이스 패키지 번들 |
| `drizzle-kit@0.31.11` (external 기준) | 10,279,973 B (9.80 MiB) | 2,237,573 B (2.13 MiB) | `api.mjs`만 인라인/추출 시 추가 절감 가능 |
| `embedded-postgres@18.7.0-beta.19` JS 래퍼 | 127,647 B (0.12 MiB) | *(합산에 포함)* | — |
| `@embedded-postgres/darwin-arm64` — **안 C (중복 제거 + `lipo arm64`, 추천)** | **75,746,663 B (72.24 MiB)** | **31,551,422 B (30.09 MiB)** | 고유 Mach-O 112개 arm64 슬림화 |
| `@embedded-postgres/darwin-arm64` — 안 B (중복 제거만, Universal) | 150,637,927 B (143.66 MiB) | 61,285,627 B (58.45 MiB) | — |
| `@embedded-postgres/darwin-arm64` — 안 A (원형 그대로) | 337,993,398 B (322.34 MiB) | 136,886,565 B (130.55 MiB) | `native/lib` 중복 17파일 178.53 MiB 포함 |
| **합산 서버 추가 페이로드 (안 C, 단일 UDZO DMG 실측)** | **132,260,300 B (126.13 MiB)** | **52,753,991 B (50.31 MiB)** | PG C + plugins + napi-image + server.mjs + drizzle-kit + ep-js |
| **합산 서버 추가 페이로드 (안 B, 단일 UDZO DMG 실측)** | 207,151,564 B (197.56 MiB) | 82,385,186 B (78.57 MiB) | PG B + 동일 나머지 |

- **통합본 DMG 예상 크기**:
  - **추천안(안 C)**: 기존 60.07 MB (57.29 MiB) + 서버 추가분 52.75 MB (50.31 MiB) ≈ **약 113 MB (약 108 MiB)** (서명 메타데이터·APFS 오버헤드 가감 ±2~3 MB).
  - Universal 유지안(안 B): 약 142 MB (약 136 MiB).
  - 원형 그대로(안 A): 약 218 MB (약 208 MiB — 기준 60.07 MB + PG A 136.89 MB + 기타 서버 페이로드 약 21.2 MB).
  - 어느 쪽이든 현재 자동 갱신 매니페스트 상한(`apps/desktop/native/updates/manifest.mjs:6`, `maxSize = 512 MiB`) 안에 여유 있게 들어온다.
- **실제 구현 후 크기 측정 절차**: 통합본 `build-release.mjs`가 DMG를 만든 직후 `stat -f%z <dmg>`와 `.app/Contents/` 하위 디렉터리별 `du -sk`를 출력해 릴리스 기록에 남긴다.

---

## 2. 데이터 경로와 클라이언트 전용 앱 데이터와의 분리

근거: `docs/architecture.md`(실행 규약), `ops/service.py:24`, `apps/server/src/start.ts:52-65`, `packages/db/src/connection.ts:88,194-195`, `apps/desktop/src-tauri/src/host.rs:45-51`, `apps/desktop/src-tauri/src/main.rs:73-79`, `apps/local/src/registration-work.ts:31-36`, `ops/docker-standalone.md:112-123`.

### 2.1 서버가 저장하는 데이터와 파일 권한

Work System 서버는 첨부 파일·프로필 사진·플러그인 패키지 본문을 별도 파일 폴더가 아니라 **PostgreSQL 테이블 내부**에 저장한다(`attachments`/`attachment_parts`, `avatars`, `plugin_releases.files`). 따라서 `WORK_SYSTEM_DATA_DIR` 아래 한 디렉터리(`db/<id>/`) 안에 아래 항목이 함께 묶여 저장되며, **비밀 파일과 `postgres/`는 반드시 같은 시점의 쌍으로 백업·복원해야 한다.**

| 경로 (`db/<id>/` 내부) | 권한 | 역할 |
|---|---|---|
| `postgres/` | `0700` | 내장 PostgreSQL 18.7 데이터 클러스터 (스레드, **첨부 파일**, 프로필 사진, 플러그인 패키지, 기본 RDB `08 DB-03`) |
| `auth.secret` | `0600` | 세션 쿠키 서명, 초대 토큰 HMAC, 모델·GitHub 비밀·웹훅 키 HKDF 마스터 키 |
| `postgres.secret` | `0600` | 내장 PostgreSQL `work_system` 역할 비밀번호 |
| `readonly.secret` | `0600` | 읽기 전용 조사 역할 `ws_readonly` 비밀번호 (`#1380`) |
| `plugins.secret`, `plugin-views.secret`, `plugin-download.secret` | `0600` | 플러그인 비밀·화면 토큰·다운로드 서명 키 |
| `server-codex/` | `0700` | 공용 ChatGPT 구독용 `CODEX_HOME` 자격 증명 |
| `plugin-runtime/` | `0700` | 서버 실행 플러그인의 언팩 임시 폴더와 `data/<pluginId>` 영속 데이터 |

### 2.2 통합본 데이터 루트 선택지 비교

현재 기존 경로들은 다음과 같다.
- Mac mini 운영 서버(`ops/service.py:24`): `~/Library/Application Support/Work System/Server/`
- 클라이언트 전용 앱 설정(`app_config_dir()`): `~/Library/Application Support/app.work-system.desktop/` (`workspace`, `workspace-slot`, `registration-used`, `shell/`)
- 클라이언트 전용 앱 캐시(`app_cache_dir()`): `~/Library/Caches/app.work-system.desktop/signed-updates/`
- 클라이언트 전용 로컬 런타임(`registration-work.ts:34`): `~/Library/Application Support/Work System/Local/` (`.leases/`, `<hash>/private.sqlite`, `projects/*.json`)

| 선택지 | 통합본 서버 루트 | 통합본 클라이언트·로컬 루트 | 장단점 |
|---|---|---|---|
| **A. Tauri `app_data_dir()` 아래 통합 (`~/Library/Application Support/app.work-system.integrated/`) (추천)** | `.../app.work-system.integrated/server/` (`config.json`, `active.json`, `previous.json`, `db/<id>/`, `backups/`, `db-retired/`, `logs/`) | 셸·등록 상태: `.../app.work-system.integrated/{shell,workspace,...}`<br>로컬 런타임(`WORK_SYSTEM_LOCAL_DATA_DIR`): `.../app.work-system.integrated/local/`<br>갱신 캐시: `~/Library/Caches/app.work-system.integrated/signed-updates/` | ① 운영 서버(`Work System/Server`)와 절대 충돌 없음<br>② 클라이언트 전용(`app.work-system.desktop`, `Work System/Local`)과 `.leases` 잠금·`Remove from this app`(A-14) 간섭 0<br>③ 사용자가 한 폴더만 백업/제거하면 모든 통합본 데이터 관리 가능 |
| **B. `~/Library/Application Support/Work System/IntegratedServer/` 분리 + 로컬 런타임 공유(`Work System/Local`)** | `.../Work System/IntegratedServer/` | 셸: `app.work-system.integrated/`<br>로컬: `Work System/Local/` 공유 | 사람이 `Work System/` 아래서 찾기 쉬우나, 두 앱을 동시에 열어 같은 원격 워크스페이스에 접속하면 `registration-work.ts:50-71`의 `.leases/writer-*.sqlite`가 `409 storage_busy`로 충돌하고, 한 앱에서 `Remove from this app`(A-14) 시 다른 앱의 로컬 작업이 삭제됨 |
| **C. `~/Library/Application Support/Work System/Server/` 공용** | `.../Work System/Server/` | — | **불가**. `ops/service.py` 운영 서버와 DB·`active.json`·포트가 충돌하고 P-205 운영 보호 규칙을 위반함 |

**추천**: **선택지 A**. 통합본이 `host.mjs` → `local.mjs`를 띄울 때 `WORK_SYSTEM_LOCAL_DATA_DIR`을 `app_data_dir().join("local")`로 명시 주입한다(`apps/local/src/registration-work.ts:33`이 이미 이 환경 변수를 지원한다). 모든 비밀 파일과 `server/` 루트 디렉터리는 `0700` 권한으로 생성한다.

---

## 3. 첫 실행의 자동 등록 (`02 A-11`)

근거: `02 A-02`~`A-07`, `02 A-10`~`A-11`, `02 A-13`~`A-14`, `02 A-21`, `docs/상세 기획/01. 워크스페이스.md`, `apps/server/src/modules/account/public.ts:121-173`, `apps/server/src/modules/account/auth.ts:165-174`, `apps/desktop/src-tauri/src/main.rs:254-386`.

### 3.1 이 기기의 통합본이 내장 서버에 접속할 기준 주소 (`origin`) 선택지

내장 서버는 다른 기기의 LAN 접속을 위해 `0.0.0.0:<port>`로 열리지만(4절), **이 기기의 통합본 앱 자신이 등록 키 `(origin, workspaceId, memberId)`에 저장할 `origin`**을 정해야 한다.

| 선택지 | 이 기기의 등록 `origin` | 장점 | 단점 |
|---|---|---|---|
| **A. 항상 `http://127.0.0.1:<고정 포트>` (추천)** | `http://127.0.0.1:<port>` | ① `apps/server/src/modules/account/auth.ts:165-174`의 `isLocal()`이 `true`가 되어 **설정 코드 없이**(`02 A-03`) 소유자 만들기가 동작(`02 A-11`)<br>② Wi-Fi 변경·DHCP IP 변경·오프라인(비행기 모드)에서도 소유자 등록·로컬 Git 폴더·셸 상태·키체인 항목이 절대 깨지지 않음<br>③ `gateway.mjs`·`main.rs`의 기존 `127.0.0.1` 쿠키·검증 경로와 100% 호환 | 소유자가 복사하는 `Copy link`(`apps/web/src/location-url.ts:11`)와 `worksystem://` 링크 열기(`02 A-58`)에서 `127.0.0.1:<port>` ↔ 공유 주소(공개 주소 또는 LAN 주소) 간 별칭 변환이 필요 |
| **B. 현재 LAN IP (`http://192.168.x.x:<port>`)** | `http://<LAN-IP>:<port>` | 초대 링크와 같은 주소 | ① `isLocal()`이 `false` → 첫 실행에 설정 코드 요구(`02 A-03`·`A-11` 충돌)<br>② IP 변경·오프라인 시 소유자 본인도 자기 워크스페이스 접속 불가 및 로컬 폴더 고립 |
| **C. `http://localhost:<port>`** | `http://localhost:<port>` | 루프백 취급 | macOS에서 `localhost`가 `::1`과 `127.0.0.1` 사이에서 달라질 수 있고, 기존 코드가 `127.0.0.1` 고정 기준 |

**추천**: **선택지 A**. 별칭 변환 규칙은 두 곳에만 추가한다.
1. **링크 복사(`Copy link`)**: `server.getInfo`에 서버가 계산한 `shareOrigin`(공개 주소 → LAN 주소 순, 4·5절)을 내려주고, 웹 클라이언트의 `workspaceOrigin()`이 내장 서버(`127.0.0.1`) 접속 중에는 `shareOrigin`으로 링크를 만든다.
2. **링크 열기(`worksystem://open?url=...`, `02 A-58`)**: 통합본의 `planAddress()`가 받은 URL의 `origin`이 현재 내장 서버의 공개 주소 또는 LAN 주소와 일치하면 `http://127.0.0.1:<port>` 등록과 같은 서버로 판정해 바로 연다.

### 3.2 첫 실행 및 재실행 시퀀스

```mermaid
sequenceDiagram
  participant App as 통합본 Tauri (Rust)
  participant Srv as 내장 서버 (work-system-node server.mjs)
  participant PG as 내장 PostgreSQL 18.7
  participant Web as Workspace WebView

  App->>App: server/config.json 확인 (없으면 고정 포트 선택·저장, db/<id> 초기화)
  App->>Srv: spawn(work-system-node, server.mjs, WORK_SYSTEM_DATA_DIR=db/<id>)
  Srv->>PG: initdb (최초 1회) → start (127.0.0.1 임의 포트) → 스키마 이관
  loop 최대 50초 대기 (초기 로딩 화면 표시)
    App->>Srv: GET http://127.0.0.1:<port>/healthz
  end
  Srv-->>App: 200 {"ok":true}
  alt 첫 실행 (last_workspace 없음 & 등록 0건)
    App->>Web: open_workspace("http://127.0.0.1:<port>", new_slot, None)
    Web->>Srv: POST /api/commands/server.getInfo
    Srv-->>Web: setup_state="owner_required", setupCodeRequired=false
    Note over Web: 서버 주소 입력 없이 소유자 만들기 화면 시작 (02 A-11)
    Web->>Srv: POST /api/commands/setup.createOwner
    Srv-->>Web: Owner 세션 쿠키 발급 + setup_state="model_required"
    App->>App: 키체인에 (http://127.0.0.1:<port>, wsId, ownerId) 저장
    Note over Web: 첫 공용 모델 등록(02 A-07) → 셸 진입(02 A-06)
  else 재실행
    App->>Web: last_workspace 복원 (기존 main.rs 흐름)
  end
```

### 3.3 예외 흐름과 종료 절차

- **내장 서버 등록을 `Remove from this app`(`02 A-14`)으로 지웠을 때**: DB와 서버 데이터는 삭제하지 않는다(`A-14`). 등록이 비어 `Add a workspace` 화면으로 돌아가더라도 내장 서버가 실행 중이면 `"Open this Mac's workspace"` 원클릭 버튼을 표시해 주소를 직접 입력하지 않고 다시 로그인할 수 있게 한다.
- **내장 서버 기동 실패 시**: `register` 창에 실패 요약, `Retry`, `View server log`(`server/logs/server.log` 열기) 버튼을 표시한다.
- **정상 종료(`02 R-05`, `updates.rs:456-468`)**: 편집 저장 확인 → `host.stop(6s)`(로컬 런타임 `.leases` 해제) → 내장 서버 `SIGTERM` 전송 후 `apps/server/src/start.ts:322-335`의 정상 종료(WebSocket·HTTP 닫기 → 백그라운드 작업 정지 → PostgreSQL `cluster.stop()`)를 최대 20초 대기한 뒤 프로세스를 끝낸다.

---

## 4. 같은 네트워크(LAN) 접속

근거: P-209 ①, `02 A-03`, `02 A-30`~`A-32`, `02 A-56`~`A-59`, `apps/server/src/start.ts:61-64`, `apps/server/src/modules/account/invitations.ts:13,153-155`.

### 4.1 바인드 주소와 고정 포트

| 선택지 (바인드 시점) | 동작 | 장점 | 단점 |
|---|---|---|---|
| **A. 소유자 생성 전 `127.0.0.1`, 소유자 생성 후 `0.0.0.0` 자동 전환 (추천)** | `owner_required` 동안 루프백만 리스닝. `setup.createOwner` 완료 직후(또는 이미 소유자가 있는 재기동 시) `0.0.0.0:<port>`로 전환. 설정에서 LAN 접속 끄기 가능 | ① 소유자 계정을 만들기 전에 공용 Wi-Fi의 타인이 `owner_required` 서버에 접근하는 위험 차단<br>② macOS 방화벽 허용 창이 첫 실행 직후가 아닌 소유자 생성 후 자연스럽게 뜸<br>③ 별도 수동 설정 없이 P-209 ① 충족 | `setup.createOwner` 직후 HTTP 리스너만 `0.0.0.0`으로 재바인딩(또는 서버 1회 재시작) 처리 필요 |
| **B. 처음부터 `0.0.0.0` 바인딩** | 기동 즉시 `0.0.0.0:<port>` | 구현 단순 | 소유자 생성 전 같은 망에서 `/healthz`·`setup.createOwner`(설정 코드로 보호되지만 노출) 도달 가능, 첫 실행 시작과 동시에 방화벽 창 출현 |
| **C. 기본 `127.0.0.1`, 설정에서 수동 ON** | 사용자가 LAN 토글을 켤 때만 `0.0.0.0` | 기본 노출 최소 | P-209 ①("같은 네트워크의 다른 컴퓨터가 초대 링크로 접속")을 쓰려면 소유자가 매번 설정을 먼저 찾아 켜야 함 |

**추천**: **선택지 A**. 포트는 최초 설치 시 사용 가능한 비특권 포트 1개(예: 기본 후보 `48100` 검사 후 충돌 시 OS 빈 포트 할당)를 `server/config.json`에 고정 저장해 매 실행마다 유지한다. 저장된 포트가 다른 프로세스에 점유되면 주소를 몰래 바꾸지 않고(바꾸면 모든 LAN 구성원의 등록이 깨짐) 오류 배너와 수동 포트 변경/재시도 UI를 보인다.

### 4.2 macOS 방화벽 창과 로컬 네트워크 권한

- **macOS 응용 프로그램 방화벽(ALF) 창이 뜨는 시점**: macOS 방화벽이 켜져 있고 "서명된 소프트웨어 자동 허용"이 꺼져 있거나 개발용 비정식 서명 빌드일 때, 내장 서버 프로세스가 `0.0.0.0:<port>`로 `listen()`하거나 첫 외부 연결을 받을 때 시스템 창이 뜬다.
  - **표시 문구**:
    - 영문: `"Do you want the application "work-system-node" to accept incoming network connections?"` (`Deny` / `Allow`)
    - 한국어: `"work-system-node" 응용 프로그램에서 들어오는 네트워크 연결을 허용하시겠습니까?`
  - **프로세스 이름 관련 선택지**:
    - ① **추천(v0.1)**: `work-system-node`가 직접 `0.0.0.0:<port>`를 리스닝하고, Developer ID 정식 서명·공증으로 기본 macOS 설정에서는 팝업이 뜨지 않게 하며, `Settings › Workspace › Server`의 LAN 섹션에 `"If teammates can't connect, allow work-system-node in macOS System Settings › Network › Firewall."` 안내를 둔다.
    - ② Tauri 메인 바이너리(Rust)가 `0.0.0.0:<port>` TCP/HTTP 리스너를 열고 `127.0.0.1` 내장 서버로 프록시: 방화벽 창 이름이 앱 이름(`Work System Server`)으로 뜨는 장점이 있으나, WebSocket·대용량 업로드·클라이언트 IP(`X-Forwarded-For`) 프록시 레이어가 하나 더 늘어나 복잡도가 크다.
- **macOS 15+ 로컬 네트워크 개인정보 보호 권한**: macOS 15(Sequoia)부터 로컬 네트워크 통신 시 시스템 권한 창이 뜬다. 통합본 `Info.plist`에 `NSLocalNetworkUsageDescription`을 추가한다(예: `"Work System uses the local network so teammates on the same network can connect to your workspace server."`).

### 4.3 초대 링크 주소, LAN IP 변경, mDNS 여부

현재 `apps/server/src/modules/account/invitations.ts:13,153-155`는 `externalLinkOrigin(state.origin)`으로 초대 링크를 만든다. 소유자가 `127.0.0.1:<port>`로 접속한 상태에서 공개 주소가 비어 있으면 링크가 `http://127.0.0.1:<port>/invite/...`가 되어 다른 컴퓨터에서 열리지 않는다. 따라서 공개 주소가 없을 때는 서버가 **LAN 접속 주소**를 `externalLinkOrigin()`으로 반환해야 한다.

문제는 **DHCP로 소유자 Mac의 LAN IP가 바뀔 때**다. 현재 클라이언트 등록 키(`registrations.rs:20-24`), 셸 상태(`shell-state.mjs:14`), 로컬 런타임 저장소(`registration-work.ts:97`)가 모두 `origin` 문자열에 묶여 있어(보고함 `Gemini · 통합본 내장 터널 조사.md` 2절), 숫자 IP가 바뀌면 다른 구성원의 등록·로컬 폴더·미동기화 Private 스레드·발송된 초대 링크가 끊어진다.

| 선택지 | 초대 링크 기본 주소 | DHCP IP 변경 내성 | 기업/사내망 호환성 | 추가 구현량 |
|---|---|---|---|---|
| **A. macOS 기본 mDNS 호스트명 (`http://<LocalHostName>.local:<port>`) 기본 + 숫자 IP 보조 복사 (추천)** | `http://jinsu-mac.local:48100/invite/...` | **높음** — DHCP로 IP가 바뀌어도 `.local` 호스트명은 유지됨(macOS `mDNSResponder` 기본 내장, 별도 mDNS 서버 구현 불필요) | 일부 기업 Wi-Fi·게스트 VLAN은 멀티캐스트 UDP 5353(mDNS) 차단 → 이 경우 옆에 함께 보이는 숫자 IP(`http://192.168.x.x:48100`)를 선택해 복사 | 작음 (`scutil --get LocalHostName` 또는 `os.hostname()` + 활성 비루프백 IPv4 조회) |
| **B. 숫자 IPv4 (`http://192.168.x.x:<port>`)만 사용** | `http://192.168.1.42:48100/invite/...` | **낮음** — IP 변경 시 전원 재등록 필요(공유기 DHCP 예약 수동 설정 필요) | **높음** — mDNS 차단 망에서도 동작 | 매우 작음 (`os.networkInterfaces()` 조회) |
| **C. Bonjour 서비스 광고(`_work-system._tcp`) + 클라이언트 자동 탐색 UI** | 자동 목록 + 초대 링크 | 높음 | mDNS 차단 망 불가, `02 A-10` 명세·UI 신규 설계 및 `NSBonjourServices` 필요 | 큼 (P-209 범위 초과) |

**추천**: **선택지 A**. 별도 Bonjour 서비스 탐색(선택지 C)은 v0.1에 넣지 않고, macOS가 기본 제공하는 `<LocalHostName>.local`을 기본 LAN 주소로 쓰되 네트워크 설정과 초대 복사 영역에서 숫자 IPv4 주소도 함께 확인·복사할 수 있게 한다. 또한 소유자 Mac의 LAN IP가 바뀌거나 네트워크 인터페이스가 바뀔 때(예: Wi-Fi ↔ 이더넷) 설정 화면에 현재 주소를 실시간 갱신하고, 숫자 IP로 초대한 팀원이 있을 경우를 대비해 공유기 고정 IP 예약 또는 공개 주소 설정을 안내한다. (기본값을 `.local`로 할지 숫자 IP로 할지는 8.2절 PM 확인 항목에 둔다.)

---

## 5. 공개 주소 설정과 내장 터널을 나중에 붙일 자리

근거: P-209 ②·④, 보고함 `Gemini · 통합본 내장 터널 조사.md` 2절·5절, `02 P-03`, `apps/server/src/public-origin.ts`, `apps/server/src/modules/account/mail.ts`, `apps/server/src/modules/account/invitations.ts`, `apps/server/src/modules/projects/callback.ts`, `apps/server/src/github-webhook-state.ts`, `apps/server/src/modules/plugins/remote-oauth.ts`, `packages/ui/src/screens/settings/settings-dialog.tsx`.

### 5.1 공개 주소를 입력하는 설정 위치 선택지 비교

| 선택지 | 위치 | 권한 | 장단점 |
|---|---|---|---|
| **A. `Settings › Workspace › Server` 전용 섹션 (추천)** | `SettingsDialogContent`의 `Workspace` 그룹(`General`, `GitHub` 아래)에 통합본 내장 서버 등록일 때만 `Server` 섹션 표시 | **Owner 전용** (P-209 ②: "소유자가 직접 마련한 주소") | LAN 주소·방화벽 안내·공개 주소 입력·연결 진단·향후 내장 터널 설정을 한 화면에 모을 수 있음. 클라이언트 전용 앱이나 원격 워크스페이스 등록에서는 숨겨져 혼란 없음 |
| **B. `Settings › Workspace › General` 하단 카드** | 기존 `workspace-general` 섹션 안에 Owner 전용 카드 추가 | Owner 전용 (Admin에게는 숨김) | 새 섹션 메뉴가 늘지 않으나, `General`은 Owner와 Admin 공용 섹션(`settings-sections.tsx:519`)이고 추후 터널·포트·백업 상태가 붙으면 과밀해짐 |
| **C. macOS 메뉴바 별도 창 또는 `config.json` 수동 편집** | 셸 밖 별도 네이티브 창 | 로컬 사용자 | `02` 설정 체계와 분리되고 P-209 ②("설정에 입력") 및 완성형 앱 방향에 어긋남 |

**추천**: **선택지 A**. `Settings › Workspace › Server`에 ① 같은 네트워크 접속(LAN 주소 복사, 허용 토글, 방화벽 안내), ② 공개 주소(Public address) 입력·`Test & Save`·`Clear`, ③ 향후 내장 터널(Tunnel) 구획을 배치한다.

### 5.2 공개 주소를 한 곳에서 바꾸는 구조 (`OriginPolicy` 단일 진실 공급원)

현재 코드에서 공개 주소를 정적으로 읽거나 소비하는 모든 지점은 다음과 같다.

| 소비 지점 | 현재 코드 위치 | 현재 문제 |
|---|---|---|
| 요청 Origin·CSRF·WebSocket·`Secure` 쿠키·안내 페이지 | `apps/server/src/public-origin.ts:172-175`, `start.ts:94,109,292`, `realtime.ts:54`, `auth.ts:29,40`, `app-notice.ts:58` | `defaultPolicy`가 모듈 로드 시 `process.env.WORK_SYSTEM_PUBLIC_URL`을 1회만 읽음 |
| 초대 링크·비밀번호 재설정 링크 | `invitations.ts:13,154`, `public.ts:274`, `members.ts:234` | `externalLinkOrigin()` 경유 → 위와 동일 |
| 초대·재설정 이메일 (`SMTP_URL`, `SMTP_FROM`) | `apps/server/src/modules/account/mail.ts:10-11,25` | 모듈 로드 시 `process.env.WORK_SYSTEM_PUBLIC_URL`을 별도로 1회 읽어 `mailEnabled` 고정 |
| GitHub App 콜백·OAuth | `apps/server/src/modules/projects/callback.ts:15`, `github.ts:329-334` | `externalLinkOrigin()` 경유. 변경 시 `github_apps.callback` 불일치(`409 github_callback_mismatch`) 발생 |
| GitHub 웹훅 URL | `apps/server/src/github-webhook-state.ts:10-20`, `start.ts:343` | `configuredHttpsOrigin()` 경유. 기동 시 1회만 `resetMovedWebhookUrls()` 실행 |
| 원격 MCP 플러그인 OAuth 콜백 | `apps/server/src/modules/plugins/remote-oauth.ts:198` | `externalLinkOrigin()` 경유 |
| 웹 클라이언트 `Copy link` | `apps/web/src/location-url.ts:11` | `work-system-server-origin` 메타태그 고정 사용 → 통합본 소유자(`127.0.0.1`)가 복사 시 루프백 주소가 복사됨 |
| CLI 도구 | `apps/server/src/reset-owner.ts:7` | `process.env.WORK_SYSTEM_PUBLIC_URL` 직접 읽음 |

**저장·반영 방식 선택지 비교**:

| 선택지 | 저장소와 반영 방식 | 장점 | 단점 |
|---|---|---|---|
| **A. DB 설정 테이블 + `public-origin.ts` 동적 `OriginPolicy` 교체 (추천)** | `ws_server_network_settings`(싱글톤)에 `public_url` 저장. 서버 명령 `server.setPublicAddress`(Owner 전용)가 유효성 검증 후 DB 저장 → 메모리의 활성 `OriginPolicy` 원자적 교체 → `resetMovedWebhookUrls(db)` 즉시 실행. 우선순위: **`WORK_SYSTEM_PUBLIC_URL` 환경 변수(서버 단독/Docker 호환) > DB `public_url` > 통합본 LAN 주소 > 요청 Origin** | ① 서버 재시작 없이 초대 링크·이메일·OAuth 콜백·웹훅·`requestOrigin`·`Copy link`가 한 번에 갱신<br>② 서버 단독/Docker/EC2 배포의 `WORK_SYSTEM_PUBLIC_URL`과 100% 하위 호환<br>③ 추후 내장 터널이 기동 중 고정 주소를 보고할 때도 같은 API로 주입 가능 | `mail.ts`의 `mailEnabled` 상수를 함수 `isMailEnabled()`로 바꾸고, `server.getInfo`에 현재 `shareOrigin`을 노출해야 함 |
| **B. `server/config.json`에 저장 후 내장 서버 재시작** | Tauri가 파일 저장 후 `server.mjs` 재기동 시 `WORK_SYSTEM_PUBLIC_URL` 주입 | 서버 코드 변경 최소 | 주소 저장·해제 때마다 DB와 모든 팀원의 WebSocket 연결이 끊어지고, 향후 내장 터널 상태 변화와 결합 시 재시작 루프 위험 |

**추천**: **선택지 A**. 변경 시 안전장치도 함께 둔다.
- **형식 검증**: `public-origin.ts:91-103` 규칙을 재사용하되, 인터넷 공개 주소 입력란은 `https://` 스킴만 허용(자격 증명·경로·쿼리·해시 금지, 끝 `/` 제거)해 `Secure` 쿠키·GitHub 웹훅·OAuth가 항상 동작하도록 보장한다.
- **자가 진단(`Test`)**: 저장 전(또는 선택 검증) 입력한 `<publicUrl>/healthz`에 요청해 현재 내장 서버가 응답하는지 확인하고, 프록시/터널이 루프백(`127.0.0.1`)이 아닌 별도 호스트에 있다면 `WORK_SYSTEM_TRUSTED_PROXIES` 설정이 필요함을 안내한다.
- **주소 변경 영향 경고**: 이미 공개 주소가 설정돼 있었거나 구성원이 2명 이상일 때 주소를 변경·해제하면, 저장 전 확인 Dialog로 ① 기존 초대·재설정 링크 무효화, ② 기존 구성원의 앱 재등록 필요(`origin` 키 의존), ③ GitHub App이 연결돼 있으면 Callback URL 수동 갱신 필요(`github_callback_mismatch`)를 알린다.

### 5.3 내장 터널을 나중에 붙일 자리

보고함 `Gemini · 통합본 내장 터널 조사.md` 결과, P-209 ④의 판정 기준 4가지(중계 운영 없음, 소유자 무료, 재시작 후 주소 고정, 라이선스·약관 무문제)를 모두 충족하는 무료·무계정 내장 터널 후보는 현재 없다. 따라서 v0.1은 LAN + 소유자 공개 주소 직접 입력으로 구현하되, 추후 토큰형 외부 터널(예: Apache-2.0 `cloudflared` Named Tunnel)을 꽂을 수 있게 아래 경계를 미리 설계에 포함한다.

1. **공개 주소 출처 추상화**: 설정 모델에 `publicAddressMode: "none" | "manual" | "tunnel"`과 `publicUrl: string | null`을 둔다. v0.1에서는 `"none"`과 `"manual"`만 UI에 활성화하고, 모든 서버 소비자(`invitations`, `mail`, `callback`, `github-webhook-state`, `remote-oauth`, `public-origin`)는 출처가 수동인지 터널인지 알 필요 없이 **오직 `public-origin.ts`의 현재 활성 `OriginPolicy` 하나만 읽는다.**
2. **Tauri 터널 관리 경계 (`TunnelManager` 트레이트, 향후 추가)**:
   - 입력: 내장 서버 루프백 주소(`http://127.0.0.1:<port>`), macOS Keychain(`app.work-system.integrated.server.v1`)에 저장한 공급자 토큰.
   - 출력: 연결 상태(`inactive | connecting | active | error`), 확정된 고정 `https://` Origin.
   - 보안 불변식: 터널이 루프백(`127.0.0.1`)으로 서버에 전달하므로 `public-origin.ts`의 루프백 프록시 신뢰 모델이 그대로 적용되며, 로컬 요청 기록 인스펙터(예: ngrok `:4040`)는 반드시 비활성화한다(P-150).

---

## 6. 갱신, 적용 전 백업, 실패 시 되돌림

근거: P-209 ③, Q-60, P-205, `02 R-01`~`R-10`, `ops/service.py:27-37,446-566`, `ops/README.md:29-70`, `packages/db/src/connection.ts:74-162,249-325`, `apps/server/src/installed-release.ts`, `apps/desktop/src-tauri/src/updates.rs`, `apps/desktop/native/updates/worker.mjs`, `apps/desktop/native/updates/manifest.mjs`.

> **명세 정합 참고**: `02 R-10`의 "서버와 클라이언트 통합본이 내장 서버를 갱신하는 것…은 v0.1 뒤다" 문장은 P-209에 따라 v0.1 범위로 개정된다.

### 6.1 공개 배포 주소와 서명 검증 (Q-60, P-209 ③, `02 R-04`)

클라이언트 전용 앱은 등록한 워크스페이스 서버(`/downloads/releases/<build>/`)에서 새 버전을 받지만(`updates.rs:41-52`), 통합본은 자신이 서버이므로 Work System의 공개 배포 주소에서 받는다.

- **피드 주소 주입**: 빌드 시 환경 변수 `WORK_SYSTEM_UPDATE_FEED_URL`을 `Contents/Resources/runtime/release.json`(또는 컴파일 타임 상수)에 넣는다(Q-60).
  - 저장소 공개 후 기본값: GitHub Releases 고정 자산 URL(예: `https://github.com/jin-su-choi/work-system-app/releases/latest/download/integrated-update.json`).
  - 저장소 공개 전: 빌드 설정으로 운영 서버의 다운로드 주소를 지정(Q-60).
- **서명·무결성 계약 (`manifest.mjs`, `macos-signature.mjs` 재사용)**:
  - `update.json` 봉투(Ed25519 서명, 공개 키 `public.pem` 앱 내장)에 `product: "app.work-system.integrated"`, `target: "darwin-arm64"`, `version`, `build`, `size`, `sha256`, **`downloadUrl` 또는 동일 릴리스 자산 파일명(`Work-System-Integrated-macOS-arm64.dmg`)**을 서명한다.
  - **GitHub Releases 리다이렉트 처리**: GitHub Releases 다운로드는 `302 Found`로 `objects.githubusercontent.com`에 리다이렉트한다. 현재 `worker.mjs:48,117`은 `redirect: "error"`로 막고 있으므로, 통합본 워커에서는 **HTTPS 스킴만 허용하는 수동 리다이렉트(최대 3홉, 다운그레이드 차단)**를 구현하고, 내려받은 바이트는 Ed25519 서명된 `size`·`sha256`과 Apple Developer ID 코드 서명(`macos-signature.mjs`)으로 최종 검증한다(`02 R-04`).
- **원격 워크스페이스와 공존 시 버전 확인**: 통합본에 다른 원격 워크스페이스가 등록돼 있어도, 통합본 앱의 **자동 갱신 소스는 오직 `WORK_SYSTEM_UPDATE_FEED_URL` 하나**다(원격 서버의 클라이언트 전용 DMG로 덮어쓰지 않음). 원격 서버의 `minClientVersion`이 통합본 버전보다 높으면 기존 `02 R-06` 갱신 화면을 보이고 공개 배포 피드에서 최신 통합본을 받는다.

### 6.2 적용 전 데이터 백업과 실패 시 되돌림 (`ops/service.py` 패턴 재사용)

클라이언트 전용 앱의 `updates.rs:349-401`은 `.app` 번들만 `renamex_np(..., RENAME_SWAP)`으로 교체한다. 그러나 통합본은 새 버전 서버가 DB에 테이블·열을 추가하면 이전 버전 서버가 `Destructive schema changes require an explicit migration.`(`connection.ts:289-291`)으로 기동을 거부하므로(`ops/README.md:47`), **앱 번들과 DB 디렉터리를 쌍으로 전환**해야 한다.

| 선택지 | 전환 방식 | 실패 시 복구 | 장단점 |
|---|---|---|---|
| **A. `ops/service.py` 방식 이식: APFS 복제 백업 + 후보 사본 사전 기동 검사(Probe) + `active.json`/`previous.json` 쌍 교체 (추천)** | ① `server/` 아래에 `active.json`, `previous.json`, `db/<id>/`, `backups/`, `db-retired/` 유지<br>② 서버 정지 → `backups/`에 APFS 복제(`cp -cRp`, 7일 보존) + `db/<new>`에 APFS 복제<br>③ **앱 교체 전에** 스테이징된 새 `.app`의 `server.mjs`로 `db/<new>` 프로브(`/healthz` 200 확인)<br>④ 통과 시에만 `previous.json`/`active.json` 저장 및 `.app` 스왑 후 재시작 | ① 프로브 실패 시 기존 `.app`과 `db/<old>`를 전혀 건드리지 않고 즉시 `install-error`(`02 R-08`)로 복귀 — **데이터 손실 0**<br>② 재시작 직후 운영 기동 실패 시 `previous.json` + 보관된 직전 `.app`으로 자동 롤백 | APFS Copy-on-Write 덕분에 복제 시간은 수십 ms, 추가 디스크 사용량은 바뀐 블록만큼(운영 실측 744 MiB DB에서 전환 차분 106 MiB — `ops/README.md:49`). APFS가 아닌 볼륨은 `cp -Rp`로 자동 폴백 |
| **B. 백업 후 기존 `db/`에서 인플레이스(in-place) 이관** | 기존 `db/`를 `backups/`에 복사한 뒤 `.app` 교체 → 재시작 후 기존 `db/`에 직접 이관 | 이관 실패 시 앱은 이미 새 버전으로 바뀌어 있어 사용자가 수동으로 이전 DMG 재설치 + 백업 복원 필요 | 구현은 단순하나 실패 시 자동 되돌림 불가(P-209 ③의 안전성 부족) |
| **C. LaunchAgent 별도 업데이터 데몬 설치** | `ops/service.py`처럼 `launchd` 에이전트가 갱신 전담 | 자동 롤백 가능 | "설치 한 번으로 끝나는 앱"에 LaunchAgent 등록·제거 권한/찌꺼기 문제 발생, Tauri 앱 삭제(휴지통 이동) 시 데몬이 남음 |

**추천**: **선택지 A**. `ops/service.py:475-566`의 검증된 상태 기계와 디스크 정리 정책을 `apps/desktop/src-tauri/src/updates.rs`(+ `embedded_server.rs`)로 그대로 옮긴다.

**세부 단계 (적용 시퀀스)**:
1. **전환 전 여유 공간**은 운영 갱신기의 기준인 5 GiB로 잡는다. `db-retired/`는 최근 6개까지 3일간 보존하며, 공간이 부족하면 오래된 사본부터 정리한다. `backups/`의 전환 직전 사본은 7일간 보존한다. 여유 공간을 확보하지 못하면 기존 판을 유지하고 `install-error`에 부족한 공간을 표시한다(`ops/service.py`의 `require_room`, `make_room`).
2. **정상 종료**: `updates.rs:255-346`의 편집 저장 확인 → `host.stop(6s)` → 내장 서버 `SIGTERM` 정상 종료 대기(최대 20초).
3. **전환 전 백업 및 후보 복제 (`ops/service.py:488-495`)**:
   - `backups/<YYYYMMDDTHHMMSS>-<이전빌드>-<oldId>`로 `/bin/cp -cRp` (비-APFS 볼륨이면 `-Rp` 폴백). 백업 실패 시 즉시 중단, 아무것도 바꾸지 않음.
   - `db/<newId>`로 같은 방식 복제.
4. **후보 사전 기동 검사(Probe, `ops/service.py:226-232,495`)**:
   - 스테이징 폴더(`.work-system-update-*/Work System Server.app`)의 `work-system-node` + `server.mjs`를 `HOST=127.0.0.1`, 빈 `PORT`, `WORK_SYSTEM_DATA_DIR=db/<newId>`로 실행.
   - `/healthz` 200과 `/` 200(안내 페이지) 응답을 확인한 뒤 `SIGTERM`으로 정상 종료(최대 50초).
   - 실패 시 `db/<newId>`와 스테이징 폴더를 지우고, `install-failure.json`에 실패 빌드를 기록한 뒤 기존 내장 서버(`db/<oldId>`)를 다시 띄우고 `install-error` 상태(`02 R-08`)로 복귀한다.
5. **원자적 전환과 재시작 실패 대비**:
   - Probe 통과 시 `previous.json` ← 이전 `active.json`, `active.json` ← `{ version, build, database: newId }`를 `fsync` + `rename`으로 기록.
   - `renamex_np(bundle, candidate, RENAME_SWAP)`으로 `.app`을 교체하되, 스왑으로 스테이징에 옮겨진 직전 `.app`을 바로 삭제하지 않고 `rollback-app/`(같은 볼륨의 숨김 폴더)에 1회 보관한 채 `app.request_restart()`를 실행한다.
   - 새 앱이 첫 기동에서 내장 서버 `/healthz`에 성공하면 `rollback-app/`을 삭제하고, `previous.json`에서 밀려난 DB를 `db-retired/`로 이동하며 7일이 지난 `backups/`를 정리한다(`ops/service.py:529-556`).
   - 만약 새 앱이 첫 기동에서 내장 서버 기동에 실패하면(`rollback-app/`이 존재하고 직전 `previous.json`과 일치), `active.json` ↔ `previous.json`을 되돌리고 `rollback-app/`으로 `.app`을 다시 스왑해 자동 복구한 뒤 `install-error` + `Download installer`(`02 R-08`)를 표시한다.

### 6.3 `#1380` DDL 가드(`ws_require_release`) 재사용

현재 `#1380`의 보호 장치는 두 파일로 구성된다.
- `apps/server/src/installed-release.ts:20-58`: `dataDir`이 `Server/db/<name>`이고 `service.py`·`releases/`가 옆에 있을 때, `codePath`가 `releases/<40~64hex>/` 안이면 그 `<sha>`를 반환하고, 밖이면 서버 기동을 거절한다(`installedReleaseRefusal`).
- `packages/db/src/connection.ts:87-129,227,325`: `release`가 주어지면 모든 PG 연결에 `work_system.release=<release>`를 싣고, `ws_require_release` 이벤트 트리거(`ddl_command_start`, `enable always`)와 `ws_readonly` 읽기 전용 역할을 설치·유지한다.

**통합본 재사용 방식**:
- `installed-release.ts`의 `placement(dataDir, codePath)`에 **통합본 레이아웃 분기**를 추가한다.
  - `dataDir`의 부모가 `db/`이고 그 상위에 `active.json` 또는 `config.json`이 있으며(`.../app.work-system.integrated/server/db/<name>`),
  - `codePath`가 `.app/Contents/` 안의 `server.mjs`이고 같은 번들의 `release.json`에 유효한 12자 `build` SHA가 있으면 `release = "integrated:" + build`를 반환한다.
  - 개발 체크아웃(`apps/server/src/start.ts`)이나 외부 스크립트가 통합본 `server/db/<name>`을 열려 하면 `installedReleaseRefusal`이 기동 전에 거절하고, 설령 우회해 PG에 직접 붙더라도 `ws_require_release` 이벤트 트리거가 `CREATE`/`ALTER`/`DROP`/`GRANT`를 차단한다.
- **프로브 호환성**: 갱신 단계 4(Probe)에서 스테이징된 새 `.app` 안의 `server.mjs`가 `db/<newId>`를 열 때도 `.app/Contents/` 안의 코드와 `release.json`이 존재하므로 `release = "integrated:<newBuild>"`가 정상 전달되어 스키마 이관이 통과한다.
- **백업/조사 호환성**: `ws_readonly` 역할과 `readonly.secret`도 그대로 유지되므로 장애 시 읽기 전용 점검이 가능하며, 바꿀 DDL이 없으면 스키마 변경 문을 보내지 않는 `#1380` 최적화(`connection.ts:256-278`)도 그대로 혜택을 받는다.

---

## 7. 클라이언트 전용 앱과의 관계

근거: `apps/desktop/src-tauri/tauri.conf.json:2-3`, `apps/desktop/src-tauri/Info.plist:8-14`, `apps/desktop/src-tauri/src/credentials.m:10-23`, `apps/desktop/src-tauri/credentials/protocol.h:4-7`, `apps/desktop/src-tauri/credentials/Info.plist:5`, `apps/desktop/native/updates/manifest.mjs:4`, `apps/desktop/native/updates/macos-signature.mjs:6-84`, `ops/README.md:133`, `docs/status.md:22`, `02 A-13`·`A-56`~`A-58`.

### 7.1 앱 ID(번들 ID)와 키체인 서비스 이름 선택지 비교

| 항목 | 클라이언트 전용 (현재) | 통합본 — **안 A: 별도 ID (추천)** | 통합본 — 안 B: 동일 ID 공유 |
|---|---|---|---|
| `CFBundleIdentifier` | `app.work-system.desktop` | **`app.work-system.integrated`** | `app.work-system.desktop` |
| XPC 서비스 ID (`WS_VAULT_ID`) | `app.work-system.desktop.credentials` | **`app.work-system.integrated.credentials`** | `app.work-system.desktop.credentials` |
| 키체인 서비스 (내부 인증서/개발) | `app.work-system.desktop.credentials.registrations.v1` | **`app.work-system.integrated.credentials.registrations.v1`** | 동일 |
| 키체인 서비스 (Developer ID, `#ifdef WS_TEAM_ID`) | `app.work-system.desktop.credentials.registrations.developer-id.v1` | **`app.work-system.integrated.credentials.registrations.developer-id.v1`** | 동일 |
| 서버 전용 키체인 서비스 (향후 터널 토큰 등) | 없음 | **`app.work-system.integrated.server.v1`** | 별도 추가 |
| 갱신 매니페스트 `product` (`manifest.mjs`) | `app.work-system.desktop` | **`app.work-system.integrated`** | `app.work-system.desktop` |
| `.app` / DMG 이름 | `Work System.app` / `Work-System-macOS-arm64.dmg` | 예: `Work System Server.app` / `Work-System-Integrated-macOS-arm64.dmg` *(표시 이름은 PM 확정)* | `Work System.app` |

**왜 안 B(동일 ID 공유)는 안 되는가**:
1. **자동 갱신 교차 오염 위험**: `manifest.mjs`와 `macos-signature.mjs`의 `product`·`identifier`가 같으면, 통합본에 다른 원격 워크스페이스를 등록했을 때 원격 서버가 배포하는 클라이언트 전용 DMG가 통합본을 덮어써 **내장 서버 바이너리가 사라지는 사고**가 날 수 있다.
2. **XPC `CodeDirectory`와 데이터 경로 충돌**: `app_config_dir()`, `app_cache_dir()`, `WorkSystemCredentials.xpc`의 CodeDirectory 검증(`macos-signature.mjs:76-83`)이 서로 간섭하며, 두 앱을 `/Applications`에 나란히 설치할 수 없다.

**추천**: **안 A**. `credentials.m:18-23`은 이미 `NSBundle.mainBundle.bundleIdentifier` 뒤에 `WS_REGISTRATION_STORE`(`.registrations.developer-id.v1` 또는 `.registrations.v1`)를 붙이는 구조이고, `protocol.h:4-7`도 `#ifndef WS_CLIENT_ID`를 지원하므로, 통합본 빌드 시 `WS_CLIENT_ID="app.work-system.integrated"`와 `Info.plist`의 `CFBundleIdentifier`만 주입하면 기존 XPC 자격 증명 구조를 그대로 재사용해 완전히 분리된 키체인 저장소를 얻는다.

### 7.2 두 앱을 같은 Mac에 함께 설치했을 때

안 A와 2절의 경로 분리를 적용하면 두 앱은 아래 항목이 **완벽히 독립**되어 공존할 수 있다.
- `/Applications/`의 `.app` 번들, Tauri 설정·캐시 폴더, WebKit 쿠키/저장소, 키체인 항목, 로컬 런타임 데이터(`Local/` vs `app.work-system.integrated/local/`, `.leases/` 잠금 충돌 없음), 자동 갱신 피드.

**단 하나 겹치는 지점 — URL scheme `worksystem://` (`02 A-56`)**:
- 두 앱 모두 `Info.plist`에 `worksystem://`을 등록하면, 브라우저 안내 페이지(`02 A-57`)에서 `Open Work System`을 눌렀을 때 macOS LaunchServices가 마지막으로 등록·실행한 앱을 연다.
- 통합본도 다른 원격 워크스페이스를 모두 등록해 쓸 수 있으므로(`02 A-13`), 문서와 설치 안내에 **"통합본을 쓸 Mac에서는 클라이언트 전용 앱을 지우고 통합본 하나만 두는 것을 권장한다"**고 명시한다. (두 앱을 개발·테스트 목적으로 함께 두더라도 데이터 손상이나 크래시는 나지 않으며, `worksystem://` 링크 수신 대상만 마지막 실행 앱이 된다.)

### 7.3 클라이언트 전용 앱에서 통합본으로 옮길 때

- **원격 워크스페이스를 쓰던 사용자가 통합본으로 전환하는 경우**:
  - 키체인 항목은 저장한 XPC 서비스의 `CFBundleIdentifier`와 서명 팀에 묶여 있으므로(`developer-id.h:6`, `ops/README.md:133`), 번들 ID가 다른 통합본이 클라이언트 전용 앱의 키체인 세션을 자동으로 읽어 올 수 없다.
  - 사용자는 통합본을 설치해 자기 내장 워크스페이스를 연 뒤, 기존에 쓰던 원격 워크스페이스 주소를 `Add a workspace`(`02 A-13`)로 한 번 다시 등록해 로그인한다(Developer ID 서명 전환 때와 같은 방식, `docs/status.md:22`).
  - 로컬 런타임 경로가 분리(`app.work-system.integrated/local`)되므로 기존 프로젝트 폴더 연결은 한 번 다시 선택한다. 기존 클라이언트 전용 앱의 미동기화 Agent 대화·미반영 데이터 변경이 있다면 전환 전 클라이언트 전용 앱에서 동기화를 마친 뒤 옮기도록 안내한다.
- **기존 `ops/service.py` 서버(예: Mac mini)에서 통합본으로 옮기는 경우**:
  - 자동 이관은 v0.1 범위 밖이다. 수동 이관이 필요하면 `ops/service.py`를 정지한 뒤 `active.json`의 `db/<dir>`(`postgres/` + `*.secret` 쌍)을 통합본의 `server/db/<id>`로 복사하고 `active.json`을 맞춘다.

---

## 8. 단계별 구현 순서, 확인 방법, 남은 결정

### 8.1 단계별 구현 순서와 확인 방법

| 단계 | 소유 영역과 핵심 작업 | 확인 방법 (통과 기준) |
|---|---|---|
| **1단계. 번들링·PG 슬림화·서명·공증 PoC** | `apps/desktop/scripts/prepare.mjs` 통합본 모드(`esbuild` `server.mjs`, `ops/build-server-release.mjs` 호출, `@embedded-postgres/darwin-arm64` `native/lib` 심볼릭 링크화 + `lipo -thin arm64`), `developer-id.mjs` 확장(PG 112개 + `@napi-rs/image` `.node` 안쪽부터 서명, 번들 내 `Frameworks/` vs `Resources/` 배치 확정), `tauri.integrated.conf.json`(`app.work-system.integrated`, XPC 서비스 ID 분리) | ① DMG 실제 크기 확인(목표 약 113 MB)<br>② `codesign --verify --deep --strict`, `xcrun notarytool submit`, `spctl -a -vv`, `syspolicy_check distribution` 통과<br>③ 격리(quarantine) 표시를 붙인 사본에서 내장 `server.mjs` + PG 기동, `/healthz` 200, 프로필 사진 업로드(`@napi-rs/image`), 기본 플러그인 3종 로드, macOS `sandbox-exec` 서버 플러그인 동작 확인 |
| **2단계. 내장 서버 생명주기·데이터 경로·`#1380` 가드** | `apps/desktop/src-tauri/src/embedded_server.rs` (데이터 루트 `app_data_dir()/server`, 고정 포트 `config.json`, 시작·`/healthz` 대기·`SIGTERM` 정상 종료), `host.rs`에 `WORK_SYSTEM_LOCAL_DATA_DIR` 분리 주입, `apps/server/src/installed-release.ts` 통합본 번들 경로 인식(`release = "integrated:<build>"`) | ① 통합 테스트: 시작→`/healthz`→정상 종료 뒤 고아 `postgres` 프로세스 0개 확인<br>② 개발 체크아웃·`psql`이 통합본 DB에 DDL 시도 시 `installedReleaseRefusal` 및 `ws_require_release`로 거절 확인<br>③ 클라이언트 전용 앱과 동시 실행 시 `.leases`·셸 상태·키체인 충돌 없음 확인 |
| **3단계. 첫 실행 자동 등록(`02 A-11`)과 LAN 접속(P-209 ①)** | 첫 실행 시 주소 입력 생략하고 `http://127.0.0.1:<port>`로 `setup.createOwner` 직행(`setupCodeRequired: false`), 소유자 생성 전 `127.0.0.1` → 생성 후 `0.0.0.0` 전환(또는 LAN 토글), LAN 주소(`<LocalHostName>.local` + IPv4) 계산, `Copy link`·초대 링크·`worksystem://` 별칭 매핑, `Info.plist`에 `NSLocalNetworkUsageDescription` 추가 | ① 통합본 첫 실행 → 소유자 만들기 → 첫 공용 모델 등록(`A-07`) → 셸 진입(`A-06`) 확인<br>② 같은 Wi-Fi의 두 번째 Mac 클라이언트 전용 앱이 초대 링크로 가입·로그인·실시간 메시지·파일 보기 통과<br>③ macOS 방화벽 ON 상태에서 팝업 타이밍·문구와 차단 시 안내 확인 |
| **4단계. 공개 주소 단일 관리와 Settings UI(P-209 ②, ④ 확장 자리)** | `public-origin.ts` 동적 `OriginPolicy` 교체(`WORK_SYSTEM_PUBLIC_URL` > DB > LAN > 요청 Origin), `mail.ts` 동적 조회, `server.getNetworkSettings`·`server.setPublicAddress` 명령(`packages/protocol` + `apps/server`), `Settings › Workspace › Server` 화면(Owner 전용, 디자이너 협업), `TunnelProvider` 자리(인터페이스) | ① 통합 테스트: 공개 주소 설정·변경·해제 시 **재시작 없이** 초대 링크, 메일 활성화·링크, `githubCallbackURL`, `resetMovedWebhookUrls`, `/plugins/oauth/callback`, `requestOrigin`/`Secure` 쿠키/`checkBrowserOrigin`이 일괄 변경됨을 확인<br>② `WORK_SYSTEM_PUBLIC_URL` 환경 변수 사용 서버(단독/Docker) 기존 테스트 전부 통과 |
| **5단계. 자동 갱신·적용 전 백업·자동 되돌림(P-209 ③, Q-60, `02 R-01`~`R-10`)** | `WORK_SYSTEM_UPDATE_FEED_URL` 빌드 주입, `worker.mjs` 통합본 모드(HTTPS 제한 리다이렉트 + `app.work-system.integrated` 서명 검증), `updates.rs`에 `active.json`/`previous.json`/`backups/`(7일)/`db-retired/` + APFS 복제(`cp -cRp`) + 후보 `.app` 사전 기동 검사(Probe) + 실패 시 무손실 유지 및 재시작 실패 롤백 구현 | ① 연속된 두 서명 통합본 릴리스(`0.1.N` → `0.1.N+1`, 스키마 열 추가 포함)로 정상 갱신·백업 생성·데이터 유지·`About` 버전 반영 확인<br>② 기동 실패하도록 만든 후보 릴리스에서 기존 DB·앱 무손실 유지 및 `install-error` + `Download installer` 확인<br>③ 디스크 여유 공간 부족 시 전환 중단 확인 |
| **6단계. 서명 설치본 종단간 인수 및 문서 갱신** | 두 대의 Mac에서 통합본 설치 → 소유자 생성 → LAN 초대 → 공개 HTTPS 주소 전환(터널/프록시) → 자동 갱신 → 클라이언트 전용 앱 공존까지 인수, `docs/architecture.md`·`ops/README.md` 업데이트 | 모든 인수 항목 통과 및 `docs/status.md` 기록 |

### 8.2 남은 결정 (PM에게 물을 것)

1. **통합본 앱 표시 이름과 아이콘**: 번들 ID는 `app.work-system.integrated`로 분리하되, `/Applications`와 Dock에 보이는 앱 이름을 `Work System Server.app`처럼 구별할지, 다른 이름(예: `Work System All-in-One`)으로 할지(아이콘 배지 구분 포함).
2. **LAN 초대 링크 기본 주소 형식**: DHCP IP 변경에 강한 `<LocalHostName>.local:<port>`(mDNS)를 기본값으로 두고 숫자 IPv4를 보조 복사로 둘지, 사내망 호환을 우선해 숫자 IPv4를 기본값으로 둘지.
3. **내장 터널 v0.1 포함 여부 (P-209 ④ 최종 판정)**: 보고함 `Gemini · 통합본 내장 터널 조사.md`에서 기준 ①~④를 모두 충족하는 후보가 없었으므로, v0.1은 P-209 기본안(LAN + 소유자 직접 입력 + 확장 자리)으로 닫을지, 소유자 Cloudflare 계정·도메인 입력을 전제로 한 `cloudflared` Named Tunnel 토큰 내장을 선택 기능으로 넣을지.
4. **공개 배포 주소 확정 (Q-60)**: 저장소 공개 전 임시 갱신 피드 주소와, 공개 후 GitHub Releases 자산 이름 규칙(`Work-System-Integrated-macOS-arm64.dmg`, `integrated-update.json`).
5. **공개 주소 변경 시 기존 구성원 등록 이전 범위**: 소유자가 LAN 주소로 팀원을 초대한 뒤 나중에 공개 HTTPS 주소를 설정할 때, v0.1에서는 팀원 재등록 안내로 둘지, 클라이언트 등록 키(`origin`) 이전 기능을 v0.1에 포함할지.
6. **Settings UI 위치·문구와 `02 R-10` 명세 개정**: `Settings › Workspace › Server` 새 섹션 신설(디자이너 요청 필요) vs `Workspace › General` 하단 배치 여부, 방화벽·주소 변경 경고 문구, 그리고 `02 R-10`의 통합본 갱신 문장 개정 시점.
7. **클라이언트 전용에서 통합본 전환 시 기존 로컬 데이터 이관**: v0.1에서는 원격 워크스페이스 재등록 및 프로젝트 폴더 재연결 안내로 둘지, 일회성 로컬 데이터 가져오기 도구를 만들지.

### 통합본 서명 갱신 (02 R-08·R-11)

빌드 시 `WORK_SYSTEM_UPDATE_FEED_URL`로 HTTPS 갱신 정보 주소를 고정한다. 저장소 공개 전에는 운영 다운로드 주소를 쓰며, 공개 뒤에는 GitHub Releases의 주소를 지정할 수 있다. 등록한 워크스페이스의 주소와 무관하다. 릴리스 담당은 통합 DMG를 `Work-System-Integrated-macOS-arm64.dmg`로 준비하고 `apps/desktop/scripts/sign-release.mjs --integrated`로 만든 `integrated-update.json`과 같은 위치에 둔다. 게시 전에 `verify-release.mjs --integrated <정보 디렉터리> <새 DMG> <이전 통합 DMG>`로 서명과 자격 증명 서비스의 연속성을 확인한다.

통합 앱은 편집 상태 저장과 후보 서명 검증 뒤 내장 서버를 멈춘다. 비공개 백업의 `update-backup.json`에 완료 시각과 대상 빌드를 기록하고, 별도 사본으로 후보의 DB 이관과 정상 종료를 확인한 뒤 앱을 교체한다. 백업과 후보 검사가 실패하면 기존 DB로 서버를 다시 시작한다. About에서 원인을 확인하고 같은 빌드로 다시 시도할 수 있다. 교체에 성공한 경우 앱 옆 비공개 스테이징 디렉터리에 이전 서명 앱이 남는다. 이전 앱이 현재 DB와 호환될 때는 앱만 복구하면 갱신 뒤 쓴 글도 유지된다. 백업 시점의 DB 복원은 이후 쓰기의 손실을 확인하고 운영자가 별도로 선택하는 작업이다.
