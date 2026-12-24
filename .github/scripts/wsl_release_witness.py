#!/usr/bin/env python3
"""Independent WSL release witness for an exact Windows release candidate.

The installer's readiness marker (.exodus-wsl-runtime-ready) records the digest of
whatever it extracted, so it can only vouch for itself. This witness instead takes
the expected digest from the unique CLI entry inside the verified archive bytes,
then compares it with the executable the live WSL Host is actually running.

Subcommands:
  expect  Verify an archive against its independently recorded SHA-256 and print
          the SHA-256 of its unique `<stem>/exodus` entry.
  probe   (runs inside the WSL distro) Compare the live Host executable with that
          expected digest and write one phase receipt.
"""

import argparse
import datetime
import gzip
import hashlib
import json
import os
import pathlib
import re
import sys
import tarfile

PHASES = ("cold-install", "restart", "same-version-replacement")
SHA256 = re.compile(r"^[a-f0-9]{64}$")
# Linux CLI release archives unpack to one `exodus-<version>-linux-<arch>` directory.
STEM = re.compile(r"^exodus-[0-9]+\.[0-9]+\.[0-9]+[-+0-9A-Za-z.]*-linux-(x64|arm64)$")
RECEIPT_SCHEMA = "exodus-wsl-release-receipt/1"


class WitnessError(Exception):
    pass


