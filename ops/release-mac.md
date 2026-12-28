# macOS 앱을 GitHub Releases에 게시하기

Apple Silicon Mac의 저장소 루트에서 실행한다. 서버에 있는 팀의 데이터나 기존 설치 앱은 건드리지 않는다. 공개 버튼을 누르는 대신 `--publish`를 지정하는 방식이다.

| 명령 | 결과 |
| --- | --- |
| `pnpm release:mac` | 로컬 커밋, 공개 main, 예상 버전과 Latest를 읽는다. |
| `pnpm release:mac --build-only` | 두 앱과 DMG의 Developer ID 서명, Apple 공증, 서명 연속성 검사, 서버 빌드 소스와 체크섬 생성을 실행한다. GitHub에는 게시하지 않는다. |
| `pnpm release:mac --publish` | Build and notarize both apps, sign each update manifest, verify the complete draft, publish it and check all public downloads. |

A push, pull request or development build does not publish a release. Use the same GitHub account throughout. It must be an active member of `dalphakr` with repository write access and permission to create release tags. The publisher checks the numeric organization and user IDs and requires every draft asset to have the same uploader as the draft author.

## Mac update sources

| Installed app | Signed manifest on GitHub Latest | DMG at the signed version's tag |
| --- | --- | --- |
| Work System | [desktop-update.json](https://github.com/dalphakr/work-system/releases/latest/download/desktop-update.json) | `Work-System-macOS-arm64.dmg` |
| Work System Server | [integrated-update.json](https://github.com/dalphakr/work-system/releases/latest/download/integrated-update.json) | `Work-System-Integrated-macOS-arm64.dmg` |

Work System 0.1.1685 and earlier needs a one-time [manual upgrade](https://github.com/dalphakr/work-system/releases/latest/download/Work-System-macOS-arm64.dmg) to a release containing the desktop feed. Work System Server 0.1.1675 and earlier needs a one-time [manual upgrade](https://github.com/dalphakr/work-system/releases/latest/download/Work-System-Integrated-macOS-arm64.dmg) to the GitHub feed. Download the app that matches your current installation.

Both apps verify their own signed metadata before downloading the versioned DMG. A workspace cannot select an update. Its server version and minimum client version still determine compatibility. The optional download link on the browser landing page is for manual installation only.

## 서명 Mac 준비

- macOS 15 이상, Xcode와 명령줄 도구, Apple Silicon용 Rust, Python 3, Node 22.24.0 이상, 저장소에 고정된 pnpm, GitHub CLI가 필요하다. `gh auth status`로 github.com의 로그인 계정을 확인한다. GitHub CLI에 인증된 계정은 조직 소속 조회 권한(`read:org`)과 저장소 쓰기 권한이 필요하다.
- `WORK_SYSTEM_DEVELOPER_ID`에는 이 제품의 Developer ID Application 인증서 이름 전체를, `WORK_SYSTEM_NOTARY_PROFILE`에는 기존 notarytool 프로필 이름을 지정한다. 개인 키와 Apple 인증 정보는 서명 Mac에 둔다.
- `WORK_SYSTEM_NODE_PREFIX`는 [기기 런타임 검사](node/check-macos-runtime.sh)를 통과하는 `bin/node`와 `LICENSE`가 있는 폴더다.
- `WORK_SYSTEM_RELEASE_HOME`은 출력과 Cargo 캐시를 보존할 로컬 폴더다. 기본은 `dist/releases`다. 서명 Mac을 옮길 때는 기존 빌드의 `target/credential-service`와 `target/integrated-credential-service` 캐시를 같은 위치에 유지한다. 이전 공증 앱과 자격 서비스의 코드 서명이 다르면 게시를 중단한다.
- 게시하는 Mac에는 앱의 `apps/desktop/release/public.pem`과 짝인 기존 갱신 서명 키가 `~/Library/Application Support/Work System Release Signing/ed25519.pem`에 있어야 한다. 키는 소유자만 읽도록 보관한다. 빌드만 할 때는 이 키를 사용하지 않는다.

## 고지와 소스

[의존성 검사](compliance/README.md)를 통과한 뒤 게시한다. 통합형은 macOS SDK의 iconv를 사용하도록 libxml2를 빌드한다. 두 앱의 Licenses and Notices 메뉴에서 관련 문서를 열 수 있다. Docker의 고지는 `/app/licenses`에 있다. 소스 압축 파일에는 구버전 통합형에 쓰인 GNU libiconv의 원본과 서명, MPL 적용 요소의 소스를 넣는다.

## 게시 순서

1. 전체 Git 이력이 있는 신뢰하는 공개 저장소에서 검토한 main으로 이동해 `git pull --ff-only`를 실행한다. 공개 첫 커밋은 0.1.1665다. 첫 부모 경로에서 이후 커밋마다 패치 번호가 1씩 올라간다. 일부 커밋을 게시하지 않으면 번호가 건너뛸 수 있다.
2. `pnpm release:mac`로 대상 커밋과 버전을 확인한다. 변경 사항이 없는 체크아웃에서 `pnpm release:mac --publish`를 한 번 실행한다. 설치와 빌드는 별도 복제본에서 진행한다.
3. Check both app bundles for the correct product, feed and update protocol. Each manifest must match the expected product, DMG filename, version, build, file size and SHA-256. Publish eleven assets together, including both DMGs, both signed manifests, `Work-System-Server-Docker.tar.gz`, `LICENSE`, `NOTICE`, `THIRD-PARTY-NOTICES.txt`, `sbom.cdx.json`, `Work-System-Third-Party-Sources.tar.gz` and `SHA256SUMS`. The Docker source includes the release version and commit as build defaults.
4. GitHub가 릴리스 잠금 설정 조회를 관리자에게만 허용하므로 관리자 계정으로 실행하면 빌드 전과 공개 직전에 설정까지 확인한다. 일반 구성원은 저장소에서 활성화한 잠금 정책을 적용받는다. 모든 계정은 공개 직후 실제 최신 릴리스가 잠겼는지 확인한다. 잠기지 않았으면 이미 공개된 상태에서 오류로 중단하므로 관리자가 확인하기 전에는 다시 게시하지 않는다.
5. Verify the draft's commit, filenames, sizes and SHA-256 digests against the release candidate and recheck main. After publication, fetch every asset without authentication using the same `releases/latest/download` URLs as the site.

## 중단된 경우

- 이미 존재하는 버전, 내려간 버전 번호, 다른 main, 기존 초안과의 충돌은 게시하지 않는다. 초안 업로드가 실패하면 초안과 로컬 결과는 유지된다. 해당 버전의 초안과 로컬 출력 폴더를 확인한 뒤 보존할 파일을 따로 옮기고 실패한 시도의 초안만 정리한다. 새 실행은 기존 결과물을 덮어쓰지 않는다.
- 공개 후 다운로드 검증이 실패하면 릴리스가 이미 게시됐을 수 있다. 재실행 전에 [Latest](https://github.com/dalphakr/work-system/releases/latest)와 해당 릴리스의 체크섬을 대조한다.
