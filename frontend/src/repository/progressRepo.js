import { db } from "../db/db";
import { networkService } from "../services/networkService";
import { getActiveUserId } from "../supabase";
import { buildTopicKey } from "../infrastructure/persistence/topicKey.js";
import { enqueueOutboxItem, outboxWorker } from "../infrastructure/sync/OutboxWorker.js";

export const progressRepo = {
  /**
   * Save user progress locally AND enqueue durable user-scoped sync_outbox delivery.
   * Writes to IndexedDB first (offline-first), then triggers non-blocking outbox flush.
   */
  async saveProgress(progressData) {
    const userId = progressData.userId || getActiveUserId();
    const topicId = progressData.topicId;
    const { sid, cid, completed, score, mastered, confidenceLevel } = progressData;
    const topicKey = buildTopicKey(sid, cid, topicId);
    const nowIso = new Date().toISOString();

    const progressRecord = {
      id: progressData.id || (userId ? `${userId}_${topicKey || topicId}` : crypto.randomUUID()),
      user_id: userId,
      topic_id: topicId,
      topic_key: topicKey || null,
      subject_id: sid || null,
      chapter_key: cid || null,
      completed: Boolean(completed),
      score: score ?? null,
      mastered: Boolean(mastered),
      confidence_level: confidenceLevel ?? "medium",
      data: progressData.data, // raw quiz results/score
      sync_status: "pending",
      client_updated_at: nowIso,
      updated_at: Date.now(),
    };

    // Atomic IndexedDB transaction: authoritative domain write + outbox delivery record
    const targetDb = progressData._db || db;
    const isAuthenticated = Boolean(userId && userId !== "anonymous");
    const persistAtomically = async () => {
      await targetDb.user_progress.put(progressRecord);

      if (isAuthenticated && topicKey && targetDb?.sync_outbox) {
        await enqueueOutboxItem(targetDb, {
          idempotencyKey: `progress_${userId}_${topicKey}_${Date.now()}`,
          userId,
          entityType: "progress",
          entityId: topicKey,
          operation: "UPSERT",
          createdAt: nowIso,
          payload: {
            user_id: userId,
            topic_id: progressData.numericTopicId ?? null,
            topic_key: topicKey,
            topic_title: topicId,
            subject_id: sid || null,
            chapter_key: cid || null,
            completed: Boolean(completed),
            score: score ?? null,
            mastery_score: score ?? 0,
            mastered: Boolean(mastered),
            mastered_at: mastered ? nowIso : null,
            confidence_level: confidenceLevel ?? "medium",
            last_studied_at: nowIso,
            client_updated_at: nowIso,
          },
        });
      }
    };

    if (targetDb?.sync_outbox && typeof targetDb.transaction === "function") {
      await targetDb.transaction(
        "rw",
        [targetDb.user_progress, targetDb.sync_outbox],
        persistAtomically
      );
    } else {
      await persistAtomically();
    }

    if (isAuthenticated && topicKey && networkService.isOnline && !progressData._db) {
      outboxWorker.flushForUser(userId).catch(() => {});
    }

    return progressRecord;
  },

  /**
   * Get all unsynced progress for UP sync.
   */
  async getUnsyncedProgress() {
    return db.user_progress.where("sync_status").equals("pending").toArray();
  },

  /**
   * Mark progress as synced locally.
   */
  async markSynced(id) {
    return db.user_progress.update(id, { sync_status: "synced" });
  },
};
