# Source materials for prior macOS distributions

This folder concerns existing copies of the integrated app. The stand-alone Mac client does not contain PostgreSQL. Third-party licensing terms continue to apply to any copies in circulation, including those obtained before the project adopted ELv2. The project's license does not restrict rights granted by the relevant library licenses.

## Source access

- [Download the source archive](https://github.com/dalphakr/work-system/releases/latest/download/Work-System-Third-Party-Sources.tar.gz). It includes the unmodified GNU libiconv 1.19 source distribution, its upstream signature, and the source packages for the MPL components. The new integrated application no longer bundles GNU libiconv.
- [GNU libiconv 1.19 source](https://ftp.gnu.org/gnu/libiconv/libiconv-1.19.tar.gz) has SHA-256 `88dd96a8c0464eca144fc791ae60cd31cd8ee78321e67397e25fc095c4a19aa6`. The upstream [detached signature](https://ftp.gnu.org/gnu/libiconv/libiconv-1.19.tar.gz.sig) uses fingerprint `E0FFBD975397F77A32AB76ECB6301D9E1BBEAC08`. See the [library terms](libiconv-COPYING.LIB.txt), [GPL](libiconv-COPYING.txt), [installation instructions](libiconv-INSTALL.generic.txt) and [upstream notes](libiconv-README.txt).
- The library source offers LGPL 2.1 or later. Programs and build utilities in the GNU distribution can carry different terms. Preserve the notices in the individual source files. No part of that distribution is relicensed under ELv2.

## Reproducing the upstream library

With Apple command-line tools installed, use a separate writable build directory. Verify the archive before unpacking it.

```sh
echo '88dd96a8c0464eca144fc791ae60cd31cd8ee78321e67397e25fc095c4a19aa6  libiconv-1.19.tar.gz' | shasum -a 256 -c -
tar xf libiconv-1.19.tar.gz
cd libiconv-1.19
MACOSX_DEPLOYMENT_TARGET=15.0 ./configure --prefix="$PWD/install" --enable-shared
make
make check
make install
```

## Provenance and limits

The packaged library came from [EnterpriseDB's PostgreSQL 18.7 macOS binaries](https://get.enterprisedb.com/postgresql/postgresql-18.7-1-osx-binaries.zip) through the [Zonky repackaging procedure](https://github.com/zonkyio/embedded-postgres-binaries/blob/b6e29349eef4c7f11846d0dc9095f0ff68b68dd0/scripts/repack-postgres.sh) and [embedded-postgres](https://github.com/leinelissen/embedded-postgres/blob/5bff05230e324e2d81feaa3d04bedd57b525f50b/packages/downloader/src/index.ts). The npm archive version and its integrity value are recorded in each revision's pnpm lockfile. The distribution's [notices](../native/EnterpriseDB.txt) also cover components outside our application.

The instructions above build the upstream sources. The distributor's complete configuration, any distributor-specific patches, and a byte-for-byte reconstruction of the historical signed builds have not been established. A build of the library alone does not demonstrate that a replacement will load in an older signed application. For questions about materials for a specific build, include the release version in a [request to the maintainers](https://github.com/dalphakr/work-system/issues).

## Original shipped copies

The table identifies the old signed macOS integrated images and the signed libiconv file in each. The build identifier inside the first public binary predates the public source snapshot.

| Release | Embedded build | SHA-256 of libiconv.2.dylib |
| --- | --- | --- |
| 0.1.1665 | 690702d079e4 | `786df7379e8fd3cf0fe12ddfed55778daa3f14f676b5c655aadaedbaf5d728cc` |
| 0.1.1670 | 2856b93473d3 | `bc28d2e021745d123202be62e8d6b62af5a190622afd2bc5491276779f31d229` |
| 0.1.1675 | 21bef80ae6bd | `391ddbb8f7fa0b57ef7c77a4721f8d651bb423a172ebe99edff949b54678601b` |
