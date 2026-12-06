/**
 * Account Deletion & Local Device Purge Service (Phase 2 & Phase 3 Local Cleanup)
 *
 * Calls `DELETE /api/account` with the authenticated user's Bearer JWT,
 * verifies the server reports `COMPLETED` (or `alreadyCompleted`), and then
 * purges all user-scoped local session tokens, sync outboxes, `local_attempt_evidence`,
 * and IndexedDB/localStorage state without affecting shared curriculum or
 * other accounts on the same device.
 */

import { db as localDb } from "../db/db.js";
import legacyProgressDb from "../utils/db.js";
import { supabase, getActiveSession } from "../supabase.js";
import { haltSyncForUser, clearQueuedEventsForUser } from "../utils/analytics.js";
import { clearStudentMemoryCache } from "../utils/studentMemoryModel.js";

function resolveApiBase() {
  const env = typeof import.meta !== "undefined" && import.meta.env ? import.meta.env : {};
  const rawBase = env.PROD
    ? env.VITE_API_URL &&
      !env.VITE_API_URL.includes("localhost") &&
      !env.VITE_API_URL.includes("vercel.app") &&
      env.VITE_API_URL.startsWith("http")
      ? env.VITE_API_URL
      : "https://shifter-i49i.onrender.com"
    : env.VITE_API_URL || "http://localhost:3001";
  return rawBase.replace(/\/$/, "") + "/api";
}

const USER_SCOPED_DEXIE_TABLES = [
  "sync_outbox",
  "pending_attempts_sync",
  "local_repair_events",
  "local_learner_skill_state",
  "local_attempts",
  "user_mistakes",
  "user_progress",
  "user_achievements",
  "spaced_reviews",
  "user_notes",
  "user_note_revisions",
  "sync_checkpoints",
  "quarantined_sync_items",
];

async function deleteByField(table, field, value) {
  if (!table) return;
  if (typeof table.where === "function") {
    try {
      await table.where(field).equals(value).delete();
      return;
    } catch {
      // Fallback to manual filter + bulkDelete
    }
  }
  const all = await table.toArray?.().catch(() => []);
  if (!Array.isArray(all)) return;
  const keys = all
    .filter((r) => r?.[field] === value)
    .map((r) => r?.id)
    .filter((id) => id != null);
  if (keys.length > 0 && typeof table.bulkDelete === "function") {
    await table.bulkDelete(keys);
  }
}

/**
 * Purges all local device state, outboxes, `local_attempt_evidence`, and
 * cached credentials for `userId` while preserving shared curriculum and
 * other accounts' local data.
 */
