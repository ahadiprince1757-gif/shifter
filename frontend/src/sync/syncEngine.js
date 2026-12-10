import { db } from "../db/db";
import { curriculumRepo } from "../repository/curriculumRepo";
import { topicRepo } from "../repository/topicRepo";
import { fetchCurriculum, fetchTopicContent } from "../api";
import { networkService } from "../services/networkService";
import { getActiveUserId } from "../supabase";
import { outboxWorker } from "../infrastructure/sync/OutboxWorker.js";
import staticCurriculum from "../data/curriculum.json";
import { getBundledTopic, seedBundledTopics } from "../data/contentLoader";

// Canonical subject IDs — only these are ever kept in local storage.
const CANONICAL_SUBJECT_IDS = new Set(["math", "physics", "chemistry", "biology", "english", "computer"]);
const CANONICAL_IDS = Object.freeze(Array.from(CANONICAL_SUBJECT_IDS));

/**
 * Check if an error is a transient network failure (not a server/logic error).
 */
function isNetworkError(err) {
  if (!err) return false;
  const msg = err.message || "";
  return (
    msg === "Failed to fetch" ||
    msg.includes("NetworkError") ||
    msg.includes("ERR_NETWORK") ||
    msg.includes("ERR_NAME_NOT_RESOLVED") ||
    msg.includes("Load failed")
  );
}

class SyncEngine {
  constructor() {
    this.isSyncing = false;
    this.pendingSyncOptions = null;
    
    // Auto-sync when network comes online
    networkService.subscribe((state, previousStatus) => {
      const isOnlineNow = Boolean(state?.isOnline || state?.status === "ONLINE" || state?.status === "DEGRADED" || state === true);
      const wasNotOnlineBefore = !previousStatus || previousStatus !== "ONLINE";
      if (isOnlineNow && wasNotOnlineBefore) {
        this.syncAll();
      }
    });
  }

  /**
   * Seed from the bundled static curriculum.json if IndexedDB has no subjects.
   * This means the app always shows the 6 subjects immediately — even offline
   * on first load, even if the backend is down.
   */
  async seedFromStatic() {
    try {
      const canonical = staticCurriculum.filter(s => CANONICAL_SUBJECT_IDS.has(s.id));
      const count = await db.curriculum.count();
      if (count === 0 && canonical.length > 0) {
        await curriculumRepo.upsertBatch(canonical.map(c => ({ ...c, is_deleted: false })));
        console.log("[Sync] Seeded from static curriculum:", canonical.map(s => s.id).join(", "));
      }
      // Purge any dead/non-canonical subjects from Dexie
      const allLocal = await db.curriculum.toArray();
      const nonCanonical = allLocal.filter(s => !CANONICAL_SUBJECT_IDS.has(s.id));
      if (nonCanonical.length > 0) {
        await Promise.all(nonCanonical.map(s => db.curriculum.delete(s.id)));
      }

      // Idempotently seed bundled educational topics into IndexedDB
      await seedBundledTopics();
    } catch (e) {
      console.warn("[Sync] Static seed failed:", e);
    }
  }

  async syncAll(options = {}) {
    const { force = false, minIntervalMs = 5 * 60 * 1000 } = options;

    // Coalesce requests arriving while a sync is in flight so authenticated or
    // reconnect syncs are never silently dropped.
    if (this.isSyncing) {
      this.pendingSyncOptions = {
        force: Boolean(this.pendingSyncOptions?.force || options.force),
        minIntervalMs: options.minIntervalMs ?? this.pendingSyncOptions?.minIntervalMs,
      };
      return;
    }
    this.isSyncing = true;

    try {
      // Always prepare lightweight local curriculum metadata first.
      await this.seedFromStatic();

      if (!navigator.onLine) return;

      // If network status is CHECKING, wait up to 5s for connectivity check to complete.
      if (networkService.status === "CHECKING") {
        await networkService.waitForOnline(5000);
      }

      if (!networkService.isOnline) return;

      // Never skip sync when pending user-scoped outbox or legacy queue items exist.
      if (!force) {
        try {
          const activeUserId = getActiveUserId();
          const hasPending = await outboxWorker.hasPendingWork(activeUserId);
          if (!hasPending) {
            const meta = await db.sync_metadata.get("curriculum");
            if (meta?.last_synced_at && (Date.now() - meta.last_synced_at < minIntervalMs)) {
              return;
            }
          }
        } catch (e) {
          // Fall back to normal sync on check failure.
        }
      }

      // Process UP sync, then pull server changes down to local storage.
      await this.pushUpSync();
      await this.pullDownSync();
    } catch (error) {
      if (isNetworkError(error)) {
        console.debug("[Sync] Skipped — device appears offline or network is unstable.");
      } else {
        console.warn("[Sync] Sync note:", error?.message || error);
      }
    } finally {
      this.isSyncing = false;
      if (this.pendingSyncOptions) {
        const nextOptions = this.pendingSyncOptions;
        this.pendingSyncOptions = null;
        await this.syncAll(nextOptions);
      }
    }
  }

