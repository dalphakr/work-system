"""Supply the isolated workspace only to XCTest, never to the app target."""

import os
from pathlib import Path
import plistlib
import subprocess

products = Path(os.environ["MOBILE_DERIVED"]) / "Build" / "Products"
plan = next(products.glob("WorkSystem_*.xctestrun"))
configuration = plistlib.loads(plan.read_bytes())
for suite in configuration["TestConfigurations"]:
    for target in suite["TestTargets"]:
        env = target.setdefault("EnvironmentVariables", {})
        for key in ["MOBILE_TEST_ORIGIN", "MOBILE_TEST_PASSWORD"]:
            env[key] = os.environ.pop(key)
local = plan.with_name("PhoneIntegration.xctestrun")
try:
    local.write_bytes(plistlib.dumps(configuration))
    subprocess.run(
        [
            "xcodebuild",
            "test-without-building",
            "-xctestrun",
            str(local),
            "-destination",
            "platform=iOS Simulator,id=" + os.environ["MOBILE_SIMULATOR_ID"],
            "-parallel-testing-enabled",
            "NO",
            "-resultBundlePath",
            os.environ["MOBILE_RESULTS"],
        ],
        check=True,
    )
finally:
    local.unlink(missing_ok=True)
