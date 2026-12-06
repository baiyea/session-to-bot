"""Check a mounted macOS app or a Windows ZIP. Run from the repository root."""
import json
import os
from pathlib import Path
import plistlib
import shutil
import signal
import stat
import struct
import subprocess as sp
import sys
import tempfile
import time
from zipfile import ZipFile


def check_files(files, launcher):
    assert [p for p, size in files.items() if size > 64 * 1024**2] == [launcher], "Expected one Node SEA"
    assert not any(Path(p).name in ("node", "node.exe") for p in files)
    assert not any("/node_modules/sharp/" in p or "/node_modules/@img/sharp" in p
                   or "libvips" in p or "/@napi-rs/keyring" in p for p in files)
    print("Node SEA", files[launcher], "total", sum(files.values()), "bytes")


def windows(path):
    with ZipFile(path) as z:
        assert z.testzip() is None
        links = [i.filename for i in z.infolist() if stat.S_ISLNK(i.external_attr >> 16)]
        assert not links, f"Windows ZIP contains symlinks: {links}"
        files = {i.filename: i.file_size for i in z.infolist() if not i.is_dir()}
        base = "SessionToBot/"
        version = json.loads(z.read(base + "app/package.json"))["version"]
        assert path.name == f"session-to-bot-{version}-win32-x64.zip"
        launcher = base + "SessionToBot.exe"
        check_files(files, launcher)
        assert b'SessionToBot.exe' in z.read(base + "session-to-bot.cmd")
        for name in ("session-to-bot.cmd", "app/web/src/web/server.js", "app/dist/tray/main.js",
                     "app/node_modules/@trayjs/win32-x64/bin/tray.exe"):
            assert base + name in files
        for path in files:
            if not path.endswith((".exe", ".node", ".dll")) or "/._" in path:
                continue
            with z.open(path) as file:
                header = file.read(4096)
            pe = struct.unpack_from("<I", header, 60)[0]
            assert header[pe:pe + 6] == b"PE\0\0\x64\x86"
            if path == launcher:
                assert struct.unpack_from("<H", header, pe + 24 + 68)[0] == 2
    print("Windows ZIP and x64 GUI launcher OK")


def mac(bundle):
    root = bundle / "Contents"
    app = root / "Resources/app"
    files = {str(p.relative_to(root)): p.lstat().st_size for p in root.rglob("*")
             if p.is_symlink() or p.is_file()}
    check_files(files, "MacOS/SessionToBot")
    sp.run(["codesign", "--verify", "--deep", "--strict", bundle], check=True)
    with tempfile.TemporaryDirectory() as home:
        env = {**os.environ, "SESSION_TO_BOT_HOME": home, "CODEX_HOME": home,
               "PATH": home + ":/usr/bin:/bin"}
        env.pop("NODE_PATH", None)
        env.pop("NODE_OPTIONS", None)
        verifier = Path(__file__).resolve().with_name("feishu-sdk.mjs")
        output = sp.check_output([root / "MacOS/SessionToBot", verifier], env=env, cwd=home, text=True, timeout=30)
        print(output, end="")
        assert "Offline Feishu SDK OK" in output, "Installed SDK check did not run"
        tray = sp.Popen([root / "MacOS/SessionToBot"], env=env, cwd=home, start_new_session=True)
        try:
            for _ in range(100):
                assert tray.poll() is None, "Launcher exited early"
                rows = sp.check_output(["ps", "-ww", "-g", str(tray.pid), "-o", "pid=,command="], text=True)
                helper = [line for line in rows.splitlines() if "/bin/tray " in line]
                if len(helper) == 1:
                    time.sleep(1)
                    os.kill(int(helper[0].split()[0]), signal.SIGTERM)
                    assert tray.wait(timeout=10) == 0
                    break
                time.sleep(0.1)
            else:
                raise AssertionError("Native tray did not start")
        finally:
            if tray.poll() is None:
                os.killpg(tray.pid, signal.SIGTERM)
            tray.wait(timeout=10)
        # Resolve imports into the signed bundle without writing into it.
        tmp = Path(home)
        (tmp / "node").symlink_to(root / "MacOS/SessionToBot")
        (tmp / "dist").symlink_to(app / "dist")
        cli = app / "bin/session-to-bot"
        version = json.loads((app / "package.json").read_text())["version"]
        plist = plistlib.loads((root / "Info.plist").read_bytes())
        assert version == plist["CFBundleShortVersionString"] == plist["CFBundleVersion"]
        assert sp.check_output([cli, "--version"], env=env, text=True).strip() == version
        print("App and CLI version", version)
        # The bridge can run before the first robot is configured.
        shutdown = tmp / "shutdown.mjs"
        shutdown.write_text("import {requestControl} from './dist/infrastructure/ipc/control-client.js';"
                            "if (!(await requestControl({command:'shutdown'})).ok) process.exitCode = 1")
        try:
            sp.run([cli, "start"], env=env, check=True)
            status = json.loads(sp.check_output([cli, "status", "--json"], env=env, text=True))
            assert status["state"] == "running" and status["robots"] == []
        finally:
            sp.run([tmp / "node", shutdown], env=env, check=True)
        (tmp / "docs").symlink_to(Path("docs").resolve())
        fixture = Path("scripts/verification/desktop-fixture.mjs")
        (tmp / fixture.parent).mkdir(parents=True)
        shutil.copy(fixture, tmp / fixture)
        sp.run([sys.executable, Path("scripts/verification/desktop.py").resolve()],
               cwd=tmp, env=env, check=True)
    print("Packaged macOS tray and desktop E2E OK")


if __name__ == "__main__":
    artifact = Path(sys.argv[1]).resolve()
    (windows if artifact.suffix == ".zip" else mac)(artifact)
