/**
 * Achievement Repository (Phase 3C Closeout — Condition A & F)
 *
 * Guarantees achievements ALWAYS have an authoritative local record in
 * `db.user_achievements` committed atomically in the SAME IndexedDB transaction
 * as their `sync_outbox` delivery entry. The outbox is NEVER the sole durable record.
 */

import db from "../db/db.js";
import { getActiveUserId } from "../supabase.js";
import { enqueueOutboxItem, outboxWorker } from "../infrastructure/sync/OutboxWorker.js";

export class AchievementRepository {
  constructor(database = db) {
    this.db = database;
  }

  async unlockAchievement(achievementName, { userId = null, unlockedAt = null } = {}) {
    const uid =
      userId ||
      (typeof getActiveUserId === "function" ? getActiveUserId() : null) ||
      null;
    const cleanName = String(achievementName || "").trim();
    if (!uid || !cleanName || !this.db?.user_achievements) {
      return { saved: false, reason: "invalid_args" };
    }

    const nowIso = unlockedAt || new Date().toISOString();
    const record = {
      user_id: uid,
      achievement_name: cleanName,
      unlocked_at: nowIso,
    };

    const isAuthenticated = Boolean(uid && uid !== "anonymous");
    let queued = false;

    const commitLocalAndOutbox = async () => {
      const existing = await this.db.user_achievements
        .get([uid, cleanName])
        .catch(() => null);
      if (existing) {
        return { alreadyUnlocked: true };
      }

      await this.db.user_achievements.put(record);

      if (isAuthenticated && this.db?.sync_outbox) {
        const enq = await enqueueOutboxItem(this.db, {
          idempotencyKey: `achievement_${uid}_${cleanName}`,
          userId: uid,
          entityType: "achievement",
          entityId: cleanName,
          operation: "UPSERT",
          createdAt: nowIso,
          payload: record,
        });
        queued = Boolean(enq?.enqueued);
      }
      return { alreadyUnlocked: false };
    };

    let res;
    if (this.db?.sync_outbox && typeof this.db.transaction === "function") {
      res = await this.db.transaction(
        "rw",
        [this.db.user_achievements, this.db.sync_outbox],
        commitLocalAndOutbox
      );
    } else {
      res = await commitLocalAndOutbox();
    }

    if (queued && typeof window !== "undefined" && navigator?.onLine) {
      outboxWorker.flushForUser(uid).catch(() => {});
    }

    return { saved: true, deduplicated: Boolean(res?.alreadyUnlocked), queued };
  }

  async getAchievements(userId = null) {
    const uid =
      userId ||
      (typeof getActiveUserId === "function" ? getActiveUserId() : null) ||
      null;
    if (!uid || !this.db?.user_achievements) return [];
    return await this.db.user_achievements
      .where("user_id")
      .equals(uid)
      .toArray()
      .catch(() => []);
  }
}

export const achievementRepo = new AchievementRepository();
