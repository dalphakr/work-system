#!/bin/sh
# Called in a fresh build directory, with a clean environment and verified sources.
set -eu
SDKROOT="$(xcrun --sdk "$3" --show-sdk-path 2>/dev/null || xcrun --sdk macosx --show-sdk-path)"
export SDKROOT
test -f "$SDKROOT/usr/lib/libiconv.2.tbd"
export MACOSX_DEPLOYMENT_TARGET=15.0
export SOURCE_DATE_EPOCH=1796083200
export CC=clang CFLAGS=-O2
# Keep paths with spaces out of make variables and the recorded OpenSSL flags.
mkdir tools
cat > tools/clang <<'CLANG'
#!/bin/sh
exec /usr/bin/clang -arch arm64 -isysroot "$SDKROOT" -mmacosx-version-min=15.0 \
  -nostdinc -isystem "$RESOURCE/include" -isystem "$SDKROOT/usr/include" "$@"
CLANG
# No host .pc files. Let configure probe the SDK headers and link libraries.
cat > tools/pkg-config <<'PKG'
#!/bin/sh
test "$1" = --atleast-pkgconfig-version
PKG
chmod 700 tools/clang tools/pkg-config
export RESOURCE="$(/usr/bin/clang -print-resource-dir)"
export PATH="$PWD/tools:$PATH"
(
  cd "$1"
  /usr/bin/perl ./Configure darwin64-arm64 shared no-tests no-apps no-docs \
    --prefix=/usr --openssldir=/private/etc/ssl
  make -s -j1 build_generated
  # Use @rpath for install names only, never for provider search directories.
  make -s -j1 libdir=@rpath ENGINESDIR=/usr/lib/engines-3 MODULESDIR=/usr/lib/ossl-modules \
    libssl.3.dylib
)
(
  cd "$2"
  PKG_CONFIG=pkg-config ./configure --quiet --prefix=/usr --enable-shared --disable-static --without-python \
    --with-iconv --with-zlib --with-xpath
  make -s -j1 libxml2.la
  # Relink the upstream PIC objects with the same ID and ABI as embedded Postgres.
  clang -dynamiclib -install_name @rpath/libxml2.16.dylib \
    -compatibility_version 18.0.0 -current_version 18.4.0 \
    -o libxml2.16.dylib .libs/*.o -liconv -lz
)