  async pushUpSync() {
    // 1. Safely migrate or quarantine legacy queue rows (Safeguard B: never guesses owner!)
    await outboxWorker.migrateLegacyQueues().catch((err) => {
      console.warn("[Sync] Legacy queue migration note:", err?.message || err);
    });

    // 2. Flush strictly the active authenticated user's sync_outbox entries
    const activeUserId = getActiveUserId();
    if (!activeUserId) return;

    await outboxWorker.flushForUser(activeUserId).catch((err) => {
      if (isNetworkError(err)) {
        console.debug("[Sync] Outbox flush deferred (offline).");
      } else {
        console.warn("[Sync] Outbox flush note:", err?.message || err);
      }
    });
  }

  async pullDownSync() {
    if (!navigator.onLine) return;

    try {
      // Lazy prefetch: Only fetch curriculum high-level data
      const curriculumData = await fetchCurriculum();
      
      // Store in DB, assuming the server sends an array of curriculum subjects
      if (Array.isArray(curriculumData) && curriculumData.length > 0) {
        // Filter to only canonical subjects before storing
        const canonical = curriculumData.filter((s) => CANONICAL_SUBJECT_IDS.has(s.id));

        await curriculumRepo.upsertBatch(canonical.map(c => ({
          ...c,
          is_deleted: false, 
        })));

        // Soft-delete any subjects in Dexie that are NOT in the canonical list
        // (handles the case where old subjects were previously synced)
        const allLocal = await db.curriculum.toArray();
        const toDelete = allLocal
          .filter(s => !CANONICAL_SUBJECT_IDS.has(s.id))
          .map(s => s.id);
        if (toDelete.length > 0) {
          await Promise.all(toDelete.map(id => curriculumRepo.softDelete(id)));
          console.log("[Sync] Purged non-canonical subjects:", toDelete.join(", "));
        }
        
        await db.sync_metadata.put({
          table_name: "curriculum",
          last_synced_at: Date.now()
        });
      }
    } catch (err) {
      if (isNetworkError(err)) {
        console.debug("[Sync] Down-sync skipped — network unavailable.");
      } else {
        console.debug("[Sync] DOWN sync note:", err?.message || err);
      }
    }
  }

  /**
   * Lazily ensure specific chapter/topic content is in Dexie.
   * IndexedDB is the primary local source of truth.
   * If not yet present in Dexie, it pulls from the bundled chunk and writes to Dexie.
   * A non-blocking background refresh is triggered if online.
   */
  async prefetchTopic(subjectId, chapterId, topicId) {
    // 1. Read IndexedDB first
    let local = await topicRepo.getTopic(subjectId, chapterId, topicId).catch(() => null);

    // 2. If not in IndexedDB, fall back to bundled chunk immediately
    if (!local?.data) {
      const bundled = await getBundledTopic(subjectId, chapterId, topicId);
      if (bundled?.data) {
        await topicRepo.upsertBatch([bundled]).catch(() => {});
        local = bundled;
      }
    }

    // 3. Trigger background refresh without blocking if online
    if (typeof navigator !== "undefined" && navigator.onLine) {
      this.refreshTopicInBackground(subjectId, chapterId, topicId).catch(() => {});
    }

    return local?.data || null;
  }

  /**
   * Non-blocking background sync for a single topic.
   * Updates Dexie quietly if the server returns fresh content.
   * Never throws or interrupts user learning.
   */
  async refreshTopicInBackground(subjectId, chapterId, topicId) {
    const key = `${subjectId}|${chapterId}|${topicId}`;
    this._recentTopicRefreshes = this._recentTopicRefreshes || new Map();
    this._inFlightTopicRefreshes = this._inFlightTopicRefreshes || new Set();

    const lastRefresh = this._recentTopicRefreshes.get(key) || 0;
    if (this._inFlightTopicRefreshes.has(key) || Date.now() - lastRefresh < 60_000) {
      return;
    }

    this._inFlightTopicRefreshes.add(key);
    this._recentTopicRefreshes.set(key, Date.now());
    try {
      const topicData = await fetchTopicContent(subjectId, chapterId, topicId);
      const hasRemoteNotes = Boolean(
        typeof topicData?.notes === "string" && topicData.notes.trim().length > 0
      );
      const hasRemoteQs = Array.isArray(topicData?.qs) && topicData.qs.length > 0;

      if (topicData && (hasRemoteNotes || hasRemoteQs)) {
        const existing = await topicRepo.getTopic(subjectId, chapterId, topicId).catch(() => null);
        const existingData = existing?.data || {};
        const mergedData = {
          ...existingData,
          ...topicData,
          notes: hasRemoteNotes ? topicData.notes : existingData.notes,
          qs: hasRemoteQs ? topicData.qs : existingData.qs,
        };
        await topicRepo.upsertBatch([{
          id: existing?.id || key,
          curriculum_id: subjectId,
          chapter_id: chapterId,
          data: mergedData,
          is_deleted: false,
        }]);
      }
    } catch (err) {
      // Quiet background failure — do not log scary error or disrupt user
      console.debug(`[Sync] Background refresh skipped for "${topicId}":`, err?.message || err);
    } finally {
      this._inFlightTopicRefreshes.delete(key);
    }
  }
}

export const syncEngine = new SyncEngine();
