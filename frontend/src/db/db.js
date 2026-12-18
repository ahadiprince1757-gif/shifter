import Dexie from "dexie";
import { attemptNonDestructiveRecovery, dbRecoveryState } from "./dbRecovery.js";

export const db = new Dexie("ShifterLocalDB_v2");
export { dbRecoveryState };

db.version(10).stores({
  curriculum: "id, is_deleted",
  topics: "id, curriculum_id, chapter_id, is_deleted",
  user_progress: "id, topic_id, sync_status, updated_at",
  change_log: "++id, type, entity_id, synced, timestamp",
  sync_metadata: "table_name, last_synced_at",

  // New learning stores
  user_mistakes: "++id, topic_id, subject_id, chapter_id, question_index, resolved, updated_at",
  spaced_reviews: "topic_id, next_review_at, interval_days, ease_factor, repetitions, updated_at",
  user_notes: "topic_id, updated_at",
}).upgrade(async (tx) => {
  await tx.table("topics").clear();
});

// Version 11: Drop stores with old primary keys to prevent Dexie UpgradeError
db.version(11).stores({
  spaced_reviews: null,
  user_notes: null,
});

// Version 12: Re-create user-scoped stores with compound primary keys
db.version(12).stores({
  curriculum: "id, is_deleted",
  topics: "id, curriculum_id, chapter_id, is_deleted",
  user_progress: "id, user_id, topic_id, sync_status, updated_at",
  change_log: "++id, type, entity_id, synced, timestamp",
  sync_metadata: "table_name, last_synced_at",

  // User-scoped learning stores
  user_mistakes: "++id, user_id, topic_id, subject_id, chapter_id, question_index, resolved, updated_at",
  spaced_reviews: "[user_id+topic_id], user_id, topic_id, next_review_at, interval_days, ease_factor, repetitions, updated_at",
  user_notes: "[user_id+topic_id], user_id, topic_id, updated_at",
});

// Version 15: Compound indexes for strict identity isolation across user mistakes and spaced reviews
db.version(15).stores({
  curriculum: "id, is_deleted",
  topics: "id, curriculum_id, chapter_id, is_deleted",
  user_progress: "id, user_id, topic_id, sync_status, updated_at",
  change_log: "++id, type, entity_id, synced, timestamp",
  sync_metadata: "table_name, last_synced_at",
  user_mistakes: "++id, [user_id+topic_id+question_index], [user_id+topic_id], user_id, topic_id, subject_id, chapter_id, question_index, resolved, updated_at",
  spaced_reviews: "[user_id+topic_id], user_id, topic_id, next_review_at, interval_days, ease_factor, repetitions, updated_at",
  user_notes: "[user_id+topic_id], user_id, topic_id, updated_at",
});

// Version 16: Non-destructive upgrade — topics table is managed via content-versioning
db.version(16).upgrade(async () => {
  // Idempotent content versioning manages updates; never clear offline library
});

// Version 17: Add pending sync queue for offline mistake mutations
db.version(17).stores({
  // Outbox: queued operations that couldn't be pushed to Supabase while offline.
  // op: 'save' | 'resolve'
  // payload: serialised args for the API call
  // created_at: ISO string so the queue can be drained in insertion order
  pending_mistake_sync: "++id, op, created_at",
});

// Version 18: Drop all stores that may have an incompatible primary key on older clients.
// Dexie does not allow changing a primary key in-place — stores must be dropped first.
// This resolves: UpgradeError: Not yet support for changing primary key
db.version(18).stores({
  spaced_reviews: null,
  user_notes: null,
  user_mistakes: null,
});

// Version 19: Re-create learning stores with correct compound primary keys
db.version(19).stores({
  user_mistakes: "++id, [user_id+topic_id+question_index], [user_id+topic_id], user_id, topic_id, subject_id, chapter_id, question_index, resolved, updated_at",
  spaced_reviews: "[user_id+topic_id], user_id, topic_id, next_review_at, interval_days, ease_factor, repetitions, updated_at",
  user_notes: "[user_id+topic_id], user_id, topic_id, updated_at",
});

// Version 20: Cross-subject offline attempt queue, diagnostic evidence ledger, and derived skill state
db.version(20).stores({
  pending_attempts_sync: "++id, idempotency_key, user_id, question_id, client_timestamp, synced",
  local_attempt_evidence: "++id, attempt_id, skill_id, diagnostic_status",
  local_repair_events: "++id, idempotency_key, user_id, question_id, completion_status, synced",
  local_learner_skill_state: "[user_id+skill_id], user_id, skill_id, acquisition_status, transfer_status, updated_at",
});

// Version 21: Architecture v2.1 Local Attempts & Synchronized Outbox (Idempotent unique indexes)
db.version(21).stores({
  local_attempts: "++id, &submission_id, user_id, question_id, topic_id, processing_status, evaluation_status, diagnosis_status, created_at",
  sync_outbox: "++id, &idempotency_key, entity_type, entity_id, operation, status, attempt_count, next_attempt_at, created_at",
});

// Version 22 (Phase 3C): Additive user-scoped sync_outbox indexes, quarantine store,
// and local authoritative user_achievements store (non-destructive in-place upgrade)
db.version(22).stores({
  sync_outbox: "++id, &idempotency_key, user_id, [user_id+status], entity_type, entity_id, operation, status, attempt_count, next_attempt_at, created_at",
  quarantined_sync_items: "++id, source_queue, user_id, reason, quarantined_at",
  user_achievements: "[user_id+achievement_name], user_id, achievement_name, unlocked_at",
});

// Version 23 (Phase 5 / 3D v4.1): Additive hydration checkpoints & note revision DAG
db.version(23).stores({
  sync_checkpoints: "[user_id+entity_type], user_id, entity_type, last_updated_at, last_pk",
  user_note_revisions: "++id, [user_id+topic_key+revision_hash], user_id, topic_key, created_at",
});

// Version 24 (Universal Evidence Model Phase 1): Additive query indexes on local_attempt_evidence
// Preserves all v23 records and indexes; sequence uniqueness is enforced at repository transaction level.
db.version(24).stores({
  local_attempt_evidence:
    "++id, attempt_id, submission_id, [submission_id+sequence_no], user_id, skill_id, diagnostic_status, record_kind, action_id, parent_action_id",
});

db.on("populate", () => {
  console.log("Database initialized for the first time.");
});

// Non-destructive staged recovery:
// Never silently delete ShifterLocalDB_v2 without first snapshotting recoverable
// user/unsynced records and verifying restoration after reopen.
db.open().catch(async (err) => {
  console.error("[Tixar DB] Failed to open local database:", err);

  const outcome = await attemptNonDestructiveRecovery({
    err,
    db,
    dbName: "ShifterLocalDB_v2",
    deleteDatabase: (name) => Dexie.delete(name),
    onRecovered: ({ preservedCount, restoredCount }) => {
      console.log(
        `[Tixar DB] Non-destructive recovery complete: restored ${restoredCount}/${preservedCount} records.`
      );
      if (typeof window !== "undefined") {
        window.dispatchEvent(
          new CustomEvent("tixar:db-recovered", {
            detail: { preservedCount, restoredCount },
          })
        );
      }
    },
  });

  if (!outcome.recovered && typeof window !== "undefined") {
    window.dispatchEvent(
      new CustomEvent("tixar:db-error", {
        detail: {
          name: err?.name,
          message: dbRecoveryState.lastError || err?.message,
          classification: outcome.classification,
          hasBackup: Boolean(outcome.hasBackup),
          preservedCount: outcome.preservedCount,
        },
      })
    );
  }
});


export default db;
