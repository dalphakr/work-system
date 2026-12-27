# Release inventory

The policy covers the pnpm bootstrap and workspace locks, the complete desktop Cargo lock and the native libraries shipped with PostgreSQL. Build-time and optional entries remain visible. Each release also records the package versions observed in the JavaScript bundles under `Contents/Resources/runtime/licenses/bundles`.

## Updating the inventory

Use Python 3.11 or later with PyYAML 6.0.3 and the Rust toolchain. From the repository root, run the following commands after changing a dependency.

```sh
python3 ops/compliance/inventory.py --npm ~/.cache/work-system/npm --cargo ~/.cache/work-system/crates
python3 ops/compliance/test_policy.py
python3 ops/compliance/policy.py
python3 ops/compliance/osv.py --macos
node ops/compliance/distribution.mjs /tmp/work-system-notices
```

The generator verifies registry archives against the lockfiles before reading notices. It does not run package scripts. The two package indexes identify each package's terms, scope, source URL, archive hashes and the identifiers of its notice texts. The reference files under attribution supplement packages that omit upstream notices, including sibling platform binaries. Check the actual upstream repository before adding a reference. Keep a revision and a URL for each exception. CI compares the inventory with both locks and validates the referenced texts. Use a fresh cache for an independent regeneration.

Review license choices before changing reviewed.json. Each decision is limited to one coordinate, declared expression and archive digest. For alternatives select the permissive option, including MIT or Apache-2.0 for r-efi. For conjunctions preserve every required text. A standalone GPL, LGPL, AGPL, SSPL, noncommercial, missing or unknown license fails review. New conditional or compound expressions fail until reviewed. A new immutable release must include the source archive, signed integrated manifest, licenses, notices and SBOM. Do not publish if a required notice is missing.

- The OFL font packages retain their notices. The renderer does not rename or sell font files independently.
- DOMPurify 3.5.2, included by Monaco Editor, uses the Apache-2.0 option. Its original license texts are in the npm notice index.
- caniuse-lite is used for build-time compatibility data. Its CC BY 4.0 source and terms are retained in the npm notice index. Preserve attribution to the Can I use contributors at https://caniuse.com/ when redistributing the data.
- The unmodified MPL crates and Lightning CSS sources are available in the release source archive. The Rust graph distinguishes normal dependencies from build dependencies and proc macros. The Mac updater verifies the installer separately.
- The frozen Rust dependency graph only exempts four recorded advisory identifiers when the affected crate is outside the Apple Silicon build. Recheck these before adding a platform. Run the scanner without --macos to report all advisories as blocking.
- The Mac rebuild uses the verified source URLs and hashes in ops/native/provenance.json, the SDK iconv headers and a macOS 15 deployment target. The signed bundle is checked again before publication. An offline builder can supply original archives in WORK_SYSTEM_NATIVE_SOURCES and WORK_SYSTEM_SOURCE_CACHE. Hash checks apply to both paths.

Linux uses its own @embedded-postgres packages. The Docker job starts PostgreSQL's version command in the final image and inspects runtime links and notices. System packages and the container's CLI are not part of the workspace lockfiles. Their distribution terms are carried by their packages. The OSV job is not a vulnerability scan of the entire container filesystem.
