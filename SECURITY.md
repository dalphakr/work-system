# Security policy

## Report a vulnerability privately

Use [GitHub private vulnerability reporting](https://github.com/dalphakr/work-system/security/advisories/new) to contact the maintainers. If the form is unavailable, follow [GitHub's reporting guidance](https://docs.github.com/en/code-security/how-tos/report-and-fix-vulnerabilities/report-a-vulnerability/report-privately) and ask for a private contact in an issue without disclosing the vulnerability. Keep sensitive details out of public issues, pull requests and CI logs.

Include the affected version or commit, operating system, affected component, expected and observed behavior, and impact. For a dependency issue, include the package name, version and advisory identifier if known. Use a test workspace with synthetic data. Remove credentials, tokens, private repository URLs, personal information and workspace contents from logs and screenshots.

## Check a release

Download the macOS installers or Linux server build context from [Work System releases](https://github.com/dalphakr/work-system/releases/latest). Compare the file's SHA-256 digest with `SHA256SUMS` from the same release. Verify the Developer ID signature for a Mac installer and [keep macOS security checks enabled](https://support.apple.com/guide/security/gatekeeper-and-runtime-protection-sec5599b66df/web). Stop if the checksum or signature fails verification. Pull request artifacts are test builds.

For releases that provide them, use the [CycloneDX](https://cyclonedx.org/specification/overview/) software bill of materials (`sbom.cdx.json`) to identify dependency versions and `THIRD-PARTY-NOTICES.txt` to find their notices. Check [source attributions](THIRD_PARTY_NOTICES.md) for code adapted directly from other projects.

## 보안 문제 신고

[GitHub 비공개 취약점 신고](https://github.com/dalphakr/work-system/security/advisories/new)를 이용해 주세요. 양식이 열리지 않으면 공개 이슈에는 취약점 내용을 적지 말고 비공개 연락 방법만 문의하세요. 공개 PR과 CI 로그에도 민감한 내용을 남기지 마세요.

영향을 받는 버전이나 커밋, 운영체제, 구성 요소, 예상 동작과 실제 동작, 영향을 알려 주세요. 의존성 문제라면 확인한 패키지 이름과 버전, 보안 권고 번호도 적어 주세요. 시험용 워크스페이스와 가상 자료를 사용하고 화면과 로그에서 인증 정보, 비공개 저장소 주소, 개인정보와 워크스페이스 내용을 지워 주세요.

공식 설치 파일은 [최신 릴리스](https://github.com/dalphakr/work-system/releases/latest)에서 받으세요. 같은 릴리스의 `SHA256SUMS`와 대조하고 Mac 설치 파일은 Developer ID 서명을 확인하세요. 검증에 실패하면 설치를 중단하세요. 릴리스에 `sbom.cdx.json`과 `THIRD-PARTY-NOTICES.txt`가 있으면 각각 의존성 버전과 고지를 확인할 수 있습니다. 직접 가져온 코드의 출처는 [제3자 고지](THIRD_PARTY_NOTICES.md)에 있습니다.
