# Row 101 — Signing and notarisation

Implementation complete within the script/entitlements scope. **The release receipt
is not complete:** no Developer ID signing, live notarisation/stapling, successful
DMG creation, or second-Mac download acceptance is claimed.

## Commits and scope

- `b47cd8ba` — `desktop: add local signing and notarization scripts`: `sign.sh`,
  `notarize.sh`, separate main/Node entitlements, 13 credential-free contract checks,
  local credential/command instructions, and an appended publishing-runbook pointer.
- This report/receipt commit — `docs: record signing dry-run evidence and release limits`:
  `REPORT.md` and `apps/desktop/receipts/signing-dryrun.txt`.

All work stayed on `codex/signing` in the assigned worktree. No push, merge,
worktree operation, task-board change, record write, or primary-checkout change.
No `pnpm` invocation or JS workspace dependency was used. Cargo compiled this
worktree's desktop source into its own `apps/desktop/target` (confirmed by the
build output). No Rust source, `Cargo.toml`, `tauri.conf.json`, `dev-build.sh`, CLI
file, or desktop changelog was changed. The app's runtime behaviour/version is
unchanged; these are manual post-build release scripts.

## What the scripts do

`sign.sh` validates the Developer ID Application identity against the local
keychain, signs all Mach-O files and nested bundles inside-out with hardened
runtime and timestamp, then signs the main executable and app. The main plist is
empty. Node gets `allow-jit` and `allow-unsigned-executable-memory`; library
validation remains enabled because bundled native code is re-signed with the
same identity. Research and its limits are documented in the plists and README.

Names `node` / `node-*` select the Node plist automatically. If row 95 uses another
name, pass `--sidecar Contents/MacOS/ACTUAL_NAME` on **every signing invocation**.
The script does not execute unknown bundled binaries to identify them.

The optional DMG argument is a **new output path**. The script builds a basic
UDZO image from the freshly signed app and signs that image; it refuses to
overwrite/sign an existing image that might contain stale unsigned contents.
Row 102 still owns release bundler activation and DMG presentation/integration.

An explicit pre-notarisation `source=Unnotarized Developer ID` assessment is
reported as pending with exit 0; other Developer ID assessment failures are
fatal. Ad-hoc mode attempts and reports assessment, but allows its failure for
local signature checks. Every ad-hoc script receipt is labelled `[AD-HOC]`.

`notarize.sh` verifies the Developer ID certificate requirement before uploading,
uses only a named local keychain profile, requires an Accepted response, then
staples, validates and assesses the artifact. No password argument, password env
variable, credential file, or live notary request was used in this session.

**No Tauri JSON fragment is needed at merge.** These scripts deliberately sign
the built app after the fact. Keep signing credentials and Tauri signing settings
out of CI; CI builds unsigned artifacts.

## Verification

Full outputs, exact temporary fixture paths and commands, OS/architecture and
failure history: [signing-dryrun.txt](apps/desktop/receipts/signing-dryrun.txt).
Real tests ran on macOS 26.3 (25D125), arm64. The dev build succeeded, so no substitute
Mach-O was needed for the requested app receipt.

| Command (from worktree root unless noted) | Result |
| --- | --- |
| `./apps/desktop/dev-build.sh` | PASS, exit 0; `cargo build --locked`, assembled `apps/desktop/target/Colophon.app`; 44.25s cargo build. |
| `apps/desktop/signing/sign.sh --adhoc apps/desktop/target/Colophon.app` | PASS, exit 0; actual app signed and verified; Gatekeeper error separately recorded. |
| `codesign --verify --deep --strict --verbose=2 apps/desktop/target/Colophon.app` | PASS, exit 0; valid on disk, designated requirement satisfied. |
| `codesign -d --entitlements :- apps/desktop/target/Colophon.app` | PASS, exit 0; empty dictionary printed (deprecated colon-syntax warning preserved). |
| `codesign -d --verbose=4 apps/desktop/target/Colophon.app` | PASS, exit 0; `adhoc,runtime` flags shown. |
| `spctl --assess --type execute --verbose=2 apps/desktop/target/Colophon.app` | FAIL, exit 1: `internal error in Code Signing subsystem`. No Gatekeeper acceptance claimed. |
| `env -u COLOPHON_SIGNING_IDENTITY apps/desktop/signing/sign.sh apps/desktop/target/Colophon.app` | Expected refusal, exit 1, message names missing Developer ID Application identity. |
| `env COLOPHON_NOTARY_PROFILE=not-used-dryrun apps/desktop/signing/notarize.sh apps/desktop/target/Colophon.app` | Final expected refusal, exit 3: actual certificate requirement rejects ad-hoc app before upload. Initial syntax failure and correction are below. |
| `python3 apps/desktop/signing/test_signing.py` | Final **13 passed, 0 failed**. Mocks exercise command contracts only; they do not prove Apple services. |
| `python3 apps/desktop/signing/test_signing.py SigningTests.test_notary_bad_signature_refuses_before_upload` | Test-first regression: **1 failed** before `-R=` fix; included in final 13/13 green suite. |
| `python3 /private/tmp/colophon-signing-mutations.py` | Final **5/5 deliberately broken copies rejected** by one assertion failure each; original scripts never mutated. See mutation descriptions below. |
| `bash -n apps/desktop/signing/sign.sh apps/desktop/signing/notarize.sh` | PASS, both scripts. |
| `shellcheck apps/desktop/signing/sign.sh apps/desktop/signing/notarize.sh` | Final PASS, zero findings; initial two SC1112 curly-quote warnings fixed. |
| `plutil -lint apps/desktop/signing/entitlements.plist apps/desktop/signing/entitlements.sidecar.plist` | PASS, 2/2 plists. |
| `git diff --check` / `git diff --cached --check` | PASS, no whitespace errors. |
| `security find-identity -v -p codesigning` | Read-only lookup, exit 0: no Developer ID Application identity. Only `Apple Development: Julian Krispel (QK79NQ5S2N)` found; not used. |

