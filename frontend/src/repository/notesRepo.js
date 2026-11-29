import { db } from "../db/db";
import { fetchNote as apiFetchNote } from "../api";
import { networkService } from "../services/networkService";
import { buildTopicKey } from "../infrastructure/persistence/topicKey.js";
import { enqueueOutboxItem, outboxWorker } from "../infrastructure/sync/OutboxWorker.js";

export const notesRepo = {
  /**
   * Save or update personal notes for a topic.
   * Writes to IndexedDB first, then enqueues durable user-scoped outbox delivery.
   */
  async saveNote(topicId, noteText, meta = {}) {
    try {
      const { sid, cid, userId } = meta;
      const uid = userId || null;
      const topicKey = buildTopicKey(sid, cid, topicId);
      const nowIso = new Date().toISOString();

      const targetDb = meta._db || db;
      const isAuthenticated = Boolean(uid && uid !== "anonymous");

      // Atomic IndexedDB transaction: user_notes domain write + sync_outbox record
      const persistAtomically = async () => {
        await targetDb.user_notes.put({
          user_id: uid,
          topic_id: topicId,
          topic_key: topicKey || null,
          subject_id: sid || null,
          chapter_key: cid || null,
          note_text: noteText,
          client_updated_at: nowIso,
          updated_at: nowIso,
        });

        if (isAuthenticated && topicKey && targetDb?.sync_outbox) {
          await enqueueOutboxItem(targetDb, {
            idempotencyKey: `user_note_${uid}_${topicKey}_${nowIso}`,
            userId: uid,
            entityType: "user_note",
            entityId: topicKey,
            operation: "UPSERT",
            createdAt: nowIso,
            payload: {
              user_id: uid,
              topic_key: topicKey,
              topic_title: topicId,
              subject_id: sid || null,
              chapter_key: cid || null,
              note_text: String(noteText ?? ""),
              client_updated_at: nowIso,
            },
          });
        }
      };

      if (targetDb?.sync_outbox && typeof targetDb.transaction === "function") {
        await targetDb.transaction(
          "rw",
          [targetDb.user_notes, targetDb.sync_outbox],
          persistAtomically
        );
      } else {
        await persistAtomically();
      }

      if (isAuthenticated && topicKey && networkService.isOnline && !meta._db) {
        outboxWorker.flushForUser(uid).catch(() => {});
      }
    } catch (err) {
      console.error("Failed to save note:", err);
    }
  },

  /**
   * Fetch personal note for a topic.
   * Tries local IndexedDB first, then falls back to Supabase if online.
   *
   * @param {string} topicId
   * @param {{ sid?: string, cid?: string, userId?: string }} meta - needed to scope to user and hydrate from remote
   * @returns {Promise<string>}
   */
  async getNote(topicId, meta = {}) {
    try {
      const { sid, cid, userId } = meta;
      const uid = userId || null;

      // 1. Try local IndexedDB first
      let record = null;
      if (uid) {
        record = await db.user_notes.get([uid, topicId]);
      } else {
        // Guest: try unscoped lookup (old primary key format fallback)
        const all = await db.user_notes.where("topic_id").equals(topicId).toArray();
        record = all.find(n => !n.user_id) || null;
      }

      if (record) return record.note_text || "";

      // 2. If online and authenticated, fetch from Supabase to hydrate local store
      if (uid && sid && cid && networkService.isOnline) {
        const remoteText = await apiFetchNote(sid, cid, topicId);
        if (remoteText) {
          // Hydrate local store
          await db.user_notes.put({
            user_id: uid,
            topic_id: topicId,
            note_text: remoteText,
            updated_at: new Date().toISOString(),
          }).catch(() => {});
        }
        return remoteText || "";
      }

      return "";
    } catch (err) {
      console.error("Failed to fetch note:", err);
      return "";
    }
  }
};
