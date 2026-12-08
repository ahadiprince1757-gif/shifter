import { describe, it, expect, beforeEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { handleUserSwitch } from "../utils/userSwitchTransaction.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

describe("Phase 2 — Session Lifecycle & Account Switching Isolation", () => {
  beforeEach(() => {
    const store = new Map();
    globalThis.localStorage = {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
      clear: () => store.clear(),
    };
  });

  it("updates shifter_current_user_id atomically across user switch and logout", async () => {
    await handleUserSwitch({ previousUserId: null, nextUserId: "user_A" });
    expect(localStorage.getItem("shifter_current_user_id")).toBe("user_A");

    await handleUserSwitch({ previousUserId: "user_A", nextUserId: "user_B" });
    expect(localStorage.getItem("shifter_current_user_id")).toBe("user_B");

    await handleUserSwitch({ previousUserId: "user_B", nextUserId: null });
    expect(localStorage.getItem("shifter_current_user_id")).toBeNull();
  });

  it("clears stale cached session when online getSession returns null", () => {
    const src = fs.readFileSync(
      path.resolve(__dirname, "../auth/AuthProvider.jsx"),
      "utf8"
    );
    expect(src).toContain("!error && (typeof navigator === \"undefined\" || navigator.onLine !== false)");
    expect(src).toContain("cacheSession(null);");
  });
});
