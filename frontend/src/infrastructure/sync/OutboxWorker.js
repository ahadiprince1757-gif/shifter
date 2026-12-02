/**
 * User-Scoped Outbox Worker & Safe Legacy Queue Migrator (Phase 3C)
 *
 * Architectural Safeguards Enforced:
 * - Safeguard A (Delivery-Only): Strictly transports already-persisted local domain
 *   mutations to Supabase. Never determines diagnosis, repair validity, or mastery.
 * - Safeguard B (Zero Ownership Guessing): Legacy `pending_mistake_sync` and `change_log`
 *   entries lacking `user_id` are NEVER assigned to the currently logged-in user.
 *   Ownership is recovered ONLY from explicit metadata or a single unambiguous local
 *   record match; otherwise the entry is quarantined into `quarantined_sync_items`
 *   with its original payload preserved verbatim.
 * - Safeguard C (Payload Integrity): Permanent integrity conflicts (e.g.,
 *   `ATTEMPT_PAYLOAD_CONFLICT`, `MISSING_DIAGNOSED_SKILL`, `REPAIR_SKILL_MISMATCH`)
 *   are immediately quarantined to `DEAD_LETTER` + `quarantined_sync_items` instead of
 *   being silently dropped or retried forever.
 * - Zero Poison-Pill Blocking: A failing item receives exponential backoff and moves to
 *   `DEAD_LETTER` after `maxRetries`, allowing subsequent healthy items to flush cleanly.
 * - Strict User Isolation: `flushForUser(uid)` only touches items where `user_id === uid`
 *   and re-verifies active identity before every dispatch.
 */

import db from "../../db/db.js";
import { getActiveUserId } from "../../supabase.js";
import { buildTopicKey } from "../persistence/topicKey.js";
import { isValidCanonicalSkillId } from "../../domain/contracts/RepairVerificationContract.js";

export const OUTBOX_STATUS = Object.freeze({
  PENDING: "PENDING",
  IN_FLIGHT: "IN_FLIGHT",
  DEAD_LETTER: "DEAD_LETTER",
});

export const PERMANENT_ERROR_CODES = Object.freeze(
  new Set([
    "ATTEMPT_PAYLOAD_CONFLICT",
    "ATTEMPT_IMMUTABLE",
    "MISSING_DIAGNOSED_SKILL",
    "REPAIR_SKILL_MISMATCH",
    "RETEST_SKILL_MISMATCH",
    "MISSING_RETEST_SKILL",
    "INCONCLUSIVE_DIAGNOSIS_NO_REPAIR",
    "INVALID_TOPIC_KEY",
    "INVALID_SUBMISSION_ID",
    "INVALID_TRANSITION_MODE",
    "PERMANENT_CONFLICT",
    "UNSUPPORTED_OPERATION",
  ])
);

const DEFAULT_BASE_BACKOFF_MS = 2000;
const DEFAULT_MAX_BACKOFF_MS = 30 * 60 * 1000; // 30 minutes
const DEFAULT_MAX_RETRIES = 5;
const DEFAULT_LEASE_DURATION_MS = 30_000; // 30s lease for two-tab crash recovery

