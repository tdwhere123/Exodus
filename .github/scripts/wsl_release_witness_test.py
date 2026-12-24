import io
import json
import os
import pathlib
import shutil
import subprocess
import sys
import tarfile
import tempfile
import unittest

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import wsl_release_witness as witness  # noqa: E402

SCRIPT = pathlib.Path(__file__).resolve().with_name("wsl_release_witness.py")
STEM = "exodus-0.1.0-linux-x64"


def sha(data):
    import hashlib

    return hashlib.sha256(data).hexdigest()


def make_archive(path, cli=b"#!/bin/sh\necho cli\n", extra=None, entries=None, stem=STEM):
    with tarfile.open(path, "w:gz") as tar:
        def add(name, data, kind=tarfile.REGTYPE, link=""):
            info = tarfile.TarInfo(name)
            info.type = kind
            info.linkname = link
            info.size = len(data) if kind == tarfile.REGTYPE else 0
            info.mode = 0o755
            tar.addfile(info, io.BytesIO(data) if kind == tarfile.REGTYPE else None)

        add(stem + "/", b"", tarfile.DIRTYPE)
        for name, data, kind, link in entries or [(stem + "/exodus", cli, tarfile.REGTYPE, "")]:
            add(name, data, kind, link)
        if extra is not None:
            add(stem + "/marker.txt", extra)
    return sha(path.read_bytes())


class ExpectTests(unittest.TestCase):
    def setUp(self):
        self.dir = pathlib.Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.dir)

    def test_expected_digest_is_the_unique_cli_entry(self):
        archive = self.dir / "wsl-runtime.tar.gz"
        archive_sha = make_archive(archive, cli=b"cli-bytes")
        sidecar = self.dir / "wsl-runtime.tar.gz.sha256"
        sidecar.write_text(archive_sha + "  wsl-runtime.tar.gz\n")
        actual, name, cli = witness.expected_cli_entry(archive, archive_sha, sidecar)
        self.assertEqual((actual, name, cli), (archive_sha, STEM + "/exodus", sha(b"cli-bytes")))

    def test_rejects_archive_digest_mismatch_and_bad_sidecar(self):
        archive = self.dir / "a.tar.gz"
        archive_sha = make_archive(archive)
        with self.assertRaises(witness.WitnessError):
            witness.expected_cli_entry(archive, "0" * 64)
        sidecar = self.dir / "a.sha256"
        sidecar.write_text("f" * 64)
        with self.assertRaises(witness.WitnessError):
            witness.expected_cli_entry(archive, archive_sha, sidecar)
        sidecar.unlink()
        with self.assertRaises(witness.WitnessError):
            witness.expected_cli_entry(archive, archive_sha, sidecar)

    def test_fails_closed_when_cli_entry_is_missing_ambiguous_or_a_link(self):
        cases = {
            "missing": [(STEM + "/client", b"x", tarfile.REGTYPE, "")],
            "ambiguous": [
                (STEM + "/exodus", b"x", tarfile.REGTYPE, ""),
                ("./" + STEM + "/exodus", b"y", tarfile.REGTYPE, ""),
            ],
            "symlink": [(STEM + "/exodus", b"", tarfile.SYMTYPE, "runtime/node")],
        }
        for label, entries in cases.items():
            with self.subTest(label):
                archive = self.dir / f"{label}.tar.gz"
                archive_sha = make_archive(archive, entries=entries)
                with self.assertRaises(witness.WitnessError):
                    witness.expected_cli_entry(archive, archive_sha)

    def test_rejects_unexpected_layout_and_corrupt_archive(self):
        archive = self.dir / "nested.tar.gz"
        archive_sha = make_archive(
            archive, entries=[("other/exodus", b"x", tarfile.REGTYPE, "")]
        )
        with self.assertRaises(witness.WitnessError):
            witness.expected_cli_entry(archive, archive_sha)
        corrupt = self.dir / "corrupt.tar.gz"
        corrupt.write_bytes(b"not a gzip")
        with self.assertRaises(witness.WitnessError):
            witness.expected_cli_entry(corrupt, sha(corrupt.read_bytes()))


