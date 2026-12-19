# Distribution notices

Work System's first-party terms are in LICENSE, NOTICE and TRADEMARK.md. THIRD_PARTY_NOTICES.md covers individually incorporated works. THIRD-PARTY-NOTICES.txt combines these attributions with the package license texts and native notices. The short references in each package index identify shared texts within that index.

The CycloneDX file sbom.cdx.json is a release inventory. It includes locked optional and build dependencies as well as runtime dependencies. The lock scope describes dependency paths. It does not imply that every package or every platform variant is installed. Mac bundles include a list of packages observed in their JavaScript bundles. Native and dynamically loaded components are also covered by the full inventory. System libraries have their own distribution terms.

For MPL 2.0 components, the unmodified sources can be obtained directly from the links in the package index and from the [source archive](https://github.com/dalphakr/work-system/releases/latest/download/Work-System-Third-Party-Sources.tar.gz). The archive includes the Rust source packages, including option-ext, and the [Lightning CSS source tree](https://github.com/parcel-bundler/lightningcss/tree/1d680fa14e9a089c92dc0929f869d6757ae91c30). The [MPL](https://www.mozilla.org/MPL/2.0/) governs those sources. The Work System license does not limit your rights in them. See the [older distribution materials](legacy/README.md) for information about previous binaries.

The Can I use contributors publish browser compatibility data at https://caniuse.com/ under CC BY 4.0. Work System uses caniuse-lite for build-time compatibility decisions.

The native notices include EnterpriseDB's complete supplier notice. Its coverage is broader than the shipped binary set. The macOS distribution uses Apple-provided iconv and UUID functions. It replaces the original libxml2 and OpenSSL binaries before signing. The included node runtime applies the OS information patch documented in ops/node. The database engine is PostgreSQL 18.7. See the source repository for the full recipes.

The Docker build uses Debian packages and the official Node image. The runtime retains system notices under /usr/share/doc and includes notices for its separately installed CLI. The Linux embedded PostgreSQL libraries have their own build and are not the macOS rebuilds.
