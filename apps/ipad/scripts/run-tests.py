"""Give only the isolated UI test target the disposable server and test account."""
from concurrent.futures import ThreadPoolExecutor
import os
from pathlib import Path
import plistlib
import subprocess
import sys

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
fixture["PAD_TEST_SUITE"] = os.environ["PAD_TEST_SUITE"]
for target in targets:
    target.setdefault("EnvironmentVariables", {}).update(fixture)
    # Each assertion attaches the exact screen it needs. Do not encode
    # an additional full-session movie of the disposable tablet.
    target["PreferredScreenCaptureFormat"] = "screenshots"
    target["SystemAttachmentLifetime"] = "keepNever"
local = plan.with_name("PadIntegration.xctestrun")
try:
    subprocess.run(
        ["bash", str(Path(__file__).with_name("boot-simulator.sh"))],
        check=True,
        timeout=600,
    )
    local.write_bytes(plistlib.dumps(configuration))
    device = os.environ["PAD_SIMULATOR_ID"]
    # XCUIDevice can acknowledge a change while the simulator scene stays
    # light. Drive the disposable simulator itself, then check the actual
    # rendered panes in XCTest. Only the two literal modes are accepted.
    def apply_appearance(mode):
        subprocess.run(["xcrun", "simctl", "ui", device, "appearance", mode], check=True, timeout=45)

    apply_appearance("light")
    args = [
        "xcodebuild", "test-without-building", "-xctestrun", str(local),
        "-destination", "platform=iOS Simulator,id=" + device,
        "-parallel-testing-enabled", "NO", "-resultBundlePath", os.environ["PAD_RESULTS"],
    ]
    # Keep consuming xcodebuild output while CoreSimulator applies a change.
    # Stopping the pipe can stall XCTest while it is producing a snapshot.
    changes = []
    with ThreadPoolExecutor(max_workers=1) as driver, subprocess.Popen(
        args, stdout=subprocess.PIPE, stderr=subprocess.STDOUT
    ) as process:
        for line in process.stdout:
            sys.stdout.buffer.write(line)
            sys.stdout.buffer.flush()
            if line.rstrip().endswith(b"PAD_TEST_DARK"):
                changes.append(driver.submit(apply_appearance, "dark"))
            elif line.rstrip().endswith(b"PAD_TEST_LIGHT"):
                changes.append(driver.submit(apply_appearance, "light"))
        if code := process.wait():
            raise subprocess.CalledProcessError(code, args)
    for change in changes:
        change.result()
finally:
    local.unlink(missing_ok=True)
