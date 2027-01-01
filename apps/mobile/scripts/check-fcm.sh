#!/usr/bin/env bash
# Compile the opt-in service on both variants and exercise real Android
# notification objects. These fixtures are never used for a published APK.
set -euo pipefail
cd "$(dirname "$0")/../android"
temp=$(mktemp -d "${TMPDIR:-/tmp}/work-system-fcm.XXXXXXXX")
trap 'rm -f "$temp/client.json"; rmdir "$temp"' EXIT
node - "$temp/client.json" <<'NODE'
const { writeFileSync } = require("node:fs");
const number = "100000000000";
writeFileSync(process.argv[2], JSON.stringify({
  project_info: { project_number: number, project_id: "work-system-test" },
  client: ["app.worksystem.mobile.debug", "app.worksystem.mobile"].map((package_name,index) => ({
    client_info: {
      mobilesdk_app_id: "1:" + number + ":android:" + String(index).repeat(24),
      android_client_info: { package_name },
    },
    api_key: [{ current_key: "A" + "0".repeat(38) }],
  })),
}), {mode: 0o600});
NODE
export WORK_SYSTEM_ANDROID_GOOGLE_SERVICES_RELEASE="$temp/client.json"
export WORK_SYSTEM_ANDROID_GOOGLE_SERVICES_DEBUG="$temp/client.json"
./gradlew --no-daemon --max-workers=2 :app:testDebugUnitTest :app:compileReleaseJavaWithJavac \
  :app:compileInternalJavaWithJavac :app:mergeDebugAssets :app:mergeReleaseAssets :app:mergeInternalAssets
for variant in debug release internal; do
    grep -q '^Android push notifications$' app/build/intermediates/assets/"$variant"/*/notices.txt
done
test -s app/build/test-results/testDebugUnitTest/TEST-app.worksystem.mobile.AndroidPushTest.xml
