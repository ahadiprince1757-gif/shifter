/**
 * Tixar Phase 1 — Non-Destructive IndexedDB Recovery Test Suite
 *
 * Verifies that:
 * 1. UpgradeError with unsynced attempts, mistakes, and progress preserves all records
 *    before resetting and restores them with verified count integrity.
 * 2. If snapshot reading fails, the database is NEVER deleted.
 * 3. If backup persistence fails, the database is NEVER deleted.
 * 4. If QuotaExceededError occurs, the database is NEVER deleted.
 * 5. If post-reset restoration fails, the backup snapshot remains intact in storage.
 */

import { describe, it, expect } from "vitest";
import {
  attemptNonDestructiveRecovery,
  RECOVERY_SNAPSHOT_KEY,
  dbRecoveryState,
} from "../db/dbRecovery.js";

function createMockStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
    _map: map,
  };
}

function createMockDb() {
  const stores = {
    local_attempts: new Map(),
    sync_outbox: new Map(),
    user_progress: new Map(),
    user_mistakes: new Map(),
    pending_mistake_sync: new Map(),
    change_log: new Map(),
    spaced_reviews: new Map(),
    user_notes: new Map(),
  };

  const db = {
    open: async () => true,
  };

  for (const [name, map] of Object.entries(stores)) {
    db[name] = {
      bulkPut: async (rows) => {
        for (const r of rows) {
          const key =
            name === "local_attempts"
              ? r.submission_id
              : name === "sync_outbox"
              ? r.idempotency_key
              : name === "spaced_reviews" || name === "user_notes"
              ? `${r.user_id ?? "null"}::${r.topic_id}`
              : r.id;
          map.set(key, r);
        }
      },
      toArray: async () => Array.from(map.values()),
      _map: map,
    };
  }

  return db;
}

