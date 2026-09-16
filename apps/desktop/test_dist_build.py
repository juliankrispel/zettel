"""Packaging orchestration check, with external build/signing tools replaced; no credentials."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile

DESKTOP = Path(__file__).resolve().parent


def check():
    with tempfile.TemporaryDirectory(prefix="colophon packaging ") as temporary:
        root = Path(temporary).resolve()
        shutil.copy(DESKTOP / "dist-build.sh", root)
        mock = root / "mock.py"
        mock.write_text('''#!/usr/bin/env python3
import json, os, pathlib, plistlib, sys
name = pathlib.Path(sys.argv[0]).name
args = sys.argv[1:]
with open("commands.jsonl", "a") as log:
    log.write(json.dumps([name, *args]) + "\\n")
if name == "npx" and "signer" in args:
    pathlib.Path(args[-1] + ".sig").write_text("signature")
elif name == "npx":
    app = pathlib.Path("target/release/bundle/macos/Colophon.app/Contents")
    (app / "MacOS").mkdir(parents=True, exist_ok=True)
    node = app / "MacOS/node"
    node.touch(); node.chmod(0o755)
    (app / "Info.plist").write_bytes(plistlib.dumps({"CFBundleShortVersionString": "0.4.1"}))
    for entry in ("zettel.js", "links-sweeper-child.js", "state-sweeper-child.js", "newsprint-static/index.html", "newsprint-static/.shell/dist/bundle.js", "newsprint-static/.shell/zoom/dist/bundle.js"):
        path = app / "Resources/zettel-dist" / entry
        path.parent.mkdir(parents=True, exist_ok=True); path.touch()
elif name == "security":
    kind = "Developer ID Application" if os.environ.get("TEST_DEVELOPER") else "Apple Development"
    print('  1) ' + 'A' * 40 + ' "' + kind + ': Test Owner"')
elif name == "sign.sh":
    if os.environ.get("TEST_SIGN_FAIL"): sys.exit(1)
    pathlib.Path(args[-1]).write_bytes(b"signed image")
elif name == "codesign":
    sys.stdout.buffer.write(plistlib.dumps({
        "com.apple.security.cs.allow-jit": not bool(os.environ.get("TEST_MISSING_JIT")),
        "com.apple.security.cs.allow-unsigned-executable-memory": True,
    }))
''')
        mock.chmod(0o755)
        for tool in ("sidecar/build.sh", "signing/sign.sh", "signing/notarize.sh", "bin/npx", "bin/security", "bin/codesign", "bin/node", "bin/cargo"):
            path = root / tool
            path.parent.mkdir(exist_ok=True)
            path.symlink_to(mock)
        env = {k: v for k, v in os.environ.items()
               if not k.startswith(("COLOPHON_", "TEST_", "TAURI_SIGNING_")) and k != "CI"}
        env["PATH"] = f"{root / 'bin'}:/usr/bin:/bin:/usr/sbin:/sbin"
        scenarios = ({}, {"TEST_DEVELOPER": "1"},
                     {"TEST_DEVELOPER": "1", "COLOPHON_NOTARY_PROFILE": "local"},
                     {"COLOPHON_NOTARY_PROFILE": "local"},
                     {"TEST_DEVELOPER": "1", "COLOPHON_NOTARY_PROFILE": "local", "TAURI_SIGNING_PRIVATE_KEY_PATH": "local-key"},
                     {"TAURI_SIGNING_PRIVATE_KEY_PATH": "local-key"},
                     {"COLOPHON_NOTARY_PROFILE": "local", "TAURI_SIGNING_PRIVATE_KEY_PATH": "local-key"},
                     {"COLOPHON_SIGNING_IDENTITY": "explicit"},
                     {"TEST_MISSING_JIT": "1"}, {"TEST_SIGN_FAIL": "1"}, {"CI": "true"})
        for scenario in scenarios:
            log = root / "commands.jsonl"
            log.unlink(missing_ok=True)
            result = subprocess.run(["bash", "dist-build.sh"], cwd=root, env={**env, **scenario},
                                    text=True, capture_output=True)
            calls = list(map(json.loads, log.read_text().splitlines())) if log.exists() else []
            failed = any(k in scenario for k in ("TEST_MISSING_JIT", "TEST_SIGN_FAIL", "CI")) or ("TAURI_SIGNING_PRIVATE_KEY_PATH" in scenario and not ("TEST_DEVELOPER" in scenario and "COLOPHON_NOTARY_PROFILE" in scenario))
            assert (result.returncode != 0) == failed, (scenario, result.stdout, result.stderr)
            if "CI" in scenario or ("TAURI_SIGNING_PRIVATE_KEY_PATH" in scenario and "COLOPHON_NOTARY_PROFILE" not in scenario):
                assert not calls
                continue
            assert calls[0] == ["build.sh"]
            assert calls[1] == ["npx", "--registry=https://registry.npmjs.org", "@tauri-apps/cli@2", "build", "--bundles", "app", "--no-sign", "--", "--locked"]
            sign = next(c for c in calls if c[0] == "sign.sh")
            adhoc = not ("TEST_DEVELOPER" in scenario or "COLOPHON_SIGNING_IDENTITY" in scenario)
            assert ("--adhoc" in sign) == adhoc
            assert ("AD-HOC ONLY" in result.stderr) == adhoc
            assert sign[1:3] == ["--sidecar", "Contents/MacOS/node"]
            notarized = bool(scenario.get("TEST_DEVELOPER") and scenario.get("COLOPHON_NOTARY_PROFILE"))
            assert any(c[0] == "notarize.sh" for c in calls) == notarized
            if failed:
                assert "SHA-256 (manifest" not in result.stdout
            else:
                assert ["codesign", "-d", "--entitlements", ":-", str(root / "target/release/bundle/macos/Colophon.app/Contents/MacOS/node")] in calls
                if "TAURI_SIGNING_PRIVATE_KEY_PATH" in scenario:
                    notarize = [i for i,c in enumerate(calls) if c[0] == "notarize.sh"]
                    signed = next(i for i,c in enumerate(calls) if "signer" in c)
                    staged = next(i for i,c in enumerate(calls) if c[0] == "node")
                    verified = next(i for i,c in enumerate(calls) if c[0] == "cargo")
                    assert len(notarize) == 2 and max(notarize) < signed < verified < staged
                    assert calls[notarize[-1]][-1].endswith("Colophon.app")
                assert "SHA-256 (manifest" in result.stdout
                assert ("NOT NOTARIZED" in result.stderr) == (not notarized)
        print(f"Packaging orchestration: {len(scenarios)} scenarios passed")


if __name__ == "__main__":
    check()
