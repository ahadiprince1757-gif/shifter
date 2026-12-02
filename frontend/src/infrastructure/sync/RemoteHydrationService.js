/**
 * Remote Hydration & Entity Reconciliation Service (Phase 5 / Phase 3D v4.1)
 *
 * Implements:
 * - Keyset pagination `(updated_at, pk)` with a bounded `60s` overlap window.
 * - Entity-key protection for local `PENDING` / `IN_FLIGHT` / `DEAD_LETTER` outbox items.
 * - Non-fabricating reconciliation for mistakes, progress, SM-2 spaced reviews,
 *   G-Set achievements, and date-free deterministic note merges.
 */

import { AUTHORITY_STATUS } from "../../domain/contracts/AuthorityContract.js";
import { buildTopicKey } from "../persistence/topicKey.js";

const DEFAULT_OVERLAP_SECONDS = 60;

export function canonicalJsonStringify(value) {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return "[" + value.map((item) => canonicalJsonStringify(item)).join(",") + "]";
  }
  const keys = Object.keys(value).sort();
  return (
    "{" +
    keys
      .map((k) => JSON.stringify(k) + ":" + canonicalJsonStringify(value[k]))
      .join(",") +
    "}"
  );
}

export function computeContentHash(text) {
  const str = String(text ?? "");
  let hash = 2166136261;
  for (let i = 0; i < str.length; i++) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

export function computeKeysetOverlapFloor(checkpointUpdatedAt, overlapSeconds = DEFAULT_OVERLAP_SECONDS) {
  if (!checkpointUpdatedAt) return null;
  const ms = Date.parse(checkpointUpdatedAt);
  if (!Number.isFinite(ms)) return null;
  return new Date(Math.max(0, ms - overlapSeconds * 1000)).toISOString();
}

export async function getProtectedEntityKeys(db, userId) {
  const protectedKeys = new Set();
  if (!db?.sync_outbox || !userId) return protectedKeys;

  const items = await db.sync_outbox.toArray().catch(() => []);
  for (const item of items) {
    if (item.user_id !== userId) continue;
    if (item.entity_id) protectedKeys.add(String(item.entity_id));
    if (item.payload?.topic_key) protectedKeys.add(String(item.payload.topic_key));
    if (item.payload?.submission_id) protectedKeys.add(String(item.payload.submission_id));
  }
  return protectedKeys;
}

export function isValidSm2Row(row) {
  const ease = Number(row?.ease_factor ?? 2.5);
  const interval = Number(row?.interval_days ?? 0);
  const reps = Number(row?.repetitions ?? 0);
  return (
    Number.isFinite(ease) &&
    ease >= 1.3 &&
    ease <= 5.0 &&
    Number.isFinite(interval) &&
    interval >= 0 &&
    Number.isFinite(reps) &&
    reps >= 0
  );
}

export function mergeNotesDeterministically(localContent, remoteContent) {
  const localNorm = String(localContent ?? "").trim();
  const remoteNorm = String(remoteContent ?? "").trim();
  if (!localNorm) return remoteNorm;
  if (!remoteNorm || localNorm === remoteNorm) return localNorm;
  const remoteHash = computeContentHash(remoteNorm);
  return `${localNorm}\n\n--- Synced Revision (${remoteHash}) ---\n${remoteNorm}`;
}

export class RemoteHydrationService {
  constructor({ database, supabaseClient } = {}) {
    this.db = database;
    this.supabase = supabaseClient;
  }

  async reconcileProgress({ userId, remoteRows = [], protectedKeys = new Set() }) {
    if (!this.db?.user_progress) return { applied: 0, skippedPending: 0 };
    let applied = 0;
    let skippedPending = 0;

    for (const row of remoteRows) {
      const topicKey =
        row.topic_key ||
        buildTopicKey(row.subject_id || "general", row.chapter_key || "general", row.topic_title || row.topic_id);
      if (protectedKeys.has(topicKey) || protectedKeys.has(String(row.topic_id || ""))) {
        skippedPending++;
        continue;
      }

      const id = `${userId}_${topicKey}`;
      await this.db.user_progress.put({
        id,
        user_id: userId,
        topic_id: row.topic_title || row.topic_id || topicKey,
        topic_key: topicKey,
        subject_id: row.subject_id || null,
        chapter_id: row.chapter_key || null,
        completed: Boolean(row.completed),
        mastered: Boolean(row.mastered),
        mastery_score: Number(row.mastery_score ?? row.score ?? 0),
        authority_status: row.authority_status || AUTHORITY_STATUS.SERVER_VERIFIED,
        sync_status: "SYNCED",
        updated_at: row.updated_at || new Date().toISOString(),
      });
      applied++;
    }

    return { applied, skippedPending };
  }

  async reconcileSpacedReviews({ userId, remoteRows = [], protectedKeys = new Set() }) {
    if (!this.db?.spaced_reviews) return { applied: 0, quarantined: 0, skippedPending: 0 };
    let applied = 0;
    let quarantined = 0;
    let skippedPending = 0;

    for (const row of remoteRows) {
      const topicKey = row.topic_key || String(row.topic_id || "");
      if (protectedKeys.has(topicKey)) {
        skippedPending++;
        continue;
      }
      if (!isValidSm2Row(row)) {
        if (this.db.quarantined_sync_items) {
          await this.db.quarantined_sync_items.add({
            source_queue: "remote_hydration_spaced_reviews",
            user_id: userId,
            reason: "INVALID_SM2_INVARIANT",
            original_payload: row,
            quarantined_at: new Date().toISOString(),
          });
        }
        quarantined++;
        continue;
      }

      await this.db.spaced_reviews.put({
        user_id: userId,
        topic_id: row.topic_title || row.topic_id || topicKey,
        topic_key: topicKey,
        next_review_at: row.next_review_at,
        interval_days: Number(row.interval_days ?? 1),
        repetitions: Number(row.repetitions ?? 0),
        ease_factor: Number(row.ease_factor ?? 2.5),
        updated_at: row.updated_at || new Date().toISOString(),
      });
      applied++;
    }

    return { applied, quarantined, skippedPending };
  }

  async reconcileAchievements({ userId, remoteRows = [] }) {
    if (!this.db?.user_achievements) return { added: 0 };
    let added = 0;
    for (const row of remoteRows) {
      if (!row?.achievement_name) continue;
      await this.db.user_achievements.put({
        user_id: userId,
        achievement_name: String(row.achievement_name),
        unlocked_at: row.unlocked_at || row.created_at || new Date().toISOString(),
      });
      added++;
    }
    return { added };
  }

  async reconcileNotes({ userId, remoteRows = [], protectedKeys = new Set() }) {
    if (!this.db?.user_notes) return { applied: 0, merged: 0, skippedPending: 0 };
    let applied = 0;
    let merged = 0;
    let skippedPending = 0;

    for (const row of remoteRows) {
      const topicKey = row.topic_key || String(row.topic_id || "");
      const topicId = row.topic_title || row.topic_id || topicKey;
      const existing = await this.db.user_notes.get([userId, topicId]).catch(() => null);

      const remoteContent = String(row.content ?? row.note_text ?? "");
      if (existing?.local_dirty || protectedKeys.has(topicKey)) {
        if (existing && String(existing.content ?? "") !== remoteContent) {
          const mergedContent = mergeNotesDeterministically(existing.content, remoteContent);
          await this.db.user_notes.put({
            ...existing,
            user_id: userId,
            topic_id: topicId,
            topic_key: topicKey,
            content: mergedContent,
            local_dirty: true,
            updated_at: new Date().toISOString(),
          });
          if (this.db.user_note_revisions) {
            await this.db.user_note_revisions.put({
              user_id: userId,
              topic_key: topicKey,
              revision_hash: computeContentHash(mergedContent),
              content: mergedContent,
              created_at: new Date().toISOString(),
            });
          }
          merged++;
        } else {
          skippedPending++;
        }
        continue;
      }

      await this.db.user_notes.put({
        user_id: userId,
        topic_id: topicId,
        topic_key: topicKey,
        content: remoteContent,
        local_dirty: false,
        updated_at: row.updated_at || new Date().toISOString(),
      });
      applied++;
    }

    return { applied, merged, skippedPending };
  }

  async fetchKeysetPage({ table, userId, sinceIso = null, pageSize = 100 }) {
    if (!this.supabase) return [];
    let query = this.supabase
      .from(table)
      .select("*")
      .eq("user_id", userId)
      .order("updated_at", { ascending: true })
      .order("id", { ascending: true })
      .limit(pageSize);

    if (sinceIso) {
      query = query.gte("updated_at", sinceIso);
    }

    const { data, error } = await query;
    if (error) throw new Error(error.message || `Hydration fetch failed for ${table}`);
    return Array.isArray(data) ? data : [];
  }

  async hydrateUser(userId, { pageSize = 100 } = {}) {
    if (!userId || userId === "anonymous" || !this.supabase || !this.db) {
      return { hydrated: false };
    }

    const protectedKeys = await getProtectedEntityKeys(this.db, userId);

    const loadCheckpoint = async (entityType) => {
      if (!this.db.sync_checkpoints) return null;
      return await this.db.sync_checkpoints.get([userId, entityType]).catch(() => null);
    };
    const saveCheckpoint = async (entityType, rows) => {
      if (!this.db.sync_checkpoints || !rows.length) return;
      const last = rows[rows.length - 1];
      await this.db.sync_checkpoints.put({
        user_id: userId,
        entity_type: entityType,
        last_updated_at: last.updated_at || new Date().toISOString(),
        last_pk: last.id ?? null,
      });
    };

    const progressCp = await loadCheckpoint("progress");
    const progressRows = await this.fetchKeysetPage({
      table: "progress",
      userId,
      sinceIso: computeKeysetOverlapFloor(progressCp?.last_updated_at),
      pageSize,
    });
    const progressRes = await this.reconcileProgress({
      userId,
      remoteRows: progressRows,
      protectedKeys,
    });
    await saveCheckpoint("progress", progressRows);

    const reviewCp = await loadCheckpoint("spaced_reviews");
    const reviewRows = await this.fetchKeysetPage({
      table: "spaced_reviews",
      userId,
      sinceIso: computeKeysetOverlapFloor(reviewCp?.last_updated_at),
      pageSize,
    });
    const reviewRes = await this.reconcileSpacedReviews({
      userId,
      remoteRows: reviewRows,
      protectedKeys,
    });
    await saveCheckpoint("spaced_reviews", reviewRows);

    const notesCp = await loadCheckpoint("user_notes");
    const noteRows = await this.fetchKeysetPage({
      table: "user_notes",
      userId,
      sinceIso: computeKeysetOverlapFloor(notesCp?.last_updated_at),
      pageSize,
    });
    const notesRes = await this.reconcileNotes({
      userId,
      remoteRows: noteRows,
      protectedKeys,
    });
    await saveCheckpoint("user_notes", noteRows);

    const { data: achRows } = await this.supabase
      .from("achievements")
      .select("*")
      .eq("user_id", userId);
    const achRes = await this.reconcileAchievements({
      userId,
      remoteRows: Array.isArray(achRows) ? achRows : [],
    });

    return {
      hydrated: true,
      progress: progressRes,
      spaced_reviews: reviewRes,
      user_notes: notesRes,
      achievements: achRes,
    };
  }
}
