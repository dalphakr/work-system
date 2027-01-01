# Release metadata on GitHub Pages

[Release metadata](../.github/workflows/release-metadata.yml) rebuilds the product index when a release is published. Run **Release metadata → Run workflow → main** to refresh it after a store update or to bootstrap the existing release. It needs no website commit, publishing branch, personal token or store credentials.

## Endpoints

Use `https://dalphakr.github.io/work-system/latest.json` for a consistent snapshot. Its root has `schemaVersion: 1` and a `targets` object. Each key also has a direct JSON endpoint under the same base URL. Each individual file contains `schemaVersion`, `target` and the fields of that target's record.

| File | Product | Destination |
| --- | --- | --- |
| `desktop.json` | Mac client | Original DMG |
| `integrated.json` | Mac app with server | Original DMG |
| `docker.json` | Docker server | Original source archive |

Each record has a numeric three-part `version`, `tag`, canonical `url` and full source `commit`. GitHub downloads also have a lowercase hexadecimal `sha256`. Pages serves only JSON. The Mac updaters continue to use the [signed GitHub Latest feeds](release-mac.md#versioning-and-automatic-updates).

## Publishing and recovery

1. A repository administrator selects **GitHub Actions** as the Pages source once. Restrict the `github-pages` environment to approved release tags and `main` for manual refreshes. Keep immutable releases enabled. The workflow makes no changes to those settings.
2. Use the [release driver](release-mac.md) to publish one or more products together. The generator reads all pages of repository release history. It accepts stable, immutable `Work System x.y.z` releases with matching `vx.y.z` tags and commit IDs. Only `v0.1.1711` can omit `release-targets.json`.
3. The generator checks the original release for each entry, the uploaded asset digests and sizes, the complete `SHA256SUMS` list and the two signed manifests with the app's public key. It compares carried files with every subsequent compatibility bundle. The [publisher](release-github.mjs) separately downloads and hashes the public archives. An inconsistent or stale bundle stops deployment.
4. Verify `latest.json` and the individual endpoints against the release manifest. A one-product release must leave the other approved records unchanged. Check that both GitHub Latest feeds still point to the corresponding versioned installers.

The workflow serializes generation and deployment together. A queued run rebuilds from current history, even if its event is older. It retries if the snapshot moves during verification. A failed generation leaves the previous deployment in place. After fixing a failure, dispatch a fresh run from `main`. A deployment retry alone cannot reuse another attempt's artifact.

## Store releases

Leave all three approval variables unset during testing. Signing, TestFlight, internal testing and store submission do not qualify. A target without a confirmed public release has no JSON file or index entry. The workflow makes no store requests for targets without eligible approvals.

For a separately authorized public launch, use one immutable, asset-free GitHub release per store version. The source commit must be the full SHA and the tag must resolve to it. Use the existing release publisher's account and permissions. Keep test binaries out of GitHub Releases.

| Target | Tag | Exact title | Repository Actions variable |
| --- | --- | --- | --- |
| `iphone` | `iphone-vX.Y.Z` | `Work System for iPhone X.Y.Z` | `PUBLIC_IPHONE_RELEASE_IDS` |
| `ipad` | `ipad-vX.Y.Z` | `Work System for iPad X.Y.Z` | `PUBLIC_IPAD_RELEASE_IDS` |
| `android` | `android-vX.Y.Z` | `Work System for Android X.Y.Z` | `PUBLIC_ANDROID_RELEASE_IDS` |

1. Verify the exact public production listing in the Korean storefront. Apple lookup must return the corresponding bundle (`app.work-system.mobile` or `app.work-system.ipad`), version, numeric App Store ID, Apple listing URL and a release date that has passed. For `app.worksystem.mobile`, put `Work System X.Y.Z (0123456789ab)` on the first line of the English **What's new** text, using the first 12 lowercase hexadecimal characters of the source commit. The Google Play check requires both the canonical package URL and this version and build marker in the public release notes. A missing marker or unexpected listing format cannot confirm a release.
2. Prepare the matching GitHub draft. Check its ID, title, source commit, tag and empty asset list. Record the current compatibility release ID from `GET /repos/dalphakr/work-system/releases/latest`. A repository administrator adds the approved numeric draft ID to the corresponding Actions variable. Keep the previous approved ID during propagation. Multiple IDs use commas.
3. Publish that draft with `PATCH /repos/dalphakr/work-system/releases/{id}` and the exact body below. Always supply the string `"false"` for `make_latest`. Confirm that GitHub Latest still has the compatibility release ID and both signed feeds. The Pages job has read-only repository access and will refuse a store release in the Latest position.

```json
{ "draft": false, "prerelease": false, "make_latest": "false" }
```

Only the approved release matching the current public listing is eligible. An absent listing or version mismatch omits the entry. Transport failures abort publication. After a listing propagates or an approval changes, refresh from `main`. To withdraw a target, clear its approval variable and refresh.

## Local checks

Run `python3 scripts/run-exclusive.py --slot node --test ops/release-metadata.test.mjs` for isolated release, concurrency, integrity and store fixtures. Run `python3 scripts/run-exclusive.py --slot actionlint .github/workflows/release-metadata.yml` for the workflow. Neither check publishes anything.
