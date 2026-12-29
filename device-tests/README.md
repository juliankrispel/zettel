# Zettel Real-Device Mobile Test Suite

Runs the focused real-device keyboard torture suite (`specs/mobile-torture.spec.mjs`) against
`packages/kitchen-sink/public/mobile-harness.html` using real mobile browsers (iOS Safari, Android
Chrome/Gboard, Samsung Galaxy).

Every test compares the phone's live DOM against an independent headless CRDT mirror peer
(`window.__ZETTEL_HARNESS__.state().inSync === true`). If a test fails, the phone's recorded
`beforeinput` / `composition*` / `keydown` JSON trace is written to `device-tests/artifacts/` so you
can drop it straight into `packages/view-dom/src/trace-replay.test.ts` as a 5ms Vitest regression
test.

## Install (standalone, outside the workspace lockfile)

```sh
cd device-tests && npm install
```

## 1. Local macOS iOS Simulator / Android Emulator ($0)

Start the harness server in the repo root:

```sh
npx esbuild packages/kitchen-sink/src/main.ts packages/kitchen-sink/src/mobile-harness.ts \
  --bundle --format=esm --outdir=packages/kitchen-sink/public \
  --servedir=packages/kitchen-sink/public --serve=127.0.0.1:5600
```

Start Appium (`appium`), then run:

```sh
cd device-tests
LOCAL_PLATFORM=ios npm run test:local
# or:
LOCAL_PLATFORM=android npm run test:local
```

## 2. AWS Device Farm (Pay-as-you-go ~$0.17/device-min, no monthly subscription)

1. Package `device-tests/` (and build `mobile-harness.html` + `mobile-harness.js` onto a staging URL
   or Device Farm VPC endpoint) and pass `HARNESS_URL=<url>` + `DEVICE_TARGET=aws`.
2. Four real devices × ~4 min ≈ **~$2.72 per release cut** (and the AWS free trial includes 1,000
   device minutes).

## 3. BrowserStack Real Device Cloud (Free for public MIT open-source repos)

Apply for BrowserStack's Open Source Program (or use a commercial account), export
`BROWSERSTACK_USERNAME` and `BROWSERSTACK_ACCESS_KEY`, keep the local harness server running on
`127.0.0.1:5600` (BrowserStack Local tunnels to it automatically), and run:

```sh
cd device-tests && npm run test:browserstack
```