def sha256_file(path):
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for chunk in iter(lambda: handle.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


def require_sha(value, label):
    value = (value or "").strip().lower()
    if not SHA256.match(value):
        raise WitnessError(f"{label} is not a SHA-256 digest")
    return value


def normalize_member(name):
    while name.startswith("./"):
        name = name[2:]
    return name.rstrip("/")


def expected_cli_entry(archive, expected_archive_sha, sidecar=None):
    """Return (archive sha, entry name, entry sha) from the verified archive."""
    expected_archive_sha = require_sha(expected_archive_sha, "expected archive digest")
    archive = pathlib.Path(archive)
    if archive.is_symlink() or not archive.is_file():
        raise WitnessError("WSL archive is missing or not a regular file")
    actual = sha256_file(archive)
    if actual != expected_archive_sha:
        raise WitnessError("WSL archive does not match its independently recorded SHA-256")
    if sidecar is not None:
        sidecar = pathlib.Path(sidecar)
        if sidecar.is_symlink() or not sidecar.is_file():
            raise WitnessError("WSL archive SHA-256 sidecar is missing")
        recorded = sidecar.read_text().strip().lower().split()
        if not recorded or recorded[0] != actual:
            raise WitnessError("WSL archive SHA-256 sidecar does not match the archive")

    entries = []
    tops = set()
    try:
        with tarfile.open(archive, "r:gz") as tar:
            for member in tar:
                name = normalize_member(member.name)
                if not name:
                    continue
                tops.add(name.split("/")[0])
                if name.count("/") == 1 and name.endswith("/exodus"):
                    entries.append((name, member))
            if len(tops) != 1 or not STEM.match(next(iter(tops))):
                raise WitnessError(
                    "WSL archive must hold a single exodus-<version>-linux-<arch> directory"
                )
            if len(entries) != 1:
                raise WitnessError(
                    f"WSL archive must hold exactly one CLI entry <stem>/exodus, found {len(entries)}"
                )
            name, member = entries[0]
            if not member.isreg():
                raise WitnessError("WSL archive CLI entry is not a regular file")
            digest = hashlib.sha256()
            with tar.extractfile(member) as handle:
                for chunk in iter(lambda: handle.read(1 << 20), b""):
                    digest.update(chunk)
    except (tarfile.TarError, gzip.BadGzipFile, EOFError, OSError) as error:
        raise WitnessError(f"WSL archive could not be read: {error}") from error
    return actual, name, digest.hexdigest()


def read_record(home):
    record_path = home / "userdata" / "server-runtime.json"
    try:
        record = json.loads(record_path.read_text())
    except (OSError, ValueError) as error:
        raise WitnessError(f"WSL Host runtime record is unreadable: {error}") from error
    pid = record.get("pid") if isinstance(record, dict) else None
    if record.get("version") != 1 or not isinstance(pid, int) or isinstance(pid, bool) or pid <= 0:
        raise WitnessError("WSL Host runtime record has no valid version or pid")
    return record, pid


def probe(args):
    if sys.platform != "linux":
        raise WitnessError("probe must run inside the Linux WSL distro")
    if args.phase not in PHASES:
        raise WitnessError("unknown witness phase")
    archive_sha = require_sha(args.archive_sha, "archive digest")
    expected_cli = require_sha(args.expected_cli_sha, "expected CLI entry digest")
    home = pathlib.Path(args.home)
    if not home.is_absolute() or not home.is_dir():
        raise WitnessError("fixture EXODUS_HOME is not an absolute directory")
    runtime = home / "wsl-cli-runtime" / ("sha256-" + archive_sha)

    record, pid = read_record(home)
    proc_exe = pathlib.Path("/proc", str(pid), "exe")
    try:
        target = os.readlink(proc_exe)
    except OSError as error:
        raise WitnessError(f"recorded WSL Host pid is not a live readable process: {error}") from error
    if target.endswith(" (deleted)"):
        raise WitnessError("live WSL Host runs a deleted executable")
    running = pathlib.Path(target)
    expected_entry = runtime / "exodus"
    if running != expected_entry:
        raise WitnessError(
            "live WSL Host is not running the runtime staged from this archive "
            f"(running {running}, expected {expected_entry})"
        )
    # Hash the running image itself, not the path it was loaded from.
    running_sha = sha256_file(proc_exe)
    staged_sha = sha256_file(expected_entry)
    if running_sha != expected_cli:
        raise WitnessError(
            "running WSL Host executable differs from the CLI entry of the verified archive"
        )
    if staged_sha != expected_cli:
        raise WitnessError("staged WSL CLI entry differs from the verified archive")

    receipt = {
        "schema": RECEIPT_SCHEMA,
        "phase": args.phase,
        "result": "PASS",
        "product": args.product,
        "installerSha256": require_sha(args.installer_sha, "installer digest"),
        "archiveSha256": archive_sha,
        "expectedCliEntrySha256": expected_cli,
        "runningExecutableSha256": running_sha,
        "stagedExecutableSha256": staged_sha,
        "runningExecutable": str(running),
        "pid": pid,
        "serverVersion": record.get("serverVersion"),
        "recordedAt": datetime.datetime.now(datetime.timezone.utc).isoformat(),
    }
    if args.previous_receipt:
        previous = json.loads(pathlib.Path(args.previous_receipt).read_text())
        if previous.get("result") != "PASS":
            raise WitnessError("previous phase receipt did not pass")
        if args.phase == "restart" and previous.get("archiveSha256") != archive_sha:
            raise WitnessError("restart must run the same archive as the cold install")
        if args.phase == "same-version-replacement":
            if previous.get("archiveSha256") == archive_sha:
                raise WitnessError("same-version replacement must change the WSL archive")
            if previous.get("serverVersion") != record.get("serverVersion"):
                raise WitnessError("replacement changed the app version")
        receipt["previousPhase"] = previous.get("phase")
        receipt["previousArchiveSha256"] = previous.get("archiveSha256")
    elif args.phase != "cold-install":
        raise WitnessError("restart and replacement receipts require the previous phase receipt")
    out = pathlib.Path(args.out)
    out.write_text(json.dumps(receipt, indent=2, sort_keys=True) + "\n")
    print(
        "WSL release receipt: phase=%s archive=%s cli=%s running=%s pid=%s"
        % (args.phase, archive_sha, expected_cli, running_sha, pid)
    )


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    expect = commands.add_parser("expect")
    expect.add_argument("--archive", required=True)
    expect.add_argument("--expected-archive-sha", required=True)
    expect.add_argument("--sidecar")
    probe_parser = commands.add_parser("probe")
    probe_parser.add_argument("--home", required=True)
    probe_parser.add_argument("--archive-sha", required=True)
    probe_parser.add_argument("--expected-cli-sha", required=True)
    probe_parser.add_argument("--installer-sha", required=True)
    probe_parser.add_argument("--product", required=True)
    probe_parser.add_argument("--phase", required=True, choices=PHASES)
    probe_parser.add_argument("--previous-receipt")
    probe_parser.add_argument("--out", required=True)
    args = parser.parse_args(argv)
    try:
        if args.command == "expect":
            actual, name, cli = expected_cli_entry(
                args.archive, args.expected_archive_sha, args.sidecar
            )
            print(json.dumps({"archiveSha256": actual, "cliEntry": name, "cliEntrySha256": cli}))
        else:
            probe(args)
    except WitnessError as error:
        print(f"NOT_VERIFIED: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