@unittest.skipUnless(sys.platform == "linux", "probe reads /proc/<pid>/exe")
class ProbeTests(unittest.TestCase):
    def setUp(self):
        self.dir = pathlib.Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.dir)
        self.procs = []
        self.addCleanup(self.stop)

    def stop(self):
        for proc in self.procs:
            proc.kill()
            proc.wait()

    def stage(self, archive_sha, content, marker=None, version="0.1.0"):
        home = self.dir / "home"
        runtime = home / "wsl-cli-runtime" / ("sha256-" + archive_sha)
        runtime.mkdir(parents=True, exist_ok=True)
        entry = runtime / "exodus"
        if entry.exists():
            entry.unlink()
        shutil.copyfile("/bin/sleep", entry)
        if content is not None:
            entry.write_bytes(content)
        entry.chmod(0o755)
        (runtime / ".exodus-wsl-runtime-ready").write_text(
            (marker if marker is not None else sha(entry.read_bytes())) + "\n"
        )
        proc = subprocess.Popen([str(entry), "300"])
        self.procs.append(proc)
        (home / "userdata").mkdir(exist_ok=True)
        (home / "userdata" / "server-runtime.json").write_text(
            json.dumps({"version": 1, "pid": proc.pid, "port": 1, "serverVersion": version})
        )
        return home, entry

    def run_probe(self, home, archive_sha, expected_cli, phase="cold-install", previous=None, out=None):
        out = out or self.dir / f"{phase}.json"
        args = [
            sys.executable, str(SCRIPT), "probe", "--home", str(home),
            "--archive-sha", archive_sha, "--expected-cli-sha", expected_cli,
            "--installer-sha", "a" * 64, "--product", "b" * 40,
            "--phase", phase, "--out", str(out),
        ]
        if previous:
            args += ["--previous-receipt", str(previous)]
        result = subprocess.run(args, capture_output=True, text=True)
        return result, out

    def test_passes_when_running_program_matches_archive_cli_entry(self):
        archive_sha = "1" * 64
        home, entry = self.stage(archive_sha, None)
        result, out = self.run_probe(home, archive_sha, sha(entry.read_bytes()))
        self.assertEqual(result.returncode, 0, result.stderr)
        receipt = json.loads(out.read_text())
        self.assertEqual(receipt["phase"], "cold-install")
        self.assertEqual(receipt["runningExecutableSha256"], sha(entry.read_bytes()))

    def test_marker_cannot_vouch_for_a_swapped_executable(self):
        # Installer marker agrees with the staged file, but the file is not the archive's CLI.
        archive_sha = "2" * 64
        home, entry = self.stage(archive_sha, None)
        result, out = self.run_probe(home, archive_sha, sha(b"the archive's real cli"))
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("differs from the CLI entry", result.stderr)
        self.assertFalse(out.exists())

    def test_rejects_host_running_from_another_archive_runtime(self):
        home, entry = self.stage("3" * 64, None)
        result, _ = self.run_probe(home, "4" * 64, sha(entry.read_bytes()))
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("runtime staged from this archive", result.stderr)

    def test_rejects_dead_pid(self):
        archive_sha = "5" * 64
        home, entry = self.stage(archive_sha, None)
        self.stop()
        self.procs.clear()
        result, _ = self.run_probe(home, archive_sha, sha(entry.read_bytes()))
        self.assertNotEqual(result.returncode, 0)

    def test_three_phases_chain_and_replacement_must_change_archive(self):
        first = "6" * 64
        home, entry = self.stage(first, None)
        cli = sha(entry.read_bytes())
        cold, cold_out = self.run_probe(home, first, cli)
        self.assertEqual(cold.returncode, 0, cold.stderr)
        restart, restart_out = self.run_probe(home, first, cli, "restart", cold_out)
        self.assertEqual(restart.returncode, 0, restart.stderr)
        same, _ = self.run_probe(home, first, cli, "same-version-replacement", restart_out)
        self.assertNotEqual(same.returncode, 0)
        self.assertIn("must change the WSL archive", same.stderr)
        no_prev, _ = self.run_probe(home, first, cli, "restart")
        self.assertNotEqual(no_prev.returncode, 0)

        self.stop()
        self.procs.clear()
        second = "7" * 64
        home, entry = self.stage(second, None)
        replaced, out = self.run_probe(
            home, second, sha(entry.read_bytes()), "same-version-replacement", restart_out
        )
        self.assertEqual(replaced.returncode, 0, replaced.stderr)
        self.assertEqual(json.loads(out.read_text())["previousArchiveSha256"], first)


class WorkflowContractTests(unittest.TestCase):
    root = pathlib.Path(__file__).resolve().parents[2]

    def read(self, relative):
        return (self.root / relative).read_text()

    def test_workflow_builds_wsl_candidate_and_runs_three_phase_witness(self):
        workflow = self.read(".github/workflows/installed-windows-wsl-journey.yml")
        for needle in [
            "--wsl-runtime",
            "wsl_release_witness.py",
            "run-installed-wsl-journey.ps1",
            "windows-2025",
            "wsl-release-receipts-",
        ]:
            self.assertIn(needle, workflow)
        driver = self.read(".github/scripts/run-installed-wsl-journey.ps1")
        journey = self.read(".github/scripts/verify-installed-wsl-journey.mjs")
        for phase in witness.PHASES:
            self.assertIn(f'"{phase}"', journey)
        self.assertIn("verify-installed-wsl-journey.mjs", driver)
        self.assertIn("verify-installed-wsl-backend.ps1", journey)

    def test_powershell_witness_uses_independent_cli_digest_not_ready_marker(self):
        script = self.read(".github/scripts/verify-installed-wsl-backend.ps1")
        self.assertIn("wsl_release_witness.py", script)
        self.assertIn("--expected-cli-sha", script)
        self.assertNotIn(".exodus-wsl-runtime-ready", script)


if __name__ == "__main__":
    unittest.main()
