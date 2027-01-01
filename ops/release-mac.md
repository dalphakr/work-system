# Release the Mac apps and Docker server

Use a clean checkout of public `main` on the Apple silicon release Mac. The driver builds in a separate clone. It leaves installed apps, workspaces and server data alone.

| Command | Result |
| --- | --- |
| `pnpm release:mac` or `pnpm release:mac --plan` | Show the local commit, proposed tag, selected products, public main, Latest, conflicts and output directory. |
| `pnpm release:mac --build-only` | Build all three products, sign and notarize the two Mac installers, verify their signing continuity and generate checksums. No release manifest signing or GitHub publication. |
| `pnpm release:mac --publish --targets=desktop,integrated,docker` | Build and sign both apps and their update manifests. Hand the three products to GitHub Actions for publication. |
| `pnpm release:mac --publish --targets=integrated` | Release Work System Server for Mac. Keep the Mac client and Docker server at their previous versions. |
| `pnpm release:mac --publish --targets=desktop,docker` | Release the Mac client and Docker server. Keep Work System Server for Mac at its previous version. |

All modes accept a comma-separated subset of `desktop`, `integrated` and `docker`. Omitting `--targets` selects all three. Empty, repeated and unknown names fail before any GitHub access. A partial build-only run produces only the selected products, notices and checksums. Its output directory includes the selection. A push or pull request never publishes a release. Publication runs only on explicit dispatch.

## Versioning and automatic updates

The first public commit corresponds to `0.1.1665`. Each subsequent first-parent commit advances the patch number by one. Every publication needs a newer commit on main and an unused `v{version}` tag. Combine products in one command to ship them from the same commit. A product can skip version numbers while other products advance.

