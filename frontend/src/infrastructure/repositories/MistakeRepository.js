/**
 * Mistake Repository (Phase 2B.3 — Single Mistake Creation Authority)
 *
 * Authoritative owner for creating/updating diagnosed mistakes in `db.user_mistakes`
 * and delivering them via the active remote delivery path (`api.saveMistake` with
 * offline fallback to `db.pending_mistake_sync`, drained by `syncEngine.pushUpSync`).
 *
 * Guarantees:
 * - Writes to IndexedDB first (offline-safe; remote failures never erase local records).
 * - Submission-level idempotency via `last_submission_id` (reprocessing the same submissionId
 *   never creates duplicate rows, never double-increments attempt_count, never double-syncs).
 * - Preserves canonical diagnosis, `skill_id`, and `evidence_ids`.
 * - Compatible with `repository/mistakeRepo.js` lifecycle readers (`Gaps.jsx`, `nextActionEngine.js`).
 */

import db from "../../db/db.js";
import { getActiveUserId } from "../../supabase.js";
import {
  canonicalSkillId,
  isValidCanonicalSkillId,
  MISSING_DIAGNOSED_SKILL,
  REPAIR_SKILL_MISMATCH,
} from "../../domain/contracts/RepairVerificationContract.js";
import { buildTopicKey } from "../persistence/topicKey.js";
import { enqueueOutboxItem } from "../sync/OutboxWorker.js";

export class MistakeRepository {
  constructor(
    database = db,
    {
      apiSaveMistake = null,
      apiResolveMistake = null,
      networkService = null,
    } = {}
  ) {
    this.db = database;
    this.apiSaveMistake = apiSaveMistake;
    this.apiResolveMistake = apiResolveMistake;
    this.networkService = networkService;
  }

  async _resolveDeliveryDeps() {
    let apiFn = this.apiSaveMistake;
    let apiResolveFn = this.apiResolveMistake;
    let netSvc = this.networkService;

    if ((!apiFn || !apiResolveFn || !netSvc) && typeof window !== "undefined") {
      try {
        if (!apiFn || !apiResolveFn) {
          const apiMod = await import("../../api.js");
          if (!apiFn) apiFn = apiMod.saveMistake;
          if (!apiResolveFn) apiResolveFn = apiMod.resolveMistake;
        }
        if (!netSvc) {
          const netMod = await import("../../services/networkService.js");
          netSvc = netMod.networkService;
        }
      } catch {
        // Offline / non-browser environment: local save + pending queue handles it
      }
    }

    return { apiFn, apiResolveFn, netSvc };
  }

  async _enqueuePendingSync(op, payload) {
    if (!this.db?.pending_mistake_sync) return false;
    try {
      await this.db.pending_mistake_sync.add({
        op,
        payload,
        created_at: new Date().toISOString(),
      });
      return true;
    } catch (err) {
      console.warn("[MistakeRepository] Failed to enqueue pending_mistake_sync:", err);
      return false;
    }
  }

