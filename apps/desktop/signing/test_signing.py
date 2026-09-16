"""Credential-free contract checks: python3 apps/desktop/signing/test_signing.py."""
import json
import os
from pathlib import Path
import plistlib
import subprocess
import tempfile
import unittest

SIGNING = Path(__file__).resolve().parent
IDENTITY = "Developer ID Application: Test Owner (TESTTEAM)"
HASH = "A" * 40


class SigningTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="colophon signing ")
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name).resolve()
        self.app = self.root / "Colophon.app"
        self.main = self.app / "Contents/MacOS/Colophon"
        self.node = self.app / "Contents/MacOS/node"
        self.framework = self.app / "Contents/Frameworks/Test.framework"
        self.library = self.framework / "Versions/A/Test"
        for path in (self.main, self.node, self.library):
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text("Mach-O executable")
        (self.app / "Contents/Info.plist").write_bytes(plistlib.dumps({
            "CFBundleExecutable": "Colophon", "CFBundleIdentifier": "app.colophon.desktop"
        }))
        (self.framework / "Test").symlink_to("Versions/A/Test")
        self.log = self.root / "commands.jsonl"
        mock = self.root / "mock.py"
        mock.write_text('''#!/usr/bin/env python3
import json, os, pathlib, plistlib, shutil, sys
name = pathlib.Path(sys.argv[0]).name
args = sys.argv[1:]
with open(os.environ["COMMAND_LOG"], "a") as log:
    log.write(json.dumps([name, *args]) + "\\n")
if name == "security":
    print(os.environ.get("TEST_IDENTITIES", "0 valid identities found"))
elif name == "file":
    print("Mach-O 64-bit executable arm64" if pathlib.Path(args[-1]).name != "Info.plist" else "XML")
elif name == "spctl":
    print(os.environ.get("TEST_ASSESSMENT", "rejected"))
    sys.exit(int(os.environ.get("TEST_SPCTL_EXIT", "3")))
elif name == "codesign":
    sys.exit(int(os.environ.get("TEST_CODESIGN_EXIT", "0")))
elif name == "xcrun" and args[:2] == ["notarytool", "submit"]:
    sys.stdout.buffer.write(plistlib.dumps({"id": "test-submission", "status": os.environ.get("TEST_NOTARY_STATUS", "Accepted")}))
elif name == "hdiutil":
    source = pathlib.Path(args[args.index("-srcfolder") + 1])
    pathlib.Path(args[-1]).write_text(json.dumps({
        "entries": sorted(p.name for p in source.iterdir()),
        "destination": os.readlink(source / "Applications"),
        "app": (source / "Colophon.app/Contents/MacOS/Colophon").read_text(),
        "layout": (source / ".DS_Store").read_bytes().hex(),
    }))
elif name == "ditto" and len(args) == 2:
    shutil.copytree(args[0], args[1], symlinks=True)
''')
        mock.chmod(0o755)
        for tool in ("security", "codesign", "spctl", "file", "xcrun", "hdiutil", "ditto"):
            (self.root / tool).symlink_to(mock)
        self.env = {**os.environ, "PATH": f"{self.root}:/usr/bin:/bin:/usr/sbin:/sbin",
                    "COMMAND_LOG": str(self.log)}
        for key in ("COLOPHON_SIGNING_IDENTITY", "COLOPHON_NOTARY_PROFILE", "CI"):
            self.env.pop(key, None)

    def run_script(self, script, *args):
        return subprocess.run(["/bin/bash", str(SIGNING / script), *map(str, args)],
                              env=self.env, text=True, capture_output=True)

    def commands(self, name):
        return [c[1:] for c in map(json.loads, self.log.read_text().splitlines()) if c[0] == name] if self.log.exists() else []

    def test_no_developer_id_refuses_before_signing(self):
        self.env["TEST_IDENTITIES"] = '1) ' + HASH + ' "Apple Development: Test"'
        result = self.run_script("sign.sh", self.app)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("Developer ID Application", result.stdout + result.stderr)
        self.assertFalse(self.commands("codesign"))

    def test_explicit_identity_cannot_be_adhoc_or_development(self):
        for identity in ("-", "Apple Development: Test"):
            self.env["COLOPHON_SIGNING_IDENTITY"] = identity
            result = self.run_script("sign.sh", self.app)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn("Developer ID Application", result.stdout + result.stderr)
        self.assertFalse(self.commands("codesign"))

    def test_adhoc_inside_out_and_entitlement_separation(self):
        result = self.run_script("sign.sh", "--adhoc", self.app)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        signatures = [c for c in self.commands("codesign") if "--force" in c]
        paths = [c[-1] for c in signatures]
        self.assertLess(paths.index(str(self.library)), paths.index(str(self.framework)))
        self.assertLess(paths.index(str(self.framework)), paths.index(str(self.main)))
        self.assertLess(paths.index(str(self.node)), paths.index(str(self.main)))
        self.assertEqual(paths[-1], str(self.app))
        self.assertNotIn(str(self.framework / "Test"), paths)
        for call in signatures:
            self.assertNotIn("--deep", call)
            self.assertIn("runtime", call)
            self.assertIn("--timestamp=none", call)
            entitlement = call[call.index("--entitlements") + 1]
            expected = "entitlements.sidecar.plist" if call[-1] == str(self.node) else "entitlements.plist"
            self.assertEqual(Path(entitlement).name, expected)
        self.assertIn(["--verify", "--deep", "--strict", "--verbose=2", str(self.app)], self.commands("codesign"))
        self.assertTrue(self.commands("spctl"))
        self.assertTrue(all(line.startswith("[AD-HOC]") for line in result.stdout.splitlines()))
        self.assertFalse(self.commands("security"))

    def test_developer_id_uses_timestamp_and_reports_pending_notarization(self):
        self.env["TEST_IDENTITIES"] = f'1) {HASH} "{IDENTITY}"'
        self.env["TEST_ASSESSMENT"] = "rejected\nsource=Unnotarized Developer ID"
        result = self.run_script("sign.sh", self.app)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("notarization required", result.stdout)
        for call in self.commands("codesign"):
            if "--force" in call:
                self.assertEqual(call[call.index("--sign") + 1], HASH)
                self.assertIn("--timestamp", call)

    def test_sign_failure_stops_before_assessment(self):
        self.env["TEST_CODESIGN_EXIT"] = "1"
        result = self.run_script("sign.sh", "--adhoc", self.app)
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(len(self.commands("codesign")), 1, "Stop at the first failed signature, before signing anything else")
        self.assertFalse(self.commands("spctl"))

    def test_renamed_node_gets_sidecar_entitlements(self):
        renamed = self.node.with_name("colophon-node")
        self.node.rename(renamed)
        result = self.run_script("sign.sh", "--adhoc", "--sidecar", "Contents/MacOS/colophon-node", self.app)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        call = next(c for c in self.commands("codesign") if "--force" in c and c[-1] == str(renamed))
        self.assertTrue(call[call.index("--entitlements") + 1].endswith("entitlements.sidecar.plist"))

    def test_unexpected_developer_id_assessment_failure_is_fatal(self):
        self.env["TEST_IDENTITIES"] = f'1) {HASH} "{IDENTITY}"'
        self.env["TEST_ASSESSMENT"] = "internal error in Code Signing subsystem"
        result = self.run_script("sign.sh", self.app)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("Gatekeeper assessment failed", result.stdout + result.stderr)

    def test_ci_refuses_both_scripts(self):
        self.env.update(CI="true", COLOPHON_NOTARY_PROFILE="local-profile")
        for script in ("sign.sh", "notarize.sh"):
            result = self.run_script(script, self.app)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn("CI builds unsigned", result.stdout + result.stderr)
        self.assertFalse(self.commands("codesign"))
        self.assertFalse(self.commands("xcrun"))

    def test_notary_bad_signature_refuses_before_upload(self):
        self.env.update(COLOPHON_NOTARY_PROFILE="local-profile", TEST_CODESIGN_EXIT="1")
        result = self.run_script("notarize.sh", self.app)
        self.assertNotEqual(result.returncode, 0)
        self.assertTrue(self.commands("codesign"))
        self.assertIn('-R=anchor apple generic and certificate leaf[field.1.2.840.113635.100.6.1.13] exists', self.commands("codesign")[0])
        self.assertFalse(self.commands("xcrun"))

    def test_dmg_is_built_from_signed_app_and_never_overwritten(self):
        dmg = self.root / "Colophon.dmg"
        result = self.run_script("sign.sh", "--adhoc", self.app, dmg)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        contents = json.loads(dmg.read_text())
        self.assertEqual(contents["entries"], [".DS_Store", "Applications", "Colophon.app"])
        self.assertEqual(contents["destination"], "/Applications")
        self.assertEqual(contents["app"], self.main.read_text())
        self.assertEqual(contents["layout"], (SIGNING / "dmg-layout.dsstore").read_bytes().hex())
        staged = Path(self.commands("ditto")[0][1])
        self.assertFalse(staged.parent.exists(), "temporary image contents are cleaned up")
        self.assertTrue(dmg.exists())
        self.assertNotEqual(self.run_script("sign.sh", "--adhoc", self.app, dmg).returncode, 0)

    def test_notary_missing_profile_refuses_without_upload(self):
        result = self.run_script("notarize.sh", self.app)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("COLOPHON_NOTARY_PROFILE", result.stdout + result.stderr)
        self.assertFalse(self.commands("xcrun"))

    def test_notary_requires_acceptance_before_stapling(self):
        self.env.update(COLOPHON_NOTARY_PROFILE="local-profile", TEST_NOTARY_STATUS="Invalid")
        result = self.run_script("notarize.sh", self.app)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("Invalid", result.stdout + result.stderr)
        self.assertFalse(any(c[0] == "stapler" for c in self.commands("xcrun")))

    def test_notary_accepted_staples_validates_and_assesses(self):
        self.env.update(COLOPHON_NOTARY_PROFILE="local-profile", TEST_SPCTL_EXIT="0")
        result = self.run_script("notarize.sh", self.app)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        calls = self.commands("xcrun")
        self.assertIn("--wait", calls[0])
        self.assertIn("--keychain-profile", calls[0])
        self.assertIn("local-profile", calls[0])
        self.assertEqual(calls[1:], [["stapler", "staple", str(self.app)], ["stapler", "validate", str(self.app)]])
        self.assertTrue(self.commands("spctl"))


if __name__ == "__main__":
    unittest.main(verbosity=2)
