"""Order resource-intensive commands across worktrees (P-198, P-202).

Without options a command takes the single verification lock. Browser checks,
Storybook, signed app runs and packaging use it. With --slot a command takes one
of two shared slots instead. Installs, type checks, lint, tests and builds use
them. At most three heavy commands run on the Mac at once.

The limits only order commands. Below LOW_MEMORY_LEVEL the slots admit nothing,
but a waiting --slot command still runs when no other heavy command runs, so one
heavy command always runs. Signed candidate acceptance and publishing pass
--priority so they take the verification lock before ordinary waiters. A lock or
slot is released as soon as every process holding it exits.
"""

import fcntl
import os
import pwd
import subprocess
import sys
import time
from pathlib import Path

# Set for the command and its children, which inherit the lock or the slot.
HELD = "WORK_SYSTEM_VERIFICATION_LOCK_HELD"
SLOT_HELD = "WORK_SYSTEM_HEAVY_SLOT_HELD"
SLOTS = 2
LOW_MEMORY_LEVEL = 35
POLL_SECONDS = 2
REPORT_SECONDS = 60
LONG_WAIT_SECONDS = 600
DIRECTORY = Path.home() / "Library" / "Caches" / "work-system"
LOCK_PATH = DIRECTORY / "verification.lock"
SLOT_PATHS = [DIRECTORY / f"heavy-slot-{index}.lock" for index in range(SLOTS)]
USAGE = "Usage: python3 scripts/run-exclusive.py [--slot | --priority] COMMAND [ARG...]"
# The header segment a PostgreSQL postmaster creates with shmget.
POSTGRES_SEGMENT_BYTES = 56


def memory_level():
    result = subprocess.run(
        ["sysctl", "-n", "kern.memorystatus_level"],
        capture_output=True,
        text=True,
    )
    if result.returncode != 0 or not result.stdout.strip().isdigit():
        return LOW_MEMORY_LEVEL
    return int(result.stdout)


def remove_orphan_segments():
    """Remove SysV segments a killed postmaster left behind.

    A postmaster that dies by SIGKILL keeps its 56-byte header segment. The Mac
    allows 32 segments (kern.sysv.shmmni), and once they fill up every new
    PostgreSQL fails with shmget ENOSPC. A segment is removed only when this user
    owns it, no process is attached and its creator is gone, so running servers,
    including the production one, keep theirs.
    """
    result = subprocess.run(["ipcs", "-mpa"], capture_output=True, text=True)
    if result.returncode != 0:
        return
    user = pwd.getpwuid(os.getuid()).pw_name
    for line in result.stdout.splitlines():
        # T ID KEY MODE OWNER GROUP CREATOR CGROUP NATTCH SEGSZ CPID LPID ...
        fields = line.split()
        if len(fields) < 11 or fields[0] != "m" or fields[4] != user:
            continue
        if fields[8] != "0" or fields[9] != str(POSTGRES_SEGMENT_BYTES):
            continue
        try:
            os.kill(int(fields[10]), 0)
            continue
        except ProcessLookupError:
            pass
        except PermissionError:
            continue
        subprocess.run(["ipcrm", "-m", fields[1]], capture_output=True)


def take(path):
    """Return the open file holding the lock at path, or None if it is busy."""
    file = path.open("a")
    try:
        fcntl.flock(file, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        file.close()
        return None
    return file


def holder(path):
    """Describe who holds the lock at path, or None if it is free."""
    file = take(path)
    if file is not None:
        file.close()
        return None
    try:
        return path.read_text().strip() or "an unnamed command"
    except OSError:
        return "an unnamed command"


def priority_waiting():
    for marker in DIRECTORY.glob("priority-*.wait"):
        pid = int(marker.stem.removeprefix("priority-"))
        if pid == os.getpid():
            continue
        try:
            os.kill(pid, 0)
        except ProcessLookupError:
            marker.unlink(missing_ok=True)
            continue
        except PermissionError:
            pass
        return True
    return False


def take_verification_lock(priority):
    if not priority and priority_waiting():
        return None
    return take(LOCK_PATH)


def take_slot():
    """Take a shared slot, or the verification lock when memory is low and
    no other heavy command runs."""
    if memory_level() >= LOW_MEMORY_LEVEL:
        for path in SLOT_PATHS:
            file = take(path)
            if file is not None:
                return file, SLOT_HELD
        return None
    lock = take_verification_lock(priority=False)
    if lock is None:
        return None
    if any(holder(path) for path in SLOT_PATHS):
        lock.close()
        return None
    return lock, HELD


def describe_slot_wait():
    level = memory_level()
    running = "; ".join(text for text in [holder(LOCK_PATH), *map(holder, SLOT_PATHS)] if text) or "nothing"
    if level < LOW_MEMORY_LEVEL:
        return f"memory level {level} below {LOW_MEMORY_LEVEL}; running: {running}"
    return f"a heavy slot; running: {running}"


def describe_lock_wait():
    text = f"the verification lock held by {holder(LOCK_PATH) or 'nobody'}"
    if priority_waiting():
        text += ", behind a --priority command"
    return text


def wait(take_once, describe, command):
    started = time.monotonic()
    reported = started
    logged = False
    while True:
        taken = take_once()
        if taken is not None:
            return taken
        time.sleep(POLL_SECONDS)
        now = time.monotonic()
        if now - reported < REPORT_SECONDS:
            continue
        reported = now
        message = f"run-exclusive: waiting {int((now - started) // 60)} min for {describe()}"
        print(message, file=sys.stderr, flush=True)
        if now - started >= LONG_WAIT_SECONDS and not logged:
            logged = True
            with (DIRECTORY / "long-waits.log").open("a") as log:
                log.write(f"{time.strftime('%Y-%m-%d %H:%M:%S')} pid {os.getpid()} {' '.join(command)}: {message}\n")


def main():
    arguments = sys.argv[1:]
    mode = arguments[0] if arguments[:1] in (["--slot"], ["--priority"]) else None
    if mode:
        arguments = arguments[1:]
    if not arguments:
        sys.exit(USAGE)
    if os.environ.get(HELD) == "1" or (mode == "--slot" and os.environ.get(SLOT_HELD) == "1"):
        # A nested call, such as a script that takes the lock itself run under
        # run-exclusive, would wait on the lock its own parent holds forever.
        os.execvp(arguments[0], arguments)
    DIRECTORY.mkdir(parents=True, exist_ok=True)
    if mode == "--slot":
        lock, variable = wait(take_slot, describe_slot_wait, arguments)
    else:
        priority = mode == "--priority"
        marker = DIRECTORY / f"priority-{os.getpid()}.wait"
        if priority:
            marker.touch()
        lock = wait(lambda: take_verification_lock(priority), describe_lock_wait, arguments)
        marker.unlink(missing_ok=True)
        variable = HELD
    # Name the holder so waiting commands can say what they wait for.
    lock.truncate(0)
    lock.write(f"pid {os.getpid()} since {time.strftime('%H:%M:%S')}: {' '.join(arguments)} (in {os.getcwd()})\n")
    lock.flush()
    os.set_inheritable(lock.fileno(), True)
    os.environ[variable] = "1"
    remove_orphan_segments()
    os.execvp(arguments[0], arguments)


if __name__ == "__main__":
    main()