  /**
   * Authoritative save/update for a diagnosed missed question.
   * Writes locally to `db.user_mistakes` first, then delivers remotely (or queues offline).
   */
  async saveMistake({
    submissionId = null,
    userId,
    topicId,
    subjectId,
    chapterId,
    questionIndex,
    questionText,
    correctAnswer,
    solution,
    diagnosis = null,
  }) {
    try {
      const uid =
        userId ||
        (typeof getActiveUserId === "function" ? getActiveUserId() : null) ||
        "anonymous";

      if (!this.db?.user_mistakes) return { saved: false, reason: "no_db_store" };

      const normalizedTopic = String(topicId || "");
      const normalizedSubject = String(subjectId || "general");
      const normalizedChapter = String(chapterId || "general");
      const normalizedIndex = Number(questionIndex || 0);
      const topicKey = buildTopicKey(normalizedSubject, normalizedChapter, normalizedTopic);

      const existing = await this.db.user_mistakes
        .where("[user_id+topic_id+question_index]")
        .equals([uid, normalizedTopic, normalizedIndex])
        .first()
        .catch(() => null);

      // Idempotency guard: reprocessing the same submissionId is a strict no-op
      if (existing && submissionId && existing.last_submission_id === submissionId) {
        return { saved: true, deduplicated: true, id: existing.id };
      }

      const now = new Date().toISOString();
      const skillId = diagnosis?.skill?.id || diagnosis?.diagnosis?.smallestSkill || null;
      const evidenceIds = Array.isArray(diagnosis?.diagnosis?.evidenceIds)
        ? [...diagnosis.diagnosis.evidenceIds]
        : [];
      const diagnosisCategory = diagnosis?.diagnosis?.category || diagnosis?.errorType || null;

      let recordId = null;
      const isAuthenticated = Boolean(uid && uid !== "anonymous");
      const useCanonicalOutbox = Boolean(
        this.db?.sync_outbox && !this.apiSaveMistake
      );

      // Phase 3C Condition A: Commit domain write (user_mistakes) AND delivery record (sync_outbox)
      // in a SINGLE atomic IndexedDB transaction so a crash cannot leave an unsyncable local mistake.
      if (useCanonicalOutbox) {
        let queuedOffline = false;
        const persistAtomically = async () => {
          if (existing) {
            recordId = existing.id;
            await this.db.user_mistakes.update(existing.id, {
              topic_key: topicKey || existing.topic_key || null,
              subject_id: normalizedSubject || existing.subject_id,
              chapter_id: normalizedChapter || existing.chapter_id,
              question_text: questionText || existing.question_text,
              correct_answer: correctAnswer || existing.correct_answer,
              solution: solution || existing.solution,
              diagnosis: diagnosis || existing.diagnosis,
              skill_id: skillId || existing.skill_id || null,
              evidence_ids: evidenceIds.length > 0 ? evidenceIds : existing.evidence_ids || [],
              diagnosis_category: diagnosisCategory || existing.diagnosis_category || null,
              submission_id: existing.submission_id || submissionId || null,
              last_submission_id: submissionId || existing.last_submission_id || null,
              attempt_count: (existing.attempt_count || 1) + 1,
              status: "NEEDS_ATTENTION",
              resolved: false,
              last_diagnosed_at: now,
              updated_at: now,
            });
          } else {
            recordId = await this.db.user_mistakes.add({
              user_id: uid,
              topic_id: normalizedTopic,
              topic_key: topicKey || null,
              subject_id: normalizedSubject,
              chapter_id: normalizedChapter,
              question_index: normalizedIndex,
              question_text: String(questionText || ""),
              correct_answer: String(correctAnswer || ""),
              solution: String(solution || ""),
              diagnosis: diagnosis || null,
              skill_id: skillId,
              evidence_ids: evidenceIds,
              diagnosis_category: diagnosisCategory,
              submission_id: submissionId || null,
              last_submission_id: submissionId || null,
              attempt_count: 1,
              status: "NEEDS_ATTENTION",
              resolved: false,
              last_diagnosed_at: now,
              created_at: now,
              updated_at: now,
            });
          }

          if (isAuthenticated && topicKey && isValidCanonicalSkillId(skillId)) {
            const effectiveSubId = submissionId || `mistake_${recordId}_${Date.now()}`;
            const enq = await enqueueOutboxItem(this.db, {
              idempotencyKey: `mistake_save_${uid}_${effectiveSubId}`,
              userId: uid,
              entityType: "mistake",
              entityId: `${topicKey}#${normalizedIndex}`,
              operation: "UPSERT_DIAGNOSED",
              createdAt: now,
              payload: {
                topic_key: topicKey,
                question_index: normalizedIndex,
                subject_id: normalizedSubject,
                chapter_key: normalizedChapter,
                topic_title: normalizedTopic,
                question_text: String(questionText || ""),
                correct_answer: String(correctAnswer || ""),
                solution: String(solution || ""),
                submission_id: effectiveSubId,
                skill_id: canonicalSkillId(skillId),
                evidence_ids: evidenceIds,
                diagnosis_category: diagnosisCategory,
                diagnosis: diagnosis || null,
                event_at: now,
              },
            });
            queuedOffline = Boolean(enq?.enqueued);
          }
        };

        if (typeof this.db.transaction === "function") {
          await this.db.transaction(
            "rw",
            [this.db.user_mistakes, this.db.sync_outbox],
            persistAtomically
          );
        } else {
          await persistAtomically();
        }

        if (queuedOffline && typeof window !== "undefined" && navigator?.onLine) {
          import("../sync/OutboxWorker.js")
            .then(({ outboxWorker }) => outboxWorker.flushForUser(uid))
            .catch(() => {});
        }

        return {
          saved: true,
          deduplicated: false,
          id: recordId,
          remoteDelivered: false,
          queuedOffline,
        };
      }

      if (existing) {
        recordId = existing.id;
        await this.db.user_mistakes.update(existing.id, {
          topic_key: topicKey || existing.topic_key || null,
          subject_id: normalizedSubject || existing.subject_id,
          chapter_id: normalizedChapter || existing.chapter_id,
          question_text: questionText || existing.question_text,
          correct_answer: correctAnswer || existing.correct_answer,
          solution: solution || existing.solution,
          diagnosis: diagnosis || existing.diagnosis,
          skill_id: skillId || existing.skill_id || null,
          evidence_ids: evidenceIds.length > 0 ? evidenceIds : existing.evidence_ids || [],
          diagnosis_category: diagnosisCategory || existing.diagnosis_category || null,
          submission_id: existing.submission_id || submissionId || null,
          last_submission_id: submissionId || existing.last_submission_id || null,
          attempt_count: (existing.attempt_count || 1) + 1,
          status: "NEEDS_ATTENTION",
          resolved: false,
          last_diagnosed_at: now,
          updated_at: now,
        });
      } else {
        recordId = await this.db.user_mistakes.add({
          user_id: uid,
          topic_id: normalizedTopic,
          topic_key: topicKey || null,
          subject_id: normalizedSubject,
          chapter_id: normalizedChapter,
          question_index: normalizedIndex,
          question_text: String(questionText || ""),
          correct_answer: String(correctAnswer || ""),
          solution: String(solution || ""),
          diagnosis: diagnosis || null,
          skill_id: skillId,
          evidence_ids: evidenceIds,
          diagnosis_category: diagnosisCategory,
          submission_id: submissionId || null,
          last_submission_id: submissionId || null,
          attempt_count: 1,
          status: "NEEDS_ATTENTION",
          resolved: false,
          last_diagnosed_at: now,
          created_at: now,
          updated_at: now,
        });
      }

      // Legacy injectable delivery fallback (preserved for Phase 2B.3/2C unit tests without sync_outbox)
      const apiPayload = {
        sid: normalizedSubject,
        cid: normalizedChapter,
        topicTitle: normalizedTopic,
        questionIndex: normalizedIndex,
        questionText: String(questionText || ""),
        correctAnswer: String(correctAnswer || ""),
        solution: String(solution || ""),
        submissionId: submissionId || null,
      };

      let remoteDelivered = false;
      let queuedOffline = false;
      const { apiFn, netSvc } = await this._resolveDeliveryDeps();
      const isOnline = Boolean(netSvc?.isOnline);

      if (isAuthenticated && isOnline && typeof apiFn === "function") {
        try {
          const ok = await apiFn(apiPayload);
          if (ok) {
            remoteDelivered = true;
          } else {
            queuedOffline = await this._enqueuePendingSync("save", apiPayload);
          }
        } catch {
          queuedOffline = await this._enqueuePendingSync("save", apiPayload);
        }
      } else if (isAuthenticated) {
        queuedOffline = await this._enqueuePendingSync("save", apiPayload);
      }

      return {
        saved: true,
        deduplicated: false,
        id: recordId,
        remoteDelivered,
        queuedOffline,
      };
    } catch (err) {
      console.warn("[MistakeRepository] saveMistake failed:", err);
      return { saved: false, error: err?.message || String(err) };
    }
  }