Supplemental native proof used `ditto` to copy the built app into a temporary
directory and copied the local **Node 22.20.0 arm64** runtime into
`Contents/MacOS/colophon-node`. The exact paths/commands are in the receipt:

- `sign.sh --adhoc --sidecar Contents/MacOS/colophon-node APP`: PASS, exit 0.
- `codesign --verify --deep --strict --verbose=2 APP`: PASS, exit 0.
- `codesign -d --entitlements :- NODE`: PASS, both Node entitlements printed.
- `codesign -d --verbose=4 NODE`: PASS, `adhoc,runtime` confirmed.
- `NODE --version`: PASS, `v22.20.0`.
- `NODE -e 'let n=0; for(let i=0;i<1000000;i++) n+=i; if(n!==499999500000) throw Error(n); new WebAssembly.Module(Uint8Array.of(0,97,115,109,1,0,0,0)); console.log("Node JS loop and WebAssembly: PASS")'`: PASS, exit 0.
- `sign.sh --adhoc APP NEW.dmg`: FAIL, exit 1 at `hdiutil create`,
  `Device not configured`. This supplemental invocation also omitted `--sidecar`
  when re-signing the renamed copy, so it is explicitly **not** Node runtime proof.
  The successful Node execution preceded it with the correct flag. No DMG was
  produced; temporary app/Node copies were removed.

### Red-to-green history

Initial 9 tests before implementation: 8 failed, 1 passed. The passing failure-path
test was too weak and was strengthened. First implementation: 7 passed, 1 failed,
1 error, both from `/var` versus canonical `/private/var` expectations in the test
fixture. Fixed the fixture with `Path.resolve()`: 9/9 passed. Added four boundary
checks: 13/13 passed, including the final run after the fixes below.

Mutation probes removed inside-out order, removed Node permissions, swallowed
signing failures, removed the secure timestamp, and ignored notary acceptance.
First probe run caught the first two but missed swallowed signing failures
(later verification still failed); strengthened the assertion to require exactly
one codesign call. Re-run caught all five, with no harness errors.

The first native notarisation-refusal probe found a real defect: `-R EXPRESSION`
was interpreted as a filename and returned `invalid requirement specification`.
Added an assertion requiring `-R=EXPRESSION`, proved it red, corrected the script,
then repeated the real probe: the valid ad-hoc signature now fails the intended
Developer ID certificate requirement (exit 3). Direct `codesign --verify` probes
with `-R='anchor apple generic and certificate leaf[field.1.2.840.113635.100.6.1.13] exists'`
and `-R='anchor apple generic'` also returned the expected certificate failure.

## Coordinator / Julian hand checks still required

1. Merge with row 95; confirm the actual sidecar filename, Node version, native
   modules and entitlements. Run its real host workload after signing, on every
   shipped architecture. This local Node copy proves neither row 95 integration
   nor Intel compatibility.
2. Julian installs/selects Developer ID Application credentials and creates the
   local notary profile using README's interactive setup. Do not use the observed
   Apple Development identity, and do not export credentials to CI.
3. Run real Developer ID signing and verify the secure timestamp; resolve any
   Gatekeeper subsystem failure on the release machine. Test the optional DMG
   branch outside this environment; `hdiutil` could not create a device here.
4. Run actual notarisation, Accepted-status check, stapling and stapler validation.
   Apple upload/stapling/DMG assessment were only mocked here. The development
   app itself was not launched, and no live butler or launchd state was touched.
5. **Produce the receipt on a second Mac:** download the final release artifact,
   open the app without Gatekeeper override/quarantine removal, and reach the
   front door with the bundled runtime. This receipt belongs to Julian, not this
   session. Keep its URL/hash, OS/architecture and prompts.

No full Rust/CLI suite was run: no runtime code or dependencies changed. Focused
script contracts, native signing, Node execution and the requested dev build are
the verification for this slice. Row 101 must not be marked receipt-complete yet.
