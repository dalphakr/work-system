# Contributing to Work System

1. Search existing issues before opening one. For a security problem, use the [private reporting process](SECURITY.md).
2. Fork the repository and create a topic branch from the latest `main`. Keep the change focused on one problem.
3. Run the checks for the packages you changed. Use the Node and pnpm versions in `package.json`. Install dependencies with `pnpm install --frozen-lockfile`.
4. Open a pull request against `main`. Describe what changed, how you tested it, and any limitations. Use synthetic data for screenshots, fixtures and logs. Never include signing credentials, tokens or personal workspace data.

A maintainer must approve GitHub Actions runs from outside contributors. Only the release maintainer, [@jin-su-choi](https://github.com/jin-su-choi), updates `main`, merges pull requests and creates release tags. Merged changes use squash commits.

## 기여 방법

저장소를 포크하고 최신 `main`에서 작업 브랜치를 만드세요. 변경한 패키지를 검사한 뒤 `main`을 대상으로 PR을 열어 변경 이유, 검사 방법과 확인하지 못한 사항을 적어 주세요. 외부 기여자의 자동 검사는 관리자가 실행을 승인한 뒤 시작됩니다. 보안 문제는 [비공개 신고 절차](SECURITY.md)를 따라 주세요.