  /**
   * Transition a mistake upon verified repair completion (Phase 2C).
   *
   * Guarantees:
   * - NEVER overwrites original `submission_id`, `diagnosis`, `skill_id`, or `evidence_ids`.
   * - Stores `repair_question_id`, `retest_question_id`, `verification_result`, and `last_verification_submission_id`.
   * - Idempotent: duplicate verification calls for the same submission or already-resolved mistake are deduplicated.
   * - Safe on historical records that lack Phase 2B.3 diagnostic fields.
   * - Supports `transitionMode: "provisional"` (PROVISIONALLY_FIXED, resolved: false) and
   *   `transitionMode: "confirmed"` (CONFIRMED_FIXED, resolved: true, with remote delivery/offline queue).
   */
  async resolveMistake({
    userId,
    topicId,
    questionIndex,
    verification = null,
    repairQuestionId = null,
    retestQuestionId = null,
    retestSubmissionId = null,
    transitionMode = "confirmed",
  }) {
    try {
      const uid =
        userId ||
        (typeof getActiveUserId === "function" ? getActiveUserId() : null) ||
        "anonymous";

      if (!this.db?.user_mistakes) {
        return { resolved: false, deduplicated: false, reason: "no_db_store" };
      }

      const normalizedTopic = String(topicId || "");
      const normalizedIndex = Number(questionIndex || 0);

      const existing = await this.db.user_mistakes
        .where("[user_id+topic_id+question_index]")
        .equals([uid, normalizedTopic, normalizedIndex])
        .first()
        .catch(() => null);

      if (!existing) {
        return { resolved: false, deduplicated: false, reason: "not_found" };
      }

      // Phase 2C invariant guard at repository boundary:
      // Verified repair transitions MUST validate against the stored mistake's own canonical skill_id.
      // Historical records lacking `skill_id` remain readable and upgradeable on re-diagnosis,
      // but CANNOT bypass missing-skill verification.
      if (verification) {
        const storedSkillRaw =
          existing.skill_id ||
          existing.diagnosis?.skill?.id ||
          existing.diagnosis?.diagnosis?.smallestSkill ||
          "";

        if (!isValidCanonicalSkillId(storedSkillRaw)) {
          const err = new Error(
            `[${MISSING_DIAGNOSED_SKILL}] Stored mistake record lacks a canonical skill_id and cannot claim verified repair until re-diagnosed.`
          );
          err.code = MISSING_DIAGNOSED_SKILL;
          throw err;
        }

        const storedSkill = canonicalSkillId(storedSkillRaw);
        const verifiedSkill = canonicalSkillId(verification.diagnosedSkillId || "");

        if (!verifiedSkill || storedSkill !== verifiedSkill) {
          const err = new Error(
            `[${REPAIR_SKILL_MISMATCH}] Stored mistake skill '${storedSkill}' does not match verified repair skill '${verifiedSkill}'.`
          );
          err.code = REPAIR_SKILL_MISMATCH;
          throw err;
        }
      }

      const effectiveRetestSubId =
        retestSubmissionId ?? verification?.retestSubmissionId ?? null;

      // Duplicate verification idempotency guards:
      // 1. Already confirmed resolved
      if (existing.resolved === true) {
        return {
          resolved: true,
          deduplicated: true,
          id: existing.id,
          status: existing.status || "CONFIRMED_FIXED",
        };
      }

      // 2. Same retest submission ID already applied
      if (
        effectiveRetestSubId &&
        existing.last_verification_submission_id === effectiveRetestSubId
      ) {
        return {
          resolved: true,
          deduplicated: true,
          id: existing.id,
          status: existing.status || "PROVISIONALLY_FIXED",
        };
      }

      // 3. Repeated provisional verification when already provisionally fixed (no new submissionId)
      if (
        transitionMode === "provisional" &&
        existing.status === "PROVISIONALLY_FIXED" &&
        !effectiveRetestSubId &&
        existing.verification_result?.isPassed === true
      ) {
        return {
          resolved: true,
          deduplicated: true,
          id: existing.id,
          status: existing.status,
        };
      }

      const now = new Date().toISOString();
      const isProvisional = transitionMode === "provisional";

      // Patch ONLY verification & lifecycle fields — NEVER touch submission_id, diagnosis, skill_id, or evidence_ids
      const patch = {
        status: isProvisional ? "PROVISIONALLY_FIXED" : "CONFIRMED_FIXED",
        resolved: isProvisional ? false : true,
        ...(isProvisional
          ? { provisionally_fixed_at: now }
          : { resolved_at: now }),
        repair_question_id:
          repairQuestionId ??
          verification?.repairQuestionId ??
          existing.repair_question_id ??
          null,
        retest_question_id:
          retestQuestionId ??
          verification?.retestQuestionId ??
          existing.retest_question_id ??
          null,
        verification_result: verification
          ? { ...verification }
          : existing.verification_result ?? null,
        last_verification_submission_id:
          effectiveRetestSubId ??
          existing.last_verification_submission_id ??
          null,
        verified_at: verification?.verifiedAt || now,
        updated_at: now,
      };

      let remoteDelivered = false;
      let queuedOffline = false;
      const isAuthenticated = Boolean(uid && uid !== "anonymous");
      const useCanonicalOutbox = Boolean(
        this.db?.sync_outbox && !this.apiResolveMistake && verification
      );

      // Phase 3C Condition A: Commit verified repair transition AND outbox delivery record
      // atomically in ONE IndexedDB transaction (covers BOTH provisional & confirmed modes).
      if (useCanonicalOutbox) {
        const sid = existing.subject_id || "general";
        const cid = existing.chapter_id || "general";
        const topicKey =
          existing.topic_key || buildTopicKey(sid, cid, normalizedTopic);

        const persistAtomically = async () => {
          await this.db.user_mistakes.update(existing.id, patch);

          if (isAuthenticated && topicKey) {
            const verifiedSkill = canonicalSkillId(
              verification.diagnosedSkillId || existing.skill_id || ""
            );
            const verifyIdKey = effectiveRetestSubId || patch.verified_at;
            const enq = await enqueueOutboxItem(this.db, {
              idempotencyKey: `mistake_verify_${uid}_${verifyIdKey}_${transitionMode}`,
              userId: uid,
              entityType: "mistake",
              entityId: `${topicKey}#${normalizedIndex}`,
              operation: "VERIFY_REPAIR",
              createdAt: now,
              payload: {
                topic_key: topicKey,
                question_index: normalizedIndex,
                transition_mode: isProvisional ? "provisional" : "confirmed",
                retest_submission_id: effectiveRetestSubId,
                verified_skill_id: verifiedSkill,
                repair_question_id: patch.repair_question_id,
                retest_question_id: patch.retest_question_id,
                verification_result: patch.verification_result,
                original_submission_id:
                  existing.last_submission_id || existing.submission_id || null,
                verified_at: patch.verified_at,
              },
            });
            queuedOffline = Boolean(enq?.enqueued);
          }
        };

        if (typeof this.db.transaction === "function") {
          await this.db.transaction(
            "rw",
            [this.db.user_mistakes, this.db.sync_outbox],
            persistAtomically
          );
        } else {
          await persistAtomically();
        }

        if (queuedOffline && typeof window !== "undefined" && navigator?.onLine) {
          import("../sync/OutboxWorker.js")
            .then(({ outboxWorker }) => outboxWorker.flushForUser(uid))
            .catch(() => {});
        }

        return {
          resolved: true,
          deduplicated: false,
          id: existing.id,
          status: patch.status,
          remoteDelivered,
          queuedOffline,
        };
      }

      await this.db.user_mistakes.update(existing.id, patch);

      // Legacy fallback for confirmed resolution (preserved for Phase 2B.3/2C unit tests without sync_outbox)
      if (!isProvisional) {
        const sid = existing.subject_id || "general";
        const cid = existing.chapter_id || "general";
        const apiPayload = {
          sid,
          cid,
          topicTitle: normalizedTopic,
          questionIndex: normalizedIndex,
        };

        if (isAuthenticated && sid && cid) {
          const { apiResolveFn, netSvc } = await this._resolveDeliveryDeps();
          const isOnline = Boolean(netSvc?.isOnline);
          if (isOnline && typeof apiResolveFn === "function") {
            try {
              const ok = await apiResolveFn(apiPayload);
              if (ok) {
                remoteDelivered = true;
              } else {
                queuedOffline = await this._enqueuePendingSync("resolve", apiPayload);
              }
            } catch {
              queuedOffline = await this._enqueuePendingSync("resolve", apiPayload);
            }
          } else {
            queuedOffline = await this._enqueuePendingSync("resolve", apiPayload);
          }
        }
      }

      return {
        resolved: true,
        deduplicated: false,
        id: existing.id,
        status: patch.status,
        remoteDelivered,
        queuedOffline,
      };
    } catch (err) {
      if (
        err?.code === MISSING_DIAGNOSED_SKILL ||
        err?.code === REPAIR_SKILL_MISMATCH
      ) {
        throw err;
      }
      console.warn("[MistakeRepository] resolveMistake failed:", err);
      return { resolved: false, deduplicated: false, error: err?.message || String(err) };
    }
  }

  async getMistakesByTopic(userId, topicId) {
    if (!this.db?.user_mistakes) return [];
    return await this.db.user_mistakes
      .where("[user_id+topic_id]")
      .equals([userId, String(topicId)])
      .toArray();
  }
}

export const mistakeRepo = new MistakeRepository();
