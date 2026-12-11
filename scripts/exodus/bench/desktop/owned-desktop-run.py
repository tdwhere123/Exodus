"""Optional Linux outer deadline for one benchmark invocation; never signal a group or an arbitrary PID."""

import argparse
import ctypes
import os
import shutil
import signal
import stat
import subprocess
import sys
import time
from pathlib import Path


def direct_owned(pid):
    try:
        parts = Path(f"/proc/{pid}/stat").read_text().rsplit(")", 1)[1].split()
        return parts[19] if int(parts[1]) == os.getpid() else None
    except (FileNotFoundError, ProcessLookupError, PermissionError):
        return None


def signal_direct_children(sig):
    # Read PPID/start only. The supervisor is a fresh child subreaper with one owned invocation.
    for item in Path("/proc").iterdir():
        if not item.name.isdecimal():
            continue
        pid = int(item.name)
        before = direct_owned(pid)
        if before is None:
            continue
        try:
            fd = os.pidfd_open(pid)
        except ProcessLookupError:
            continue
        try:
            if direct_owned(pid) == before:
                signal.pidfd_send_signal(fd, sig)
        except ProcessLookupError:
            pass
        finally:
            os.close(fd)


def childless():
    while True:
        try:
            if os.waitpid(-1, os.WNOHANG)[0] == 0:
                return False
        except ChildProcessError:
            return True


def supervise(argv, limit, env=None):
    # This is a dedicated outer process, never the app, a shared runner, or an imported service.
    if not childless() or not hasattr(os, "pidfd_open") or not hasattr(signal, "pidfd_send_signal"):
        raise RuntimeError("Linux child subreaper and pidfd required")
    if ctypes.CDLL(None, use_errno=True).prctl(36, 1, 0, 0, 0) != 0:
        raise RuntimeError("Linux child subreaper unavailable")
    child_env = {**(os.environ if env is None else env), "EXODUS_BENCH_SUPERVISOR_PID": str(os.getpid())}
    stage_enabled = child_env.get("EXODUS_BENCH_STAGE_FD") == "3"
    if stage_enabled:
        target = os.fstat(3)
        if not stat.S_ISREG(target.st_mode) or target.st_uid != os.getuid() or target.st_mode & 0o077 or target.st_nlink != 1:
            raise RuntimeError("Private owned stage receipt required")
    child = subprocess.Popen(argv, env=child_env, start_new_session=True,
                             pass_fds=(3,) if stage_enabled else (),
                             stderr=subprocess.DEVNULL if stage_enabled else None)
    failed = False
    try:
        try:
            code = child.wait(timeout=limit)
        except subprocess.TimeoutExpired:
            failed, code = True, 124
    finally:
        if not childless():
            failed = True
            for sig, grace in [(signal.SIGTERM, 1.0), (signal.SIGKILL, 1.5)]:
                until = time.monotonic() + grace
                while time.monotonic() < until and not childless():
                    signal_direct_children(sig)
                    time.sleep(0.02)
                if childless():
                    break
            else:
                raise RuntimeError("Owned descendants remain after bounded cleanup")
    if failed:
        print("Benchmark failed bounded shutdown; do not accept any emitted measurement.", file=sys.stderr)
    return code or (1 if failed else 0)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--seconds", type=int, required=True)
    parser.add_argument("--runner", required=True, help="Reviewed local desktop benchmark module")
    parser.add_argument("args", nargs=argparse.REMAINDER)
    o = parser.parse_args()
    directory = Path(__file__).resolve().parent
    runner = Path(o.runner).resolve(strict=True)
    if not 1 <= o.seconds <= 1800 or runner.parent != directory or runner.suffix != ".mjs":
        parser.error("Expected a local desktop benchmark module and 1–1800s deadline")
    node = shutil.which("node")
    if node is None:
        parser.error("Pinned Node runtime required")
    def stop(*_):
        raise SystemExit(143)
    signal.signal(signal.SIGTERM, stop)
    args = o.args[1:] if o.args[:1] == ["--"] else o.args
    sys.exit(supervise([node, str(runner), *args], o.seconds))
