"""Supply the isolated workspace only to XCTest, never to the app target."""

import os
from pathlib import Path
import plistlib
import subprocess

products = Path(os.environ["MOBILE_DERIVED"]) / "Build" / "Products"
plan = next(products.glob("WorkSystem_*.xctestrun"))
configuration = plistlib.loads(plan.read_bytes())
# Schemes without a test plan generate a flat v1 xctestrun. Test plans use v2.
targets = [
    target for suite in configuration.get("TestConfigurations", [])
    for target in suite["TestTargets"]
] or [
    value for value in configuration.values()
    if isinstance(value, dict) and "TestBundlePath" in value
]
if not targets:
    raise ValueError("No simulator UI test targets were built")
suite = os.environ.get("MOBILE_IPHONE_SUITE")
if suite and suite not in ("PhoneFlow", "ReaderFlow", "RecoveryFlow"):
    raise ValueError("Unknown iPhone test suite")
fixture = {key: os.environ.pop(key) for key in [
    "MOBILE_TEST_ORIGIN", "MOBILE_TEST_PASSWORD",
    "MOBILE_OTHER_ORIGIN", "MOBILE_OTHER_PASSWORD",
]}
if "MOBILE_TEST_PEER" in os.environ:
    fixture["MOBILE_TEST_PEER"] = os.environ.pop("MOBILE_TEST_PEER")
for target in targets:
    target.setdefault("EnvironmentVariables", {}).update(fixture)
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
            *([f"-only-testing:WorkSystemUITests/{suite}"] if suite else []),
            "-resultBundlePath",
            os.environ["MOBILE_RESULTS"],
        ],
        check=True,
    )
finally:
    local.unlink(missing_ok=True)
