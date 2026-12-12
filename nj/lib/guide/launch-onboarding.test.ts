import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import {
  LAUNCH_DISMISS_KEY,
  LAUNCH_MAX_AUTO_VIEWS,
  LAUNCH_VIEW_COUNT_KEY,
  canAutoOpenLaunchOnboarding,
  incrementLaunchOnboardingViews,
  isLaunchOnboardingDismissed,
  markLaunchOnboardingDismissed,
  readLaunchOnboardingViews,
} from "./launch-onboarding";

const memory = new Map<string, string>();

function installLocalStorage() {
  memory.clear();
  const store = {
    getItem(key: string) {
      return memory.has(key) ? memory.get(key)! : null;
    },
    setItem(key: string, value: string) {
      memory.set(key, String(value));
    },
    removeItem(key: string) {
      memory.delete(key);
    },
    clear() {
      memory.clear();
    },
  };
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: { localStorage: store },
  });
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: store,
  });
}

afterEach(() => {
  memory.clear();
  // @ts-expect-error cleanup test shim
  delete globalThis.window;
  // @ts-expect-error cleanup test shim
  delete globalThis.localStorage;
});

describe("launch onboarding gate", () => {
  it("abre hasta MAX veces y luego corta", () => {
    installLocalStorage();
    assert.equal(canAutoOpenLaunchOnboarding(), true);
    for (let i = 0; i < LAUNCH_MAX_AUTO_VIEWS; i++) {
      incrementLaunchOnboardingViews();
    }
    assert.equal(readLaunchOnboardingViews(), LAUNCH_MAX_AUTO_VIEWS);
    assert.equal(canAutoOpenLaunchOnboarding(), false);
    assert.equal(memory.get(LAUNCH_VIEW_COUNT_KEY), String(LAUNCH_MAX_AUTO_VIEWS));
  });

  it("respeta dismiss permanente", () => {
    installLocalStorage();
    markLaunchOnboardingDismissed();
    assert.equal(isLaunchOnboardingDismissed(), true);
    assert.equal(canAutoOpenLaunchOnboarding(), false);
    assert.equal(memory.get(LAUNCH_DISMISS_KEY), "1");
  });
});
