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
    # Use the same account and server after a system appearance change.
    # This is a disposable simulator created by simulator.sh.
    if "PAD_ARTIFACTS" in os.environ:
        import time

        device = os.environ["PAD_SIMULATOR_ID"]

        def simctl(*args):
            subprocess.run(["xcrun", "simctl", *args], check=True)

        simctl("ui", device, "appearance", "dark")
        try:
            simctl("launch", device, "app.work-system.ipad")
            time.sleep(6)
            simctl("io", device, "screenshot",
                   str(Path(os.environ["PAD_ARTIFACTS"]) / "11-Restored-Dark.png"))
        finally:
            simctl("terminate", device, "app.work-system.ipad")
            simctl("ui", device, "appearance", "light")
finally:
    local.unlink(missing_ok=True)