export async function purgeLocalAccountState({
  userId = null,
  database = localDb,
  legacyDb = legacyProgressDb,
  storage = typeof localStorage !== "undefined" ? localStorage : null,
  sessionStorageRef = typeof sessionStorage !== "undefined" ? sessionStorage : null,
} = {}) {
  if (userId) {
    haltSyncForUser(userId);
    try {
      clearQueuedEventsForUser(userId);
    } catch {
      // Non-fatal in environments without global localStorage
    }
  }
  clearStudentMemoryCache();

  if (database) {
    // 1. Collect target user's attempt IDs BEFORE deleting `local_attempts`
    //    so linked `local_attempt_evidence` rows (keyed by `attempt_id`) can be removed.
    let attemptIds = [];
    if (userId && database.local_attempts && typeof database.local_attempts.toArray === "function") {
      try {
        const allAttempts = await database.local_attempts.toArray();
        const userAttempts = allAttempts.filter((a) => a?.user_id === userId);
        attemptIds = Array.from(
          new Set(
            userAttempts
              .flatMap((a) => [a?.id, a?.submission_id])
              .filter((v) => v != null)
          )
        );
      } catch {
        attemptIds = [];
      }
    }

    // 2. Delete matching `local_attempt_evidence` rows
    if (attemptIds.length > 0 && database.local_attempt_evidence) {
      try {
        for (const attemptId of attemptIds) {
          await deleteByField(database.local_attempt_evidence, "attempt_id", attemptId);
        }
        // Verify no evidence records belonging to deleted attempts remain
        const remainingEvidence = await database.local_attempt_evidence.toArray?.().catch(() => []);
        if (Array.isArray(remainingEvidence)) {
          const leftoverIds = remainingEvidence
            .filter((e) => attemptIds.includes(e?.attempt_id))
            .map((e) => e?.id)
            .filter((id) => id != null);
          if (leftoverIds.length > 0 && typeof database.local_attempt_evidence.bulkDelete === "function") {
            await database.local_attempt_evidence.bulkDelete(leftoverIds);
          }
        }
      } catch {
        // Non-fatal per-table cleanup
      }
    }

    // 3. Purge all 13 user-scoped Dexie tables strictly for `userId`
    for (const tableName of USER_SCOPED_DEXIE_TABLES) {
      const table = database[tableName];
      if (!table || !userId) continue;
      try {
        await deleteByField(table, "user_id", userId);
      } catch {
        // Non-fatal per-table cleanup
      }
    }

    // 4. Safely purge legacy queues (`pending_mistake_sync`, `change_log`) for `userId`
    //    or un-owned legacy entries without touching another account's queued items.
    for (const legacyQueue of ["pending_mistake_sync", "change_log"]) {
      const table = database[legacyQueue];
      if (!table || typeof table.toArray !== "function") continue;
      try {
        const rows = await table.toArray();
        const keysToDelete = rows
          .filter((r) => {
            const owner = r?.user_id || r?.payload?.user_id || null;
            return !owner || (userId && owner === userId);
          })
          .map((r) => r?.id)
          .filter((id) => id != null);
        if (keysToDelete.length > 0 && typeof table.bulkDelete === "function") {
          await table.bulkDelete(keysToDelete);
        }
      } catch {
        // Non-fatal
      }
    }
  }

  // 5. Clear legacy TixarProgressDB.mastered entries for userId
  if (legacyDb?.mastered) {
    try {
      const allLegacy = await legacyDb.mastered.toArray().catch(() => []);
      const keys = allLegacy
        .filter((r) => !userId || r.userId === userId || !r.userId)
        .map((r) => (r.userId ? [r.userId, r.topicKey] : r.topicKey));
      if (keys.length > 0 && typeof legacyDb.mastered.bulkDelete === "function") {
        await legacyDb.mastered.bulkDelete(keys).catch(() => {});
      }
    } catch {
      // Non-fatal
    }
  }

  // 6. Clear cached session & user-specific localStorage keys (preserve other users)
  if (storage) {
    try {
      storage.removeItem("shifter_cached_session");
      storage.removeItem("shifter_current_user_id");
      storage.removeItem("tixar_onboarded");
      if (userId) {
        storage.removeItem(`Tixar_mastered_${userId}`);
        storage.removeItem(`Tixar_mastered_last_fetch_${userId}`);
        storage.removeItem(`lastTopic_${userId}`);
        storage.removeItem(`tixar_learning_events_${userId}`);
      }
    } catch {
      // Ignore storage errors
    }
  }

  if (sessionStorageRef) {
    try {
      sessionStorageRef.removeItem("tixar_pending_subject");
    } catch {
      // Ignore
    }
  }
}

/**
 * Permanently deletes the authenticated user's account and associated data on
 * the server, verifies `COMPLETED` (or `alreadyCompleted`), then purges local state.
 */
export async function requestAccountDeletion({
  accessToken = null,
  userId = null,
  apiBase = resolveApiBase(),
  fetchFn = typeof fetch === "function" ? fetch : null,
  database = localDb,
  legacyDb = legacyProgressDb,
  supabaseClient = supabase,
  storage = typeof localStorage !== "undefined" ? localStorage : null,
  sessionStorageRef = typeof sessionStorage !== "undefined" ? sessionStorage : null,
} = {}) {
  const session = getActiveSession();
  const token = accessToken || session?.access_token;
  const resolvedUserId = userId || session?.user?.id || null;

  if (!token) {
    const err = new Error("Authentication required to delete account");
    err.status = 401;
    err.code = "UNAUTHORIZED";
    throw err;
  }
  if (!fetchFn) {
    throw new Error("Network fetch unavailable");
  }

  const response = await fetchFn(`${apiBase}/account`, {
    method: "DELETE",
    headers: {
      Authorization: `Bearer ${token}`,
    },
  });

  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    const err = new Error(body?.error || `Account deletion failed (HTTP ${response.status})`);
    err.status = response.status;
    err.code = body?.code || null;
    err.deletionStatus = body?.deletionStatus || null;
    err.requestId = body?.requestId || null;
    throw err;
  }

  const isVerifiedComplete =
    body?.deleted === true &&
    (body?.status === "COMPLETED" || body?.alreadyCompleted === true || body?.verified === true);

  if (!isVerifiedComplete) {
    const err = new Error("Account deletion could not be verified as completed");
    err.status = 500;
    err.code = body?.code || "VERIFICATION_INCOMPLETE";
    err.deletionStatus = body?.deletionStatus || body?.status || "FAILED_RETRYABLE";
    err.requestId = body?.requestId || null;
    throw err;
  }

  await purgeLocalAccountState({
    userId: resolvedUserId,
    database,
    legacyDb,
    storage,
    sessionStorageRef,
  });

  try {
    await supabaseClient?.auth?.signOut?.();
  } catch {
    // Session is already deleted server-side
  }

  return body;
}
