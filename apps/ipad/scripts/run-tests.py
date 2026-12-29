"""Give only the isolated UI test target the disposable server and test account."""
import os
from pathlib import Path
import plistlib
import subprocess

products = Path(os.environ["PAD_DERIVED"]) / "Build" / "Products"
plan = next(products.glob("WorkSystemPad_*.xctestrun"))
configuration = plistlib.loads(plan.read_bytes())
targets = [
    target for suite in configuration.get("TestConfigurations", [])
    for target in suite["TestTargets"]
] or [
    value for value in configuration.values()
    if isinstance(value, dict) and "TestBundlePath" in value
]
if not targets:
    raise ValueError("No iPad simulator UI test targets were built")
fixture = {key: os.environ.pop(key) for key in ["PAD_ORIGIN", "PAD_EMAIL", "PAD_PASSWORD"]}
for target in targets:
    target.setdefault("EnvironmentVariables", {}).update(fixture)
local = plan.with_name("PadIntegration.xctestrun")
try:
    local.write_bytes(plistlib.dumps(configuration))
    subprocess.run([
        "xcodebuild", "test-without-building", "-xctestrun", str(local),
        "-destination", "platform=iOS Simulator,id=" + os.environ["PAD_SIMULATOR_ID"],
        "-parallel-testing-enabled", "NO", "-resultBundlePath", os.environ["PAD_RESULTS"],
    ], check=True)
finally:
    local.unlink(missing_ok=True)
