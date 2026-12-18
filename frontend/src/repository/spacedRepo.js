import { db } from "../db/db";
import { calculateNextReview, convertToQualityRating } from "../utils/spacedRepetition";
import { fetchSpacedReviews } from "../api";
import { networkService } from "../services/networkService";
import { getActiveUserId } from "../supabase";
import { buildTopicKey } from "../infrastructure/persistence/topicKey.js";
import { enqueueOutboxItem, outboxWorker } from "../infrastructure/sync/OutboxWorker.js";

export const spacedRepo = {
  /**
   * Record a review attempt and update the scheduled next review date.
   * Writes to IndexedDB first, then enqueues durable user-scoped outbox delivery.
   */
  async updateReviewSchedule(topicId, isCorrect, confidence = "medium", meta = {}) {
    try {
      const { sid, cid, userId } = meta;
      const uid = userId || getActiveUserId();
      const topicKey = buildTopicKey(sid, cid, topicId);
      const nowIso = new Date().toISOString();

      const targetDb = meta._db || db;
      const existing = await targetDb.spaced_reviews.get([uid, topicId]).catch(() => null);

      const quality = convertToQualityRating(isCorrect, confidence);
      const nextData = calculateNextReview(quality, existing);
      const isAuthenticated = Boolean(uid && uid !== "anonymous");
      const prevMastery = Number.isFinite(Number(existing?.mastery_score))
        ? Number(existing.mastery_score)
        : 0.35;
      const computedMastery = isCorrect
        ? Math.min(1, Number((prevMastery + (quality >= 4 ? 0.25 : 0.15)).toFixed(3)))
        : Math.max(0, Number((prevMastery - 0.2).toFixed(3)));
      const masteryScore = Number.isFinite(Number(meta.masteryScore))
        ? Math.max(0, Math.min(1, Number(meta.masteryScore)))
        : computedMastery;
      const learningState =
        meta.learningState ||
        (meta.hasConfirmedMisconception
          ? "misconception"
          : isCorrect && nextData.repetitions >= 2 && masteryScore >= 0.75
            ? "mastered"
            : "learning");

      // Atomic IndexedDB transaction: spaced_reviews domain write + sync_outbox record
      const persistAtomically = async () => {
        await targetDb.spaced_reviews.put({
          user_id: uid,
          topic_id: topicId,
          topic_key: topicKey || null,
          subject_id: sid || null,
          chapter_key: cid || null,
          ...nextData,
          learning_state: learningState,
          mastery_score: masteryScore,
          client_updated_at: nowIso,
          updated_at: nowIso,
        });

        if (isAuthenticated && topicKey && targetDb?.sync_outbox) {
          await enqueueOutboxItem(targetDb, {
            idempotencyKey: `spaced_review_${uid}_${topicKey}_${nowIso}`,
            userId: uid,
            entityType: "spaced_review",
            entityId: topicKey,
            operation: "UPSERT",
            createdAt: nowIso,
            payload: {
              user_id: uid,
              topic_key: topicKey,
              topic_title: topicId,
              subject_id: sid || null,
              chapter_key: cid || null,
              next_review_at: nextData.next_review_at,
              interval_days: nextData.interval_days,
              ease_factor: nextData.ease_factor,
              repetitions: nextData.repetitions,
              last_reviewed_at: nowIso,
              client_updated_at: nowIso,
            },
          });
        }
      };

      if (targetDb?.sync_outbox && typeof targetDb.transaction === "function") {
        await targetDb.transaction(
          "rw",
          [targetDb.spaced_reviews, targetDb.sync_outbox],
          persistAtomically
        );
      } else {
        await persistAtomically();
      }

      if (isAuthenticated && topicKey && networkService.isOnline && !meta._db) {
        outboxWorker.flushForUser(uid).catch(() => {});
      }

      return nextData;
    } catch (err) {
      console.error("Failed to update spaced review schedule:", err);
    }
  },

  /**
   * Get all topics currently due for review (next_review_at <= NOW) for a specific user.
   * Hydrates from Supabase user_review_queue if online.
   */
  async getDueReviews(userId) {
    try {
      const uid = userId || getActiveUserId();

      // Hydrate from Supabase if online and authenticated
      if (uid && networkService.isOnline) {
        try {
          const remoteReviews = await fetchSpacedReviews();
          if (Array.isArray(remoteReviews) && remoteReviews.length > 0) {
            for (const r of remoteReviews) {
              const topicTitle = r.topic_title || "";
              if (!topicTitle) continue;
              const existing = await db.spaced_reviews.get([uid, topicTitle]).catch(() => null);

              // Only hydrate if local data is absent or stale
              if (!existing || existing.next_review_at !== r.next_review_at) {
                await db.spaced_reviews.put({
                  user_id: uid,
                  topic_id: topicTitle,
                  next_review_at: r.next_review_at,
                  interval_days: r.interval_days || 1,
                  ease_factor: r.ease_factor || 2.5,
                  repetitions: r.repetitions || 0,
                  updated_at: new Date().toISOString(),
                }).catch(() => {});
              }
            }
          }
        } catch {
          // Hydration failed — fall back to local data
        }
      }

      // Return from local IndexedDB, filtered strictly by user_id and due date
      const now = new Date().toISOString();
      const allUserReviews = await db.spaced_reviews
        .where("user_id")
        .equals(uid)
        .toArray()
        .catch(() => []);

      return allUserReviews.filter((r) => r.next_review_at <= now);
    } catch (err) {
      console.error("Failed to get due reviews:", err);
      return [];
    }
  },

  /**
   * Get all spaced review records for a specific user (offline-first).
   */
  async getAllReviews(userId = null, options = {}) {
    try {
      const uid = userId || getActiveUserId();
      if (!uid) return [];
      const targetDb = options._db || db;
      if (!targetDb?.spaced_reviews) return [];
      return await targetDb.spaced_reviews
        .where("user_id")
        .equals(uid)
        .toArray()
        .catch(() => []);
    } catch (err) {
      console.error("Failed to get all reviews:", err);
      return [];
    }
  },

  /**
   * Get spaced review metadata for a single topic.
   */
  async getTopicReviewInfo(topicId, userId = null) {
    try {
      const uid = userId || getActiveUserId();
      return await db.spaced_reviews.get([uid, topicId]).catch(() => null);
    } catch (err) {
      console.error("Failed to get topic review info:", err);
      return null;
    }
  },

  /**
   * Alias for getDueReviews to satisfy getDueItems calls
   */
  async getDueItems(userId) {
    return this.getDueReviews(userId);
  },
};