function generateWorkerId() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `worker_${crypto.randomUUID()}`;
  }
  return `worker_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

function getCausalPriority(item) {
  if (item?.entity_type === "attempt" && item?.operation === "CREATE") return 0;
  if (item?.entity_type === "mistake" && item?.operation === "UPSERT_DIAGNOSED") return 1;
  if (item?.entity_type === "mistake" && item?.operation === "VERIFY_REPAIR") {
    return item?.payload?.transition_mode === "confirmed" ? 3 : 2;
  }
  return 4;
}

function isValidAuthenticatedUserId(uid) {
  return Boolean(uid && typeof uid === "string" && uid.trim() !== "" && uid !== "anonymous");
}

function isAuthError(err) {
  const code = err?.code || "";
  const status = err?.status || err?.statusCode || 0;
  const msg = String(err?.message || "");
  return (
    code === "UNAUTHENTICATED" ||
    code === "42501" ||
    status === 401 ||
    status === 403 ||
    /unauthenticated|jwt|not authenticated|row-level security/i.test(msg)
  );
}

function isPermanentError(err) {
  if (err?.permanent === true) return true;
  if (err?.code && PERMANENT_ERROR_CODES.has(err.code)) return true;
  const msg = String(err?.message || "");
  for (const code of PERMANENT_ERROR_CODES) {
    if (msg.includes(code)) return true;
  }
  const status = err?.status || err?.statusCode || 0;
  return status === 400 || status === 422;
}

/**
 * Enqueues a user-scoped domain delivery operation into `sync_outbox` idempotently.
 * Refuses to enqueue unauthenticated/guest mutations (returns `{ enqueued: false }`).
 */
export async function enqueueOutboxItem(
  database,
  {
    idempotencyKey,
    userId,
    entityType,
    entityId,
    operation,
    payload,
    createdAt = null,
  }
) {
  if (!database?.sync_outbox) {
    return { enqueued: false, reason: "no_outbox_store" };
  }
  if (!isValidAuthenticatedUserId(userId)) {
    return { enqueued: false, reason: "unauthenticated" };
  }
  if (!idempotencyKey || !entityType || !operation) {
    return { enqueued: false, reason: "invalid_outbox_item" };
  }

  const existing = await database.sync_outbox
    .where("idempotency_key")
    .equals(idempotencyKey)
    .first()
    .catch(() => null);

  if (existing) {
    return { enqueued: true, deduplicated: true, id: existing.id };
  }

  const now = createdAt || new Date().toISOString();
  const record = {
    idempotency_key: String(idempotencyKey),
    user_id: String(userId),
    entity_type: String(entityType),
    entity_id: String(entityId ?? ""),
    operation: String(operation),
    payload: payload || {},
    status: OUTBOX_STATUS.PENDING,
    attempt_count: 0,
    next_attempt_at: now,
    last_error: null,
    created_at: now,
  };

  const id = await database.sync_outbox.put(record);
  return { enqueued: true, deduplicated: false, id };
}

export class OutboxWorker {
  constructor({
    database = db,
    transport = null,
    getActiveUserIdFn = getActiveUserId,
    nowFn = () => Date.now(),
    baseBackoffMs = DEFAULT_BASE_BACKOFF_MS,
    maxBackoffMs = DEFAULT_MAX_BACKOFF_MS,
    maxRetries = DEFAULT_MAX_RETRIES,
    leaseDurationMs = DEFAULT_LEASE_DURATION_MS,
    workerId = null,
    useWebLocks = true,
  } = {}) {
    this.db = database;
    this.transport = transport;
    this.getActiveUserId = getActiveUserIdFn;
    this.nowFn = nowFn;
    this.baseBackoffMs = baseBackoffMs;
    this.maxBackoffMs = maxBackoffMs;
    this.maxRetries = maxRetries;
    this.leaseDurationMs = leaseDurationMs;
    this.workerId = workerId || generateWorkerId();
    this.useWebLocks = useWebLocks;
    this._flushingUsers = new Set();
  }

  async _resolveTransport() {
    if (this.transport) return this.transport;
    const mod = await import("./SupabaseOutboxTransport.js");
    this.transport = mod.supabaseOutboxTransport;
    return this.transport;
  }

  async _quarantineItem({ sourceQueue, userId = null, reason, originalItem, errorDetail = null }) {
    if (!this.db?.quarantined_sync_items) return false;
    try {
      await this.db.quarantined_sync_items.add({
        source_queue: sourceQueue,
        user_id: isValidAuthenticatedUserId(userId) ? userId : null,
        reason: String(reason || "UNKNOWN"),
        error_detail: errorDetail ? String(errorDetail) : null,
        original_payload: originalItem,
        quarantined_at: new Date(this.nowFn()).toISOString(),
      });
      return true;
    } catch (err) {
      console.warn("[OutboxWorker] Failed to record quarantined_sync_items entry:", err);
      return false;
    }
  }

  /**
   * Computes bounded exponential backoff delay in ms.
   */
  computeBackoffMs(attemptCount) {
    const exp = Math.max(0, Number(attemptCount || 1) - 1);
    return Math.min(this.maxBackoffMs, this.baseBackoffMs * Math.pow(2, exp));
  }

  /**
   * Checks whether the given user has any pending delivery work in `sync_outbox`
   * (or legacy queues awaiting migration). Used by `syncEngine.syncAll()` so its
   * curriculum staleness guard NEVER skips pending offline writes.
   */
  async hasPendingWork(userId = null) {
    const uid = userId || (typeof this.getActiveUserId === "function" ? this.getActiveUserId() : null);

    try {
      if (this.db?.sync_outbox && isValidAuthenticatedUserId(uid)) {
        const allOutbox = await this.db.sync_outbox.toArray().catch(() => []);
        const hasPendingOutbox = allOutbox.some(
          (item) => item.user_id === uid && item.status === OUTBOX_STATUS.PENDING
        );
        if (hasPendingOutbox) return true;
      }

      if (this.db?.pending_mistake_sync) {
        const legacyMistakeCount = await this.db.pending_mistake_sync.count().catch(() => 0);
        if (legacyMistakeCount > 0) return true;
      }

      if (this.db?.change_log) {
        const changes = await this.db.change_log.toArray().catch(() => []);
        if (changes.some((c) => !c.synced)) return true;
      }
    } catch {
      return false;
    }

    return false;
  }

  /**
   * Safeguard B — Safe Migration of Legacy Queues (`pending_mistake_sync`, `change_log`).
   *
   * Rules:
   * - NEVER assigns an unowned item to the currently logged-in user just because they are logged in.
   * - Recovers ownership ONLY from explicit user metadata OR a single unambiguous match
   *   in local `user_mistakes` / `user_progress`.
   * - Quarantines any item whose owner is missing/ambiguous or whose mistake provenance
   *   lacks canonical `skill_id`, preserving original payload verbatim for recovery.
   */
  async migrateLegacyQueues() {
    const summary = {
      migratedMistakes: 0,
      migratedProgress: 0,
      quarantined: 0,
    };

    // 1. Migrate legacy `pending_mistake_sync`
    if (this.db?.pending_mistake_sync) {
      const legacyItems = await this.db.pending_mistake_sync.toArray().catch(() => []);
      const localMistakes = this.db?.user_mistakes
        ? await this.db.user_mistakes.toArray().catch(() => [])
        : [];

      for (const item of legacyItems) {
        const payload = item?.payload || {};
        const explicitOwner = item.user_id || payload.userId || payload.user_id || null;

        // Attempt deterministic local lookup in user_mistakes
        const matchingRows = localMistakes.filter((m) => {
          if (!isValidAuthenticatedUserId(m.user_id)) return false;
          if (explicitOwner && m.user_id !== explicitOwner) return false;
          const topicMatches =
            String(m.topic_id || "") === String(payload.topicTitle || payload.topicId || "");
          const qIdxMatches =
            Number(m.question_index ?? -1) === Number(payload.questionIndex ?? -2);
          if (!topicMatches || !qIdxMatches) return false;
          if (payload.questionText && m.question_text && m.question_text !== payload.questionText) {
            return false;
          }
          return true;
        });

        const distinctOwners = [...new Set(matchingRows.map((m) => m.user_id))];
        let verifiedOwner = null;
        let matchedRow = null;

        if (isValidAuthenticatedUserId(explicitOwner)) {
          verifiedOwner = explicitOwner;
          matchedRow = matchingRows.find((m) => m.user_id === explicitOwner) || null;
        } else if (distinctOwners.length === 1) {
          verifiedOwner = distinctOwners[0];
          matchedRow = matchingRows[0];
        }

        if (!verifiedOwner) {
          await this._quarantineItem({
            sourceQueue: "pending_mistake_sync",
            userId: null,
            reason: distinctOwners.length > 1 ? "AMBIGUOUS_OWNER" : "UNVERIFIED_OWNER",
            originalItem: item,
          });
          await this.db.pending_mistake_sync.delete(item.id).catch(() => {});
          summary.quarantined++;
          continue;
        }

        // Verify canonical provenance before promoting into Phase 3B canonical RPCs
        const canonicalSkill =
          matchedRow?.skill_id ||
          matchedRow?.diagnosis?.skill?.id ||
          payload.skillId ||
          payload.skill_id ||
          "";

        if (!isValidCanonicalSkillId(canonicalSkill)) {
          await this._quarantineItem({
            sourceQueue: "pending_mistake_sync",
            userId: verifiedOwner,
            reason: "LEGACY_MISSING_PROVENANCE",
            originalItem: item,
          });
          await this.db.pending_mistake_sync.delete(item.id).catch(() => {});
          summary.quarantined++;
          continue;
        }

        const subjectId = payload.sid || matchedRow?.subject_id || "general";
        const chapterKey = payload.cid || matchedRow?.chapter_id || "general";
        const topicTitle = payload.topicTitle || matchedRow?.topic_id || "";
        const topicKey = buildTopicKey(subjectId, chapterKey, topicTitle);
        const questionIndex = Number(payload.questionIndex ?? matchedRow?.question_index ?? 0);

        if (item.op === "save") {
          const submissionId =
            payload.submissionId ||
            matchedRow?.last_submission_id ||
            matchedRow?.submission_id ||
            `legacy_migrated_${item.id}`;

          await enqueueOutboxItem(this.db, {
            idempotencyKey: `mistake_save_${verifiedOwner}_${submissionId}`,
            userId: verifiedOwner,
            entityType: "mistake",
            entityId: `${topicKey}#${questionIndex}`,
            operation: "UPSERT_DIAGNOSED",
            createdAt: item.created_at,
            payload: {
              topic_key: topicKey,
              question_index: questionIndex,
              subject_id: subjectId,
              chapter_key: chapterKey,
              topic_title: topicTitle,
              question_text: payload.questionText || matchedRow?.question_text || "",
              correct_answer: payload.correctAnswer || matchedRow?.correct_answer || "",
              solution: payload.solution || matchedRow?.solution || "",
              submission_id: submissionId,
              skill_id: canonicalSkill,
              evidence_ids: matchedRow?.evidence_ids || [],
              diagnosis_category: matchedRow?.diagnosis_category || null,
              diagnosis: matchedRow?.diagnosis || null,
              event_at: matchedRow?.last_diagnosed_at || matchedRow?.updated_at || item.created_at,
            },
          });
          await this.db.pending_mistake_sync.delete(item.id).catch(() => {});
          summary.migratedMistakes++;
        } else if (item.op === "resolve") {
          if (!matchedRow?.verification_result?.isPassed) {
            await this._quarantineItem({
              sourceQueue: "pending_mistake_sync",
              userId: verifiedOwner,
              reason: "LEGACY_UNVERIFIED_RESOLVE",
              originalItem: item,
            });
            await this.db.pending_mistake_sync.delete(item.id).catch(() => {});
            summary.quarantined++;
            continue;
          }

          const retestSubId =
            matchedRow.last_verification_submission_id ||
            matchedRow.verification_result.retestSubmissionId ||
            `legacy_verify_${item.id}`;

          await enqueueOutboxItem(this.db, {
            idempotencyKey: `mistake_verify_${verifiedOwner}_${retestSubId}_confirmed`,
            userId: verifiedOwner,
            entityType: "mistake",
            entityId: `${topicKey}#${questionIndex}`,
            operation: "VERIFY_REPAIR",
            createdAt: item.created_at,
            payload: {
              topic_key: topicKey,
              question_index: questionIndex,
              transition_mode: "confirmed",
              retest_submission_id: retestSubId,
              verified_skill_id: canonicalSkill,
              repair_question_id: matchedRow.repair_question_id || null,
              retest_question_id: matchedRow.retest_question_id || null,
              verification_result: matchedRow.verification_result,
              original_submission_id: matchedRow.last_submission_id || matchedRow.submission_id || null,
              verified_at: matchedRow.verified_at || item.created_at,
            },
          });
          await this.db.pending_mistake_sync.delete(item.id).catch(() => {});
          summary.migratedMistakes++;
        } else {
          await this._quarantineItem({
            sourceQueue: "pending_mistake_sync",
            userId: verifiedOwner,
            reason: "UNKNOWN_LEGACY_OP",
            originalItem: item,
          });
          await this.db.pending_mistake_sync.delete(item.id).catch(() => {});
          summary.quarantined++;
        }
      }
    }

    // 2. Migrate unsynced legacy `change_log` entries
    if (this.db?.change_log) {
      const allChanges = await this.db.change_log.toArray().catch(() => []);
      const pendingChanges = allChanges.filter((c) => !c.synced);

      for (const change of pendingChanges) {
        const payload = change?.payload || {};
        let verifiedOwner = isValidAuthenticatedUserId(payload.userId) ? payload.userId : null;

        if (!verifiedOwner && change.entity_id && this.db?.user_progress) {
          const progRow = await this.db.user_progress.get(change.entity_id).catch(() => null);
          if (isValidAuthenticatedUserId(progRow?.user_id)) {
            verifiedOwner = progRow.user_id;
          }
        }

        if (!verifiedOwner || !payload.sid || !payload.cid || !payload.topicId) {
          await this._quarantineItem({
            sourceQueue: "change_log",
            userId: verifiedOwner,
            reason: verifiedOwner ? "INCOMPLETE_PROGRESS_PAYLOAD" : "UNVERIFIED_OWNER",
            originalItem: change,
          });
          await this.db.change_log.update(change.id, { synced: true }).catch(() => {});
          summary.quarantined++;
          continue;
        }

        const topicKey = buildTopicKey(payload.sid, payload.cid, payload.topicId);
        const eventIso = change.timestamp
          ? new Date(change.timestamp).toISOString()
          : new Date(this.nowFn()).toISOString();

        await enqueueOutboxItem(this.db, {
          idempotencyKey: `progress_${verifiedOwner}_${topicKey}_${change.timestamp || change.id}`,
          userId: verifiedOwner,
          entityType: "progress",
          entityId: topicKey,
          operation: "UPSERT",
          createdAt: eventIso,
          payload: {
            user_id: verifiedOwner,
            topic_key: topicKey,
            topic_title: payload.topicId,
            subject_id: payload.sid,
            chapter_key: payload.cid,
            completed: Boolean(payload.completed),
            score: payload.score ?? null,
            mastery_score: payload.score ?? 0,
            mastered: Boolean(payload.mastered),
            mastered_at: payload.mastered ? eventIso : null,
            confidence_level: payload.confidenceLevel || "medium",
            last_studied_at: eventIso,
            client_updated_at: eventIso,
          },
        });
        await this.db.change_log.update(change.id, { synced: true }).catch(() => {});
        summary.migratedProgress++;
      }
    }

    return summary;
  }

  /**
   * Atomically claims the next eligible outbox item for `activeUserId` inside a
   * readwrite IndexedDB transaction, preventing two browser tabs from delivering
   * the same record concurrently and automatically reclaiming expired leases
   * if another tab crashed mid-flight (Condition C).
   */
  async _claimNextEligibleItem(activeUserId, skippedIds) {
    const claimTx = async () => {
      const allItems = await this.db.sync_outbox.toArray().catch(() => []);
      const nowMs = this.nowFn();
      let newlyDeadLettered = 0;

      // Repair/quarantine malformed unowned outbox items
      for (const item of allItems) {
        if (!isValidAuthenticatedUserId(item.user_id)) {
          const payloadUid = item?.payload?.user_id;
          if (isValidAuthenticatedUserId(payloadUid)) {
            await this.db.sync_outbox.update(item.id, { user_id: payloadUid }).catch(() => {});
            item.user_id = payloadUid;
          } else if (item.status === OUTBOX_STATUS.PENDING) {
            await this._quarantineItem({
              sourceQueue: "sync_outbox",
              userId: null,
              reason: "UNOWNED_OUTBOX_ITEM",
              originalItem: item,
            });
            await this.db.sync_outbox.update(item.id, {
              status: OUTBOX_STATUS.DEAD_LETTER,
              last_error: "UNOWNED_OUTBOX_ITEM",
            }).catch(() => {});
            item.status = OUTBOX_STATUS.DEAD_LETTER;
            newlyDeadLettered++;
          }
        }
      }

      const eligible = allItems
        .filter((item) => {
          if (item.user_id !== activeUserId) return false;
          if (skippedIds.has(item.id)) return false;

          if (item.status === OUTBOX_STATUS.PENDING) {
            const nextMs = item.next_attempt_at ? Date.parse(item.next_attempt_at) : 0;
            return !Number.isFinite(nextMs) || nextMs <= nowMs;
          }

          // Reclaim stale IN_FLIGHT lease if a previous tab crashed mid-delivery
          if (item.status === OUTBOX_STATUS.IN_FLIGHT) {
            const leaseMs = item.lease_expires_at ? Date.parse(item.lease_expires_at) : 0;
            return !Number.isFinite(leaseMs) || leaseMs <= nowMs;
          }

          return false;
        })
        .sort((a, b) => {
          const ta = Date.parse(a.created_at || "") || 0;
          const tb = Date.parse(b.created_at || "") || 0;
          if (ta !== tb) return ta - tb;
          const pa = getCausalPriority(a);
          const pb = getCausalPriority(b);
          if (pa !== pb) return pa - pb;
          return (a.id || 0) - (b.id || 0);
        });

      const target = eligible[0] || null;
      if (!target) {
        return { claimed: null, newlyDeadLettered };
      }

      const leaseExpiresIso = new Date(nowMs + this.leaseDurationMs).toISOString();
      await this.db.sync_outbox.update(target.id, {
        status: OUTBOX_STATUS.IN_FLIGHT,
        claimed_by: this.workerId,
        lease_expires_at: leaseExpiresIso,
      });

      return {
        claimed: {
          ...target,
          status: OUTBOX_STATUS.IN_FLIGHT,
          claimed_by: this.workerId,
          lease_expires_at: leaseExpiresIso,
        },
        newlyDeadLettered,
      };
    };

    if (typeof this.db.transaction === "function") {
      const stores = this.db.quarantined_sync_items
        ? [this.db.sync_outbox, this.db.quarantined_sync_items]
        : [this.db.sync_outbox];
      return await this.db.transaction("rw", stores, claimTx);
    }
    return await claimTx();
  }

  /**
   * Completes or updates a claimed outbox item ONLY if this worker still holds the lease.
   */
  async _finalizeClaimedItem(itemId, actionFn) {
    const finalizeTx = async () => {
      const current = await this.db.sync_outbox.get(itemId).catch(() => null);
      if (!current || current.claimed_by !== this.workerId) {
        return false; // Lease lost/superseded — do not clobber newer owner
      }
      await actionFn(current);
      return true;
    };

    if (typeof this.db.transaction === "function") {
      return await this.db.transaction("rw", [this.db.sync_outbox], finalizeTx);
    }
    return await finalizeTx();
  }

  /**
   * Flushes all eligible `PENDING` (or stale-lease `IN_FLIGHT`) outbox items strictly for `activeUserId`.
   * Uses atomic IndexedDB lease claiming (+ optional Web Locks in browser) so two tabs cannot
   * deliver the same item concurrently, and re-verifies active user identity before every dispatch.
   */
  async flushForUser(targetUserId = null) {
    const activeUserId =
      targetUserId || (typeof this.getActiveUserId === "function" ? this.getActiveUserId() : null);

    if (!isValidAuthenticatedUserId(activeUserId) || !this.db?.sync_outbox) {
      return { delivered: 0, retried: 0, deadLettered: 0, skipped: 0, pausedForAuth: false };
    }

    if (this._flushingUsers.has(activeUserId)) {
      return { delivered: 0, retried: 0, deadLettered: 0, skipped: 0, alreadyRunning: true };
    }

    const runFlush = async () => {
      this._flushingUsers.add(activeUserId);

      const result = {
        delivered: 0,
        retried: 0,
        deadLettered: 0,
        skipped: 0,
        pausedForAuth: false,
      };

      const skippedIds = new Set();

      try {
        const transport = await this._resolveTransport();

        while (true) {
          // Re-verify session identity before EVERY atomic claim
          const currentUid =
            typeof this.getActiveUserId === "function" ? this.getActiveUserId() : activeUserId;
          if (currentUid !== activeUserId) {
            result.pausedForAuth = true;
            break;
          }

          const { claimed: item, newlyDeadLettered } = await this._claimNextEligibleItem(
            activeUserId,
            skippedIds
          );
          result.deadLettered += newlyDeadLettered;

          if (!item) break;
          skippedIds.add(item.id);

          try {
            const deliveryResult = await transport.deliver(item);

            if (
              item.entity_type === "attempt" &&
              deliveryResult?.authority_status &&
              this.db?.local_attempts
            ) {
              const subId = deliveryResult.submission_id || item.entity_id;
              await this.db.local_attempts
                .where("submission_id")
                .equals(subId)
                .modify({
                  authority_status: deliveryResult.authority_status,
                  server_is_correct: deliveryResult.server_is_correct,
                  server_score: deliveryResult.server_score,
                  is_correct:
                    typeof deliveryResult.server_is_correct === "boolean"
                      ? deliveryResult.server_is_correct
                      : undefined,
                  score:
                    typeof deliveryResult.server_score === "number"
                      ? deliveryResult.server_score
                      : undefined,
                  updated_at: new Date().toISOString(),
                })
                .catch(() => {});
            }

            const deleted = await this._finalizeClaimedItem(item.id, async () => {
              await this.db.sync_outbox.delete(item.id);
            });
            if (deleted) result.delivered++;
          } catch (err) {
            // 1. Auth loss -> release claim back to PENDING without burning retries
            if (isAuthError(err)) {
              await this._finalizeClaimedItem(item.id, async () => {
                await this.db.sync_outbox.update(item.id, {
                  status: OUTBOX_STATUS.PENDING,
                  claimed_by: null,
                  lease_expires_at: null,
                  last_error: err?.message || "UNAUTHENTICATED",
                });
              });
              result.pausedForAuth = true;
              break;
            }

            // 2. Permanent integrity / contract conflict -> immediate DEAD_LETTER + quarantine
            if (isPermanentError(err)) {
              const code = err?.code || "PERMANENT_CONFLICT";
              await this._quarantineItem({
                sourceQueue: "sync_outbox",
                userId: activeUserId,
                reason: code,
                errorDetail: err?.message || String(err),
                originalItem: item,
              });
              await this._finalizeClaimedItem(item.id, async () => {
                await this.db.sync_outbox.update(item.id, {
                  status: OUTBOX_STATUS.DEAD_LETTER,
                  claimed_by: null,
                  lease_expires_at: null,
                  attempt_count: (item.attempt_count || 0) + 1,
                  last_error: err?.message || code,
                });
              });
              result.deadLettered++;
              continue;
            }

            // 3. Transient error -> bounded exponential backoff; DEAD_LETTER after maxRetries
            const nextAttemptCount = (item.attempt_count || 0) + 1;
            if (nextAttemptCount >= this.maxRetries) {
              await this._quarantineItem({
                sourceQueue: "sync_outbox",
                userId: activeUserId,
                reason: "MAX_RETRIES_EXCEEDED",
                errorDetail: err?.message || String(err),
                originalItem: item,
              });
              await this._finalizeClaimedItem(item.id, async () => {
                await this.db.sync_outbox.update(item.id, {
                  status: OUTBOX_STATUS.DEAD_LETTER,
                  claimed_by: null,
                  lease_expires_at: null,
                  attempt_count: nextAttemptCount,
                  last_error: err?.message || "MAX_RETRIES_EXCEEDED",
                });
              });
              result.deadLettered++;
              continue;
            }

            const delayMs = this.computeBackoffMs(nextAttemptCount);
            const nextAttemptIso = new Date(this.nowFn() + delayMs).toISOString();

            await this._finalizeClaimedItem(item.id, async () => {
              await this.db.sync_outbox.update(item.id, {
                status: OUTBOX_STATUS.PENDING,
                claimed_by: null,
                lease_expires_at: null,
                attempt_count: nextAttemptCount,
                next_attempt_at: nextAttemptIso,
                last_error: err?.message || String(err),
              });
            });
            result.retried++;
          }
        }
      } finally {
        this._flushingUsers.delete(activeUserId);
      }

      return result;
    };

    if (
      this.useWebLocks &&
      typeof navigator !== "undefined" &&
      typeof navigator.locks?.request === "function"
    ) {
      return await navigator.locks.request(
        `tixar_outbox_${activeUserId}`,
        { ifAvailable: true },
        async (lock) => {
          if (!lock) {
            return { delivered: 0, retried: 0, deadLettered: 0, skipped: 0, lockedByOtherTab: true };
          }
          return await runFlush();
        }
      );
    }

    return await runFlush();
  }
}

export const outboxWorker = new OutboxWorker();
