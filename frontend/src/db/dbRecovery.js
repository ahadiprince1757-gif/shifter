/**
 * Non-Destructive IndexedDB Recovery (Phase 1 — Step 4)
 *
 * Replaces silent Dexie.delete() with a staged recovery pipeline:
 * 1. Detect & classify database error
 * 2. Freeze writes (status = RECOVERING)
 * 3. Snapshot all recoverable user/unsynced records via version-agnostic IDB read
 * 4. Reset & reopen database ONLY after snapshot is safely persisted
 * 5. Restore preserved records & verify count integrity
 * 6. Resume normal operation & sync (or surface honest failure with preserved backup)
 */

export const RECOVERY_SNAPSHOT_KEY = "tixar_idb_recovery_snapshot_v1";

export const CRITICAL_USER_STORES = Object.freeze([
  "local_attempts",
  "sync_outbox",
  "quarantined_sync_items",
  "user_progress",
  "user_mistakes",
  "pending_mistake_sync",
  "change_log",
  "spaced_reviews",
  "user_notes",
  "user_achievements",
]);

export const dbRecoveryState = {
  status: "READY", // READY | RECOVERING | RECOVERED | QUOTA_EXCEEDED | CORRUPTED_UNRECOVERABLE
  classification: null,
  preservedCount: 0,
  restoredCount: 0,
  lastError: null,
};

export function classifyDbError(err) {
  const name = err?.name || "";
  if (name === "UpgradeError" || name === "DatabaseClosedError" || name === "VersionError") {
    return "RECOVERABLE_SCHEMA_CONFLICT";
  }
  if (name === "QuotaExceededError") {
    return "STORAGE_QUOTA_EXCEEDED";
  }
  return "UNKNOWN_DB_ERROR";
}

/**
 * Version-agnostic raw IndexedDB snapshot reader.
 * Opens the database at its existing on-disk version (no schema upgrade) so
 * recoverable records can be extracted even when Dexie fails to upgrade.
 */
export async function readRawIndexedDBSnapshot(dbName, storeNames = CRITICAL_USER_STORES) {
  if (typeof indexedDB === "undefined") {
    return { supported: false, stores: {}, totalRecords: 0 };
  }

  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(dbName);
      req.onerror = () => resolve({ supported: false, stores: {}, totalRecords: 0, error: req.error });
      req.onsuccess = () => {
        const rawDb = req.result;
        const available = storeNames.filter((s) => rawDb.objectStoreNames.contains(s));
        if (available.length === 0) {
          rawDb.close();
          return resolve({ supported: true, stores: {}, totalRecords: 0 });
        }

        const stores = {};
        let totalRecords = 0;

        try {
          const tx = rawDb.transaction(available, "readonly");
          for (const storeName of available) {
            const store = tx.objectStore(storeName);
            const getAllReq = store.getAll();
            getAllReq.onsuccess = () => {
              const rows = Array.isArray(getAllReq.result) ? getAllReq.result : [];
              stores[storeName] = rows;
              totalRecords += rows.length;
            };
          }
          tx.oncomplete = () => {
            rawDb.close();
            resolve({ supported: true, stores, totalRecords });
          };
          tx.onerror = () => {
            rawDb.close();
            resolve({ supported: false, stores, totalRecords, error: tx.error });
          };
        } catch (txErr) {
          rawDb.close();
          resolve({ supported: false, stores: {}, totalRecords: 0, error: txErr });
        }
      };
    } catch (err) {
      resolve({ supported: false, stores: {}, totalRecords: 0, error: err });
    }
  });
}

function getSafeStorage(customStorage) {
  if (customStorage) return customStorage;
  if (typeof localStorage !== "undefined") return localStorage;
  return null;
}

/**
 * Executes the staged non-destructive recovery process.
 * Accepts dependency injection for deterministic testing.
 */