GitHub Latest always contains both DMGs, both signed feeds and the Docker source archive. Each selected product takes the new version and commit. For every unselected product the publisher retrieves the original files from their immutable tag, verifies them and includes them byte for byte in the new release. The signed build remains the first 12 digits of the original commit. The first migration reads the common tag and commit from `v0.1.1711`. Every later bundle requires its own [release-targets.json](https://github.com/dalphakr/work-system/releases/latest/download/release-targets.json).

| Installed app | Signed feed on GitHub Latest | Installer at the signed version's tag |
| --- | --- | --- |
| Work System | [desktop-update.json](https://github.com/dalphakr/work-system/releases/latest/download/desktop-update.json) | `Work-System-macOS-arm64.dmg` |
| Work System Server | [integrated-update.json](https://github.com/dalphakr/work-system/releases/latest/download/integrated-update.json) | `Work-System-Integrated-macOS-arm64.dmg` |

Existing updaters continue to verify their own signed feed and download the DMG from `releases/download/v{signed version}/`. A Docker-only release therefore offers neither Mac app an update. Work System 0.1.1685 and earlier needs a one-time [manual client upgrade](https://github.com/dalphakr/work-system/releases/latest/download/Work-System-macOS-arm64.dmg). Work System Server 0.1.1675 and earlier needs a one-time [manual integrated upgrade](https://github.com/dalphakr/work-system/releases/latest/download/Work-System-Integrated-macOS-arm64.dmg). Workspace compatibility still depends on the running server and its minimum client version. A workspace cannot select an update.

The publisher uses the release manifest to verify carried products. The manifest has `schemaVersion: 1` and a `targets` object keyed by product. Each record has `version`, `tag`, the canonical per-tag release download `url`, lowercase hexadecimal `sha256` without a prefix and the full 40-character `commit`. The index is included in `SHA256SUMS`. The Docker download is [Work-System-Server-Docker.tar.gz](https://github.com/dalphakr/work-system/releases/latest/download/Work-System-Server-Docker.tar.gz). Its Dockerfile defaults match the Docker record.

## Release Mac and access

- Use macOS 15 or later, Xcode and its command-line tools, Apple silicon Rust, Python 3, Node 22.24.0 or later, the pinned pnpm and GitHub CLI. Keep the same GitHub account throughout. Publishing requires active `dalphakr` membership, permission to read it (`read:org`), repository write access and permission to create release tags. The publisher checks the numeric organization and user IDs, draft author and uploaders. The same account needs permission to run the publication workflow. The runner uses its short-lived repository token with only contents write access. Never copy an Apple credential, a signing key or a publisher token to Actions.
- Set `WORK_SYSTEM_DEVELOPER_ID` to the full Developer ID Application certificate name. Even Docker-only publication checks the Developer ID team and credential service signatures in the carried apps. It does not sign or notarize either app.
- When building a Mac app, set `WORK_SYSTEM_NOTARY_PROFILE` to the existing notarytool profile. Set `WORK_SYSTEM_NODE_PREFIX` to a directory containing `bin/node` and `LICENSE` that passes the [runtime check](node/check-macos-runtime.sh).
- Keep `WORK_SYSTEM_RELEASE_HOME` on the release Mac for outputs and the Cargo cache. It defaults to `dist/releases`. When moving machines preserve `target/credential-service` and `target/integrated-credential-service`. A changed credential service signature stops the release.
- To publish a newly built Mac app, the owner-only key at `~/Library/Application Support/Work System Release Signing/ed25519.pem` must match `apps/desktop/release/public.pem`. Keep private keys and Apple credentials on the signing Mac. Build-only and Docker-only runs do not use the update signing key.

## Publish and verify

1. Review [distribution compliance](compliance/README.md) and the intended main commit. Use a full public history and fast-forward with `git pull --ff-only`. Run `pnpm release:mac --plan` with the intended selection. Run a single publisher at a time.
2. Execute the matching `--publish` command once. The driver checks the previous immutable release, tag commit, GitHub asset digests, checksums and signed feeds. It checks the Mac product, protocol, feed, embedded public key, build, installer size and SHA-256. Newly built apps must also pass the distribution checks and the integrated app's native PostgreSQL checks.
3. The signing machine uploads the new products and manifests, checksums, notices and corresponding sources to a draft. It rechecks active membership, write access, the original Latest, the uploader of every new asset and the source commit. An authorized publisher reserves a protected annotated tag that binds the draft, uploader, selected products, source, previous release and hash of the complete file list. The runner cannot create, move or delete the protected tag.
4. The driver dispatches [Publish verified release](../.github/workflows/release.yml) from main. The signing machine can go offline once GitHub accepts the dispatch. The command ends at handoff. Check the workflow and public release to confirm publication. The same publisher must run it. The runner verifies the tag, account, main, draft and file identities. It reads unchanged files from their original immutable tags, checks embedded feed signatures, reconstructs the manifest and compares all digests with the protected record. It uploads only the missing unchanged files.
5. The complete draft contains twelve assets. Alongside the three products, two feeds, version index and checksums it includes `LICENSE`, `NOTICE`, `THIRD-PARTY-NOTICES.txt`, `sbom.cdx.json` and `Work-System-Third-Party-Sources.tar.gz` for the current commit. The release notes link the original notices, SBOM and sources for carried products. Both apps expose their bundled notices under Licenses and Notices. Docker includes them under `/app/licenses`. Corresponding sources include legacy GNU libiconv and MPL components.
6. Before promotion the runner rechecks repository access, all draft files, main, the protected tag and the original Latest. Only carried files may come from the Actions bot. The local publisher checks repository immutability when it has administrative access. The runner verifies immutability after promotion. The final download check hashes each public Latest asset and all three original per-tag product downloads without authentication.

## Recover from an interruption

If a local upload stops before tag creation, inspect the draft and local output before retrying. Never overwrite a tag. If dispatch fails after tag creation, the original publisher can run `gh workflow run release.yml --ref main --raw-field tag=TAG` with the exact reserved tag. A stopped upload on the runner can resume this way while the verified draft, main and Latest are unchanged. Already uploaded carried files must match the original digests and the Actions bot identity. If main or Latest changed, stop and plan a new release from current main. Never dispatch a second publication while one is pending.

If immutability or a public download check fails after promotion, the release may already be live. Compare [Latest](https://github.com/dalphakr/work-system/releases/latest), its checksums, the product index and the original tagged releases before retrying. Have a repository administrator investigate any unlocked release.

## Choose products in one checkout

Run `pnpm release:products --plan --targets=desktop,integrated,docker,iphone,ipad,android` on the commit you intend to ship. Any nonempty subset is valid. The plan reads each selected native project’s own version and build number. Change the two matching Xcode configurations or the Gradle application version only for a target that needs a new build.

Use `--stage` to prepare the selected outputs. With `--publish`, only the selected Mac and Docker products publish to GitHub Releases. Phone and tablet selections collect test inputs in `$WORK_SYSTEM_RELEASE_HOME/internal/<commit>/<target>` in either mode. They never change Latest or submit anything to a store. The collector verifies successful main builds, workflow and artifact identity, the GitHub digest and the expected file. It creates a receipt for each archive and does not trigger a new CI run. Keep the original receipts. Use a fresh output root when restaging.

The Apple device archives require distribution signing before internal testing. For Android the CI debug APK is a smoke-test input. To prepare the non-debuggable test variant with notifications, use the dedicated test signing environment, configure `WORK_SYSTEM_ANDROID_GOOGLE_SERVICES_DEBUG` for the test application ID, build phone assets, then run `:app:assembleInternal` in the Android project. Verify version, application ID and signing continuity before distribution.

## Direct downloads

Link to `https://github.com/dalphakr/work-system/releases/latest/download/` followed by the exact installer or Docker archive filename. Use these links in both READMEs and on the website. They resolve directly to GitHub assets. A release needs no documentation commit, website build or client-side lookup. Keep the release page as an optional link to notes and checksums.

### Android test distribution

Use the same verified non-debuggable APK for Firebase App Distribution and a separate GitHub **prerelease**. Keep this build out of the Mac and Docker release. Use the app's native version and build number in the tag, for example `android-v0.1.1-test.3`. Check the APK's signing certificate against the previous Android test build before upload. Place the APK, LICENSE, NOTICE, THIRD-PARTY-NOTICES.txt from the APK and SHA256SUMS for these four files in a directory outside the checkout. Run `node ops/release-runner.mjs --stage-android DIRECTORY` from the clean tested main checkout with the Android SDK and JDK on PATH. After verifying the build, signing certificate and notices, it creates the draft and protected tag, then dispatches the same workflow. The runner repeats all checks and publishes with `prerelease=true` and `make_latest=false`.

Use the tag-specific link in the Android release notes. Confirm the direct download's checksum, the tag commit and the unchanged stable release ID and signed feeds. Never publish a debug APK or an Apple test archive. Apple test delivery stays in TestFlight.
