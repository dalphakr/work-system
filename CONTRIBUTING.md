# Contributing to Work System

## Repository language

Use English for all contributions and discussions, including branch names, commit messages, issues, pull request titles and descriptions, reviews, comments, documentation, and release notes. Keep translations in their target language.

Use the Conventional Commits format for commit subjects and pull request titles (for example, `fix: preserve unsent messages when deletion fails`).

## Before you submit

By submitting an original contribution for inclusion in Work System, you offer it under the same [Elastic License 2.0](LICENSE) terms described in [NOTICE](NOTICE), unless a separate agreement applies. You retain your copyright. Make sure you have authority to contribute the work, including any necessary permission from your employer. See [GitHub's terms for contributions](https://docs.github.com/en/site-policy/github-terms/github-terms-of-service#6-contributions-under-repository-license).

For third-party material, follow its own license. If you copy or adapt code, prompts, icons or other assets, record the source project, original path, exact version or revision, destination and changes in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) in the same pull request. Preserve copyright and license texts, applicable NOTICE files and any required change notices. This also applies to registry components and patches that package inventories may miss. Resolve unclear rights before including an SDK, plugin or template.

## Pull requests

1. Search existing issues before opening one. For a security problem, use the [private reporting process](SECURITY.md).
2. Fork the repository and create a topic branch from the latest `main`. Keep the change focused on one problem.
3. Use Node.js 22.24.0 and the pnpm version in [package.json](package.json). Install dependencies with `pnpm install --frozen-lockfile` and run the checks for the packages you changed.
4. Open a pull request against `main`. Describe what changed, how you tested it and any limitations. Identify third-party material and any changes to notices. Use synthetic data for screenshots, fixtures and logs. Never include signing credentials, tokens or personal workspace data.

A maintainer must approve GitHub Actions runs from outside contributors. Dalpha organization members with write access and the appropriate repository ruleset permissions can update `main`, merge pull requests and create release tags. Merges use squash commits. [Official macOS releases](ops/release-mac.md) also require access to the signing environment.

## 기여 방법

별도 약정이 없다면 직접 만든 기여물은 [NOTICE](NOTICE)에 적힌 [Elastic License 2.0](LICENSE) 조건으로 제공합니다. 저작권은 기여자에게 남습니다. 회사의 허락이 필요한 경우를 포함해 기여할 권한을 확인해 주세요.

제3자 코드나 자료를 가져오면 같은 PR에서 [제3자 고지](THIRD_PARTY_NOTICES.md)에 원본 프로젝트와 경로, 버전이나 커밋, 적용 위치와 변경 사항을 기록하세요. 저작권·라이선스 원문과 필요한 NOTICE, 변경 고지를 보존하세요. SDK·플러그인·템플릿의 사용 권한이 불분명하면 먼저 확인하세요.

저장소를 포크하고 최신 `main`에서 작업 브랜치를 만드세요. 변경한 패키지를 검사한 뒤 `main`을 대상으로 PR을 열어 변경 이유, 검사 방법과 확인하지 못한 사항을 적어 주세요. 외부 기여자의 자동 검사는 관리자가 실행을 승인한 뒤 시작됩니다. 보안 문제는 [비공개 신고 절차](SECURITY.md)를 따라 주세요.

달파 조직에서 저장소 쓰기 권한과 보호 규칙상 권한이 있는 구성원은 `main` 반영, PR 병합과 릴리스 태그 생성을 할 수 있습니다. [macOS 공식 배포](ops/release-mac.md)에는 서명 환경도 필요합니다.
