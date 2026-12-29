// WebdriverIO + Appium config supporting three real-device targets:
//   DEVICE_TARGET=aws           AWS Device Farm pay-as-you-go ($0.17/device-min, no subscription)
//   DEVICE_TARGET=browserstack  BrowserStack Real Device Cloud / Free Open Source Program
//   DEVICE_TARGET=local         Local macOS Xcode iOS Simulator or Android Emulator ($0)
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const target = process.env.DEVICE_TARGET ?? "local";
const baseUrl = process.env.HARNESS_URL ?? "http://127.0.0.1:5600/mobile-harness.html";

const browserstackCapabilities = [
  {
    browserName: "safari",
    "bstack:options": {
      deviceName: "iPhone 16",
      osVersion: "18",
      realMobile: true,
      projectName: "Zettel",
      buildName: process.env.GITHUB_REF_NAME ?? "local-release-check",
    },
  },
  {
    browserName: "chrome",
    "bstack:options": {
      deviceName: "Google Pixel 9",
      osVersion: "15.0",
      realMobile: true,
      projectName: "Zettel",
      buildName: process.env.GITHUB_REF_NAME ?? "local-release-check",
    },
  },
  {
    browserName: "chrome",
    "bstack:options": {
      deviceName: "Samsung Galaxy S24",
      osVersion: "14.0",
      realMobile: true,
      projectName: "Zettel",
      buildName: process.env.GITHUB_REF_NAME ?? "local-release-check",
    },
  },
];

// AWS Device Farm injects DEVICEFARM_DEVICE_PLATFORM_NAME, DEVICEFARM_DEVICE_NAME, etc.
const awsPlatform = (process.env.DEVICEFARM_DEVICE_PLATFORM_NAME ?? "Android").toLowerCase();
const awsCapabilities = [
  awsPlatform === "ios"
    ? {
        platformName: "iOS",
        browserName: "Safari",
        "appium:automationName": "XCUITest",
        "appium:deviceName": process.env.DEVICEFARM_DEVICE_NAME ?? "iPhone",
      }
    : {
        platformName: "Android",
        browserName: "Chrome",
        "appium:automationName": "UiAutomator2",
        "appium:deviceName": process.env.DEVICEFARM_DEVICE_NAME ?? "Android",
      },
];

const localPlatform = (process.env.LOCAL_PLATFORM ?? "ios").toLowerCase();
const localCapabilities = [
  localPlatform === "android"
    ? {
        platformName: "Android",
        browserName: "Chrome",
        "appium:automationName": "UiAutomator2",
        "appium:deviceName": process.env.LOCAL_DEVICE_NAME ?? "Android",
        ...(process.env.LOCAL_UDID ? { "appium:udid": process.env.LOCAL_UDID } : {}),
      }
    : {
        platformName: "iOS",
        browserName: "Safari",
        "appium:automationName": "XCUITest",
        "appium:deviceName": process.env.LOCAL_DEVICE_NAME ?? "iPhone",
        ...(process.env.LOCAL_OS_VERSION ? { "appium:platformVersion": process.env.LOCAL_OS_VERSION } : {}),
        ...(process.env.LOCAL_UDID ? { "appium:udid": process.env.LOCAL_UDID } : {}),
        ...(process.env.XCODE_ORG_ID ? { "appium:xcodeOrgId": process.env.XCODE_ORG_ID } : {}),
        ...(process.env.XCODE_SIGNING_ID ? { "appium:xcodeSigningId": process.env.XCODE_SIGNING_ID } : {}),
        "appium:useNewWDA": process.env.USE_NEW_WDA === "1",
      },
];

export const config = {
  runner: "local",
  specs: ["./specs/**/*.spec.mjs"],
  baseUrl,
  framework: "mocha",
  reporters: ["spec"],
  mochaOpts: { ui: "bdd", timeout: 90_000 },
  waitforTimeout: 15_000,
  maxInstances: target === "browserstack" ? 3 : 1,

  ...(target === "browserstack"
    ? {
        user: process.env.BROWSERSTACK_USERNAME,
        key: process.env.BROWSERSTACK_ACCESS_KEY,
        services: [["browserstack", { browserstackLocal: true }]],
        capabilities: browserstackCapabilities,
      }
    : {
        hostname: process.env.APPIUM_HOST ?? "127.0.0.1",
        port: Number(process.env.APPIUM_PORT ?? 4723),
        path: process.env.APPIUM_PATH ?? "/",
        capabilities: target === "aws" ? awsCapabilities : localCapabilities,
      }),

  // Capture-to-Vitest flywheel: whenever any real-device test fails, dump the recorded
  // beforeinput/composition/keydown JSON trace to `device-tests/artifacts/` so it can be
  // replayed deterministically in `packages/view-dom/src/trace-replay.test.ts`.
  async afterTest(test, _context, { passed }) {
    if (passed) return;
    try {
      const dump = await browser.execute(() => ({
        state: window.__ZETTEL_HARNESS__?.state(),
        trace: window.__ZETTEL_HARNESS__?.trace() ?? [],
        userAgent: navigator.userAgent,
      }));
      const outDir = join(process.cwd(), "artifacts");
      mkdirSync(outDir, { recursive: true });
      const slug = test.title.replace(/[^a-z0-9]+/gi, "-").toLowerCase();
      writeFileSync(join(outDir, `${slug}-trace.json`), JSON.stringify(dump, null, 2));
    } catch {
      // Best-effort trace capture; never mask the original test failure.
    }
  },
};