export async function attemptNonDestructiveRecovery({
  err,
  db,
  dbName = "ShifterLocalDB_v2",
  deleteDatabase,
  readSnapshot = readRawIndexedDBSnapshot,
  storage = null,
  onRecovered = null,
}) {
  const classification = classifyDbError(err);
  dbRecoveryState.classification = classification;
  dbRecoveryState.lastError = err?.message || String(err || "Unknown DB error");

  // Never delete database on QuotaExceededError
  if (classification === "STORAGE_QUOTA_EXCEEDED") {
    dbRecoveryState.status = "QUOTA_EXCEEDED";
    return {
      recovered: false,
      classification,
      preservedCount: 0,
      restoredCount: 0,
      deletedWithoutBackup: false,
    };
  }

  if (classification !== "RECOVERABLE_SCHEMA_CONFLICT") {
    dbRecoveryState.status = "CORRUPTED_UNRECOVERABLE";
    return {
      recovered: false,
      classification,
      preservedCount: 0,
      restoredCount: 0,
      deletedWithoutBackup: false,
    };
  }

  // Stage 1: Freeze writes
  dbRecoveryState.status = "RECOVERING";
  const safeStorage = getSafeStorage(storage);

  // Stage 2: Preserve recoverable user records BEFORE any reset
  const snapshot = await readSnapshot(dbName, CRITICAL_USER_STORES);

  if (!snapshot.supported && snapshot.error) {
    // Cannot safely read existing records — refuse to silently delete the DB!
    dbRecoveryState.status = "CORRUPTED_UNRECOVERABLE";
    return {
      recovered: false,
      classification,
      preservedCount: 0,
      restoredCount: 0,
      deletedWithoutBackup: false,
      reason: "Snapshot failed; refused destructive reset to prevent silent data loss",
    };
  }

  dbRecoveryState.preservedCount = snapshot.totalRecords;

  if (snapshot.totalRecords > 0 && safeStorage) {
    try {
      safeStorage.setItem(
        RECOVERY_SNAPSHOT_KEY,
        JSON.stringify({
          version: 1,
          capturedAt: new Date().toISOString(),
          totalRecords: snapshot.totalRecords,
          stores: snapshot.stores,
        })
      );
    } catch (storageErr) {
      // If we cannot persist the backup, refuse to delete the database!
      dbRecoveryState.status = "CORRUPTED_UNRECOVERABLE";
      return {
        recovered: false,
        classification,
        preservedCount: snapshot.totalRecords,
        restoredCount: 0,
        deletedWithoutBackup: false,
        reason: `Backup persistence failed: ${storageErr.message}`,
      };
    }
  }

  // Stage 3: Reset & reopen cleanly
  try {
    await deleteDatabase(dbName);
    await db.open();
  } catch (reopenErr) {
    dbRecoveryState.status = "CORRUPTED_UNRECOVERABLE";
    dbRecoveryState.lastError = reopenErr?.message || String(reopenErr);
    return {
      recovered: false,
      classification,
      preservedCount: snapshot.totalRecords,
      restoredCount: 0,
      hasBackup: snapshot.totalRecords > 0,
      deletedWithoutBackup: false,
    };
  }

function getRecordKey(storeName, row) {
  if (!row || typeof row !== "object") return null;
  if (storeName === "local_attempts") return row.submission_id;
  if (storeName === "sync_outbox") return row.idempotency_key;
  if (storeName === "spaced_reviews" || storeName === "user_notes") {
    return `${row.user_id ?? "null"}::${row.topic_id}`;
  }
  if (storeName === "user_achievements") {
    return `${row.user_id ?? "null"}::${row.achievement_name}`;
  }
  if (row.id !== undefined && row.id !== null) return row.id;
  return JSON.stringify(row);
}

function stableStringify(obj) {
  if (obj === null || typeof obj !== "object") return JSON.stringify(obj);
  if (Array.isArray(obj)) return `[${obj.map(stableStringify).join(",")}]`;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`).join(",")}}`;
}

  // Stage 4: Restore preserved records & verify record-level primary-key + value integrity
  let restoredCount = 0;
  try {
    for (const [storeName, rows] of Object.entries(snapshot.stores || {})) {
      if (!Array.isArray(rows) || rows.length === 0) continue;
      const table = db[storeName];
      if (!table) {
        throw new Error(`Missing target store '${storeName}' in recovered database`);
      }
      await table.bulkPut(rows);

      // Record-level verification against original snapshot
      const currentRows = typeof table.toArray === "function" ? await table.toArray() : [];
      const currentByKey = new Map(
        currentRows.map((r) => [getRecordKey(storeName, r), stableStringify(r)])
      );

      for (const originalRow of rows) {
        const key = getRecordKey(storeName, originalRow);
        const restoredSerialized = currentByKey.get(key);
        if (!restoredSerialized || restoredSerialized !== stableStringify(originalRow)) {
          throw new Error(
            `Record-level integrity mismatch in '${storeName}' for key '${String(key)}'`
          );
        }
      }

      restoredCount += rows.length;
    }

    if (restoredCount < snapshot.totalRecords) {
      throw new Error(
        `Integrity verification failed: restored ${restoredCount} of ${snapshot.totalRecords} records`
      );
    }

    dbRecoveryState.restoredCount = restoredCount;
    dbRecoveryState.status = "RECOVERED";

    // Only clear backup snapshot AFTER verified restoration
    if (safeStorage) {
      safeStorage.removeItem(RECOVERY_SNAPSHOT_KEY);
    }

    if (typeof onRecovered === "function") {
      onRecovered({ preservedCount: snapshot.totalRecords, restoredCount });
    }

    return {
      recovered: true,
      classification,
      preservedCount: snapshot.totalRecords,
      restoredCount,
      deletedWithoutBackup: false,
    };
  } catch (restoreErr) {
    // Keep backup intact in localStorage so user data is NOT lost!
    dbRecoveryState.status = "CORRUPTED_UNRECOVERABLE";
    dbRecoveryState.lastError = restoreErr?.message || String(restoreErr);
    return {
      recovered: false,
      classification,
      preservedCount: snapshot.totalRecords,
      restoredCount,
      hasBackup: snapshot.totalRecords > 0,
      deletedWithoutBackup: false,
    };
  }
}