describe("Phase 1: Non-Destructive IndexedDB Recovery", () => {
  it("preserves and restores unsynced attempts, mistakes, and progress on UpgradeError", async () => {
    const storage = createMockStorage();
    const db = createMockDb();
    let deleteCalled = false;

    const unsyncedStores = {
      local_attempts: [{ submission_id: "sub_1", answer: "20 m", work: "10+10" }],
      sync_outbox: [{ idempotency_key: "attempt_sub_1", status: "PENDING" }],
      user_mistakes: [{ id: 1, topic_id: "Linear Motion", resolved: false }],
      user_progress: [{ id: "u1_motion", topic_id: "Linear Motion", sync_status: "pending" }],
    };

    const outcome = await attemptNonDestructiveRecovery({
      err: { name: "UpgradeError", message: "Version change conflict" },
      db,
      deleteDatabase: async () => {
        // Backup MUST already exist in storage BEFORE deleteDatabase is called
        expect(storage.getItem(RECOVERY_SNAPSHOT_KEY)).not.toBeNull();
        deleteCalled = true;
      },
      readSnapshot: async () => ({
        supported: true,
        stores: unsyncedStores,
        totalRecords: 4,
      }),
      storage,
    });

    expect(deleteCalled).toBe(true);
    expect(outcome.recovered).toBe(true);
    expect(outcome.preservedCount).toBe(4);
    expect(outcome.restoredCount).toBe(4);
    expect(db.local_attempts._map.size).toBe(1);
    expect(db.sync_outbox._map.size).toBe(1);
    expect(db.user_mistakes._map.size).toBe(1);
    expect(db.user_progress._map.size).toBe(1);
    // Backup cleared only after verified restoration
    expect(storage.getItem(RECOVERY_SNAPSHOT_KEY)).toBeNull();
    expect(dbRecoveryState.status).toBe("RECOVERED");
  });

  it("refuses to delete DB if snapshot reader fails", async () => {
    const storage = createMockStorage();
    const db = createMockDb();
    let deleteCalled = false;

    const outcome = await attemptNonDestructiveRecovery({
      err: { name: "UpgradeError", message: "Upgrade conflict" },
      db,
      deleteDatabase: async () => {
        deleteCalled = true;
      },
      readSnapshot: async () => ({
        supported: false,
        stores: {},
        totalRecords: 0,
        error: new Error("IDB locked"),
      }),
      storage,
    });

    expect(deleteCalled).toBe(false);
    expect(outcome.recovered).toBe(false);
    expect(outcome.deletedWithoutBackup).toBe(false);
    expect(dbRecoveryState.status).toBe("CORRUPTED_UNRECOVERABLE");
  });

  it("refuses to delete DB if QuotaExceededError occurs", async () => {
    const storage = createMockStorage();
    const db = createMockDb();
    let deleteCalled = false;

    const outcome = await attemptNonDestructiveRecovery({
      err: { name: "QuotaExceededError", message: "Disk full" },
      db,
      deleteDatabase: async () => {
        deleteCalled = true;
      },
      storage,
    });

    expect(deleteCalled).toBe(false);
    expect(outcome.recovered).toBe(false);
    expect(dbRecoveryState.status).toBe("QUOTA_EXCEEDED");
  });

  it("keeps backup snapshot intact if restoration fails after reset", async () => {
    const storage = createMockStorage();
    const db = createMockDb();
    db.local_attempts.bulkPut = async () => {
      throw new Error("Simulated write failure");
    };

    const outcome = await attemptNonDestructiveRecovery({
      err: { name: "UpgradeError", message: "Upgrade conflict" },
      db,
      deleteDatabase: async () => {},
      readSnapshot: async () => ({
        supported: true,
        stores: { local_attempts: [{ submission_id: "sub_99" }] },
        totalRecords: 1,
      }),
      storage,
    });

    expect(outcome.recovered).toBe(false);
    expect(outcome.hasBackup).toBe(true);
    expect(storage.getItem(RECOVERY_SNAPSHOT_KEY)).not.toBeNull();
  });

  it("detects record-level value corruption during restore and retains backup", async () => {
    const storage = createMockStorage();
    const db = createMockDb();
    // Simulate subtle corruption where bulkPut alters a record's answer
    db.local_attempts.bulkPut = async (rows) => {
      for (const r of rows) {
        db.local_attempts._map.set(r.submission_id, { ...r, answer: "CORRUPTED" });
      }
    };

    const outcome = await attemptNonDestructiveRecovery({
      err: { name: "UpgradeError", message: "Upgrade conflict" },
      db,
      deleteDatabase: async () => {},
      readSnapshot: async () => ({
        supported: true,
        stores: { local_attempts: [{ submission_id: "sub_7", answer: "20 m" }] },
        totalRecords: 1,
      }),
      storage,
    });

    expect(outcome.recovered).toBe(false);
    expect(outcome.hasBackup).toBe(true);
    expect(storage.getItem(RECOVERY_SNAPSHOT_KEY)).not.toBeNull();
    expect(dbRecoveryState.status).toBe("CORRUPTED_UNRECOVERABLE");
  });

  it("refuses to delete DB when localStorage quota is exceeded during backup", async () => {
    const storage = createMockStorage();
    storage.setItem = () => {
      throw new Error("QuotaExceededError: localStorage full");
    };
    const db = createMockDb();
    let deleteCalled = false;

    const outcome = await attemptNonDestructiveRecovery({
      err: { name: "UpgradeError", message: "Upgrade conflict" },
      db,
      deleteDatabase: async () => {
        deleteCalled = true;
      },
      readSnapshot: async () => ({
        supported: true,
        stores: { local_attempts: [{ submission_id: "sub_8", answer: "12" }] },
        totalRecords: 1,
      }),
      storage,
    });

    expect(deleteCalled).toBe(false);
    expect(outcome.recovered).toBe(false);
    expect(outcome.deletedWithoutBackup).toBe(false);
  });

  it("handles repeated recovery attempts without duplicating records", async () => {
    const storage = createMockStorage();
    const db = createMockDb();
    const snapshotData = {
      local_attempts: [{ submission_id: "sub_10", answer: "42" }],
    };

    await attemptNonDestructiveRecovery({
      err: { name: "UpgradeError", message: "Upgrade conflict 1" },
      db,
      deleteDatabase: async () => {},
      readSnapshot: async () => ({ supported: true, stores: snapshotData, totalRecords: 1 }),
      storage,
    });

    const outcome2 = await attemptNonDestructiveRecovery({
      err: { name: "UpgradeError", message: "Upgrade conflict 2" },
      db,
      deleteDatabase: async () => {},
      readSnapshot: async () => ({ supported: true, stores: snapshotData, totalRecords: 1 }),
      storage,
    });

    expect(outcome2.recovered).toBe(true);
    expect(db.local_attempts._map.size).toBe(1);
  });
});
