/**
 * Phase 3C Closeout Verification Test Suite (Conditions A–F)
 *
 * Executable verification covering all 6 Phase 3C closeout conditions:
 *  - Condition A: Atomic local domain write + outbox enqueue across ALL 6 entity
 *    repositories (attempts, mistakes save & verify, progress, spaced reviews,
 *    notes, achievements) with simulated mid-transaction crash rollback proving
 *    ZERO orphaned local domain mutations without outbox entries.
 *  - Condition B: SQL RPC security hardening contract audit (`SECURITY INVOKER`,
 *    `auth.uid()` enforcement, zero caller-supplied `user_id`, pinned
 *    `SET search_path = public, pg_temp`, `REVOKE ALL FROM PUBLIC, anon`,
 *    `GRANT EXECUTE TO authenticated`, and safe transactional verification script).
 *  - Condition C: Two-tab concurrency with atomic IndexedDB leasing proving exact
 *    once-per-item delivery across parallel tabs, stale-lease crash recovery after
 *    lease expiration, and fencing of slow/superseded workers.
 *  - Condition D: All 7 remote mistake repair event-ordering transitions against
 *    an exact Phase 3B RPC contract simulator + `SupabaseOutboxTransport` +
 *    `OutboxWorker`, including out-of-order `VERIFY_REPAIR` before
 *    `UPSERT_DIAGNOSED` retry and causal `original_submission_id` clock-skew guard.
 *  - Condition E: Empirical curriculum `topic_key` collision audit across all
 *    2,494 bundled subtopics (0 collisions) + forward-compatible `canonicalTopicId`.
 *  - Condition F: Telemetry partial-batch failure handling (`acknowledgedIds`
 *    partial removal, HTTP 503 retention, retry idempotency, metadata survival)
 *    + authoritative local `user_achievements` persistence & recovery coverage.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Avoid browser-only side effects in logger.js/networkService.js when importing repos in Node Vitest
vi.mock("../services/networkService.js", () => ({
  networkService: { isOnline: false, status: "OFFLINE", subscribe: () => () => {} },
}));
vi.mock("../services/networkService", () => ({
  networkService: { isOnline: false, status: "OFFLINE", subscribe: () => () => {} },
}));
vi.mock("../api.js", () => ({
  fetchSpacedReviews: async () => [],
  fetchNote: async () => "",
}));
vi.mock("../api", () => ({
  fetchSpacedReviews: async () => [],
  fetchNote: async () => "",
}));

import { buildTopicKey } from "../infrastructure/persistence/topicKey.js";
import {
  OutboxWorker,
  OUTBOX_STATUS,
  enqueueOutboxItem,
} from "../infrastructure/sync/OutboxWorker.js";
import { SupabaseOutboxTransport } from "../infrastructure/sync/SupabaseOutboxTransport.js";
import { AttemptRepository } from "../infrastructure/repositories/AttemptRepository.js";
import { MistakeRepository } from "../infrastructure/repositories/MistakeRepository.js";
import { AchievementRepository } from "../repository/achievementRepo.js";
import { progressRepo } from "../repository/progressRepo.js";
import { spacedRepo } from "../repository/spacedRepo.js";
import { notesRepo } from "../repository/notesRepo.js";
import { CRITICAL_USER_STORES } from "../db/dbRecovery.js";
import {
  saveQueuedEvents,
  getQueuedEvents,
  triggerSync,
} from "../utils/analytics.js";
import {
  canonicalSkillId,
  isValidCanonicalSkillId,
} from "../domain/contracts/RepairVerificationContract.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, "..", "..", "..");

// ── True Transactional In-Memory IndexedDB Mock (Supports Rollback & RW Mutex) ──
function createTransactionalPhase3Db({ failOnOutboxPut = false } = {}) {
  const state = {
    local_attempts: [],
    user_mistakes: [],
    user_progress: [],
    spaced_reviews: [],
    user_notes: [],
    user_achievements: [],
    sync_outbox: [],
    quarantined_sync_items: [],
  };

  let nextIds = {
    local_attempts: 1,
    user_mistakes: 1,
    user_progress: 1,
    sync_outbox: 1,
    quarantined_sync_items: 1,
  };

  let failOutboxFlag = failOnOutboxPut;
  let txCount = 0;
  let txChain = Promise.resolve();

  const makeTable = (name, keyConfig) => ({
    get rows() {
      return state[name];
    },
    async toArray() {
      return state[name].map((r) => structuredClone(r));
    },
    async count() {
      return state[name].length;
    },
    async get(key) {
      if (Array.isArray(key) && Array.isArray(keyConfig.compoundKey)) {
        const [k1, k2] = keyConfig.compoundKey;
        const found = state[name].find((r) => r[k1] === key[0] && r[k2] === key[1]);
        return found ? structuredClone(found) : null;
      }
      const pk = keyConfig.primaryKey || "id";
      const found = state[name].find((r) => r[pk] === key);
      return found ? structuredClone(found) : null;
    },
    async add(record) {
      if (name === "sync_outbox" && failOutboxFlag) {
        throw new Error("SIMULATED_CRASH_DURING_OUTBOX_WRITE");
      }
      const id = record.id ?? nextIds[name]++;
      state[name].push(structuredClone({ id, ...record }));
      return id;
    },
    async put(record) {
      if (name === "sync_outbox" && failOutboxFlag) {
        throw new Error("SIMULATED_CRASH_DURING_OUTBOX_WRITE");
      }
      if (Array.isArray(keyConfig.compoundKey)) {
        const [k1, k2] = keyConfig.compoundKey;
        const idx = state[name].findIndex(
          (r) => r[k1] === record[k1] && r[k2] === record[k2]
        );
        if (idx >= 0) {
          state[name][idx] = structuredClone(record);
          return [record[k1], record[k2]];
        }
        state[name].push(structuredClone(record));
        return [record[k1], record[k2]];
      }
      if (keyConfig.uniqueKey && record[keyConfig.uniqueKey] != null) {
        const idx = state[name].findIndex(
          (r) => r[keyConfig.uniqueKey] === record[keyConfig.uniqueKey]
        );
        if (idx >= 0) {
          const existingId = state[name][idx].id;
          state[name][idx] = structuredClone({ ...state[name][idx], ...record, id: existingId });
          return existingId;
        }
      }
      if (record.id != null) {
        const idx = state[name].findIndex((r) => r.id === record.id);
        if (idx >= 0) {
          state[name][idx] = structuredClone({ ...state[name][idx], ...record });
          return record.id;
        }
      }
      const id = record.id ?? (nextIds[name] ? nextIds[name]++ : undefined);
      const saved = id !== undefined ? { id, ...record } : { ...record };
      state[name].push(structuredClone(saved));
      return id;
    },
    async update(id, patch) {
      const idx = state[name].findIndex((r) => r.id === id);
      if (idx >= 0) {
        state[name][idx] = structuredClone({ ...state[name][idx], ...patch });
        return 1;
      }
      return 0;
    },
    async delete(id) {
      const idx = state[name].findIndex((r) => r.id === id);
      if (idx >= 0) state[name].splice(idx, 1);
    },
    where(field) {
      return {
        equals(val) {
          return {
            async first() {
              if (field === "[user_id+topic_id+question_index]") {
                const [uid, tid, qIdx] = val;
                const found = state[name].find(
                  (r) =>
                    r.user_id === uid &&
                    String(r.topic_id) === String(tid) &&
                    Number(r.question_index) === Number(qIdx)
                );
                return found ? structuredClone(found) : null;
              }
              const found = state[name].find((r) => r[field] === val);
              return found ? structuredClone(found) : null;
            },
            async toArray() {
              return state[name].filter((r) => r[field] === val).map((r) => structuredClone(r));
            },
            async modify(updates) {
              for (let i = 0; i < state[name].length; i++) {
                if (state[name][i][field] === val) {
                  state[name][i] = structuredClone({ ...state[name][i], ...updates });
                }
              }
            },
          };
        },
      };
    },
  });

  const db = {
    local_attempts: makeTable("local_attempts", { uniqueKey: "submission_id" }),
    user_mistakes: makeTable("user_mistakes", { primaryKey: "id" }),
    user_progress: makeTable("user_progress", { primaryKey: "id" }),
    spaced_reviews: makeTable("spaced_reviews", { compoundKey: ["user_id", "topic_id"] }),
    user_notes: makeTable("user_notes", { compoundKey: ["user_id", "topic_id"] }),
    user_achievements: makeTable("user_achievements", {
      compoundKey: ["user_id", "achievement_name"],
    }),
    sync_outbox: makeTable("sync_outbox", { uniqueKey: "idempotency_key" }),
    quarantined_sync_items: makeTable("quarantined_sync_items", { primaryKey: "id" }),

    setFailOnOutboxPut(flag) {
      failOutboxFlag = Boolean(flag);
    },
    getTransactionCount() {
      return txCount;
    },

    async transaction(_mode, _tables, fn) {
      // Serialize rw transactions across simulated tabs + rollback ALL stores on throw
      let release;
      const prev = txChain;
      txChain = new Promise((resolve) => {
        release = resolve;
      });
      await prev;

      txCount++;
      const snapshotState = structuredClone(state);
      const snapshotNextIds = structuredClone(nextIds);
      try {
        return await fn();
      } catch (err) {
        // True atomic rollback
        for (const k of Object.keys(state)) {
          state[k] = snapshotState[k];
        }
        nextIds = snapshotNextIds;
        throw err;
      } finally {
        release();
      }
    },
  };

  return db;
}

// ── Stateful Postgres Phase 3B RPC Simulator (Mirrors SQL Semantics Verbatim) ──
function createPhase3bRemoteRpcSimulator(activeUserId = "user_live") {
  const remoteMistakes = new Map(); // key: `${uid}::${topic_key}::${qIdx}`
  let nextRowId = 1;

  function keyFor(uid, topicKey, qIdx) {
    return `${uid}::${topicKey}::${Number(qIdx)}`;
  }

  return {
    remoteMistakes,
    seedHistoricalRow({ user_id, topic_key, question_index, skill_id = null, status = "NEEDS_ATTENTION" }) {
      const k = keyFor(user_id, topic_key, question_index);
      remoteMistakes.set(k, {
        id: nextRowId++,
        user_id,
        topic_key,
        question_index,
        skill_id,
        status,
        resolved: status === "CONFIRMED_FIXED",
        attempt_count: 1,
        submission_id: null,
        last_submission_id: null,
        last_verification_submission_id: null,
        diagnosis: null,
        evidence_ids: [],
        last_diagnosed_at: null,
        verified_at: null,
      });
    },
    supabaseClient: {
      async rpc(fnName, params) {
        if (!activeUserId) {
          return { data: null, error: { code: "42501", message: "UNAUTHENTICATED: auth.uid() is required" } };
        }

        if (fnName === "upsert_diagnosed_mistake") {
          const normSkill = canonicalSkillId(params.p_skill_id);
          if (!isValidCanonicalSkillId(normSkill)) {
            return {
              data: null,
              error: {
                code: "P0001",
                message: "MISSING_DIAGNOSED_SKILL: diagnosed mistake requires a valid canonical skill_id",
                details: "MISSING_DIAGNOSED_SKILL",
              },
            };
          }

          const k = keyFor(activeUserId, params.p_topic_key, params.p_question_index);
          const existing = remoteMistakes.get(k);
          const eventMs = Date.parse(params.p_event_at);

          if (!existing) {
            const row = {
              id: nextRowId++,
              user_id: activeUserId,
              topic_key: params.p_topic_key,
              question_index: params.p_question_index,
              subject_id: params.p_subject_id,
              chapter_key: params.p_chapter_key,
              topic_title: params.p_topic_title,
              submission_id: params.p_submission_id,
              last_submission_id: params.p_submission_id,
              skill_id: normSkill,
              evidence_ids: params.p_evidence_ids || [],
              diagnosis_category: params.p_diagnosis_category,
              diagnosis: params.p_diagnosis,
              status: "NEEDS_ATTENTION",
              resolved: false,
              attempt_count: 1,
              last_diagnosed_at: params.p_event_at,
              verified_at: null,
              last_verification_submission_id: null,
            };
            remoteMistakes.set(k, row);
            return { data: { status: "INSERTED", id: row.id, lifecycle_status: "NEEDS_ATTENTION" }, error: null };
          }

          if (
            existing.last_submission_id === params.p_submission_id ||
            existing.submission_id === params.p_submission_id
          ) {
            return { data: { status: "DUPLICATE_OK", id: existing.id, lifecycle_status: existing.status }, error: null };
          }

          if (existing.last_diagnosed_at && eventMs < Date.parse(existing.last_diagnosed_at)) {
            return { data: { status: "STALE_IGNORED", id: existing.id, lifecycle_status: existing.status }, error: null };
          }
          if (existing.verified_at && eventMs < Date.parse(existing.verified_at)) {
            return { data: { status: "STALE_IGNORED", id: existing.id, lifecycle_status: existing.status }, error: null };
          }

          // Reopen / update active mistake while preserving original submission_id
          existing.submission_id = existing.submission_id || params.p_submission_id;
          existing.last_submission_id = params.p_submission_id;
          existing.skill_id = normSkill;
          if (Array.isArray(params.p_evidence_ids) && params.p_evidence_ids.length > 0) {
            existing.evidence_ids = params.p_evidence_ids;
          }
          existing.diagnosis = params.p_diagnosis || existing.diagnosis;
          existing.status = "NEEDS_ATTENTION";
          existing.resolved = false;
          existing.attempt_count = (existing.attempt_count || 1) + 1;
          existing.last_diagnosed_at = params.p_event_at;

          return { data: { status: "UPDATED", id: existing.id, lifecycle_status: "NEEDS_ATTENTION" }, error: null };
        }

        if (fnName === "apply_verified_mistake_transition") {
          const k = keyFor(activeUserId, params.p_topic_key, params.p_question_index);
          const existing = remoteMistakes.get(k);
          if (!existing) {
            return { data: { status: "NOT_FOUND", resolved: false }, error: null };
          }

          const storedSkill = canonicalSkillId(existing.skill_id);
          if (!storedSkill) {
            return {
              data: null,
              error: {
                code: "P0001",
                message: "MISSING_DIAGNOSED_SKILL: stored mistake lacks canonical skill_id",
                details: "MISSING_DIAGNOSED_SKILL",
              },
            };
          }

          const verifiedSkill = canonicalSkillId(params.p_verified_skill_id);
          if (!verifiedSkill || storedSkill !== verifiedSkill) {
            return {
              data: null,
              error: {
                code: "P0001",
                message: `REPAIR_SKILL_MISMATCH: stored skill "${storedSkill}" does not match verified skill "${verifiedSkill}"`,
                details: "REPAIR_SKILL_MISMATCH",
              },
            };
          }

          if (
            params.p_retest_submission_id &&
            existing.last_verification_submission_id === params.p_retest_submission_id
          ) {
            return { data: { status: "DUPLICATE_OK", id: existing.id, lifecycle_status: existing.status }, error: null };
          }

          // Causal submission mismatch guard — blocks stale verification EVEN under clock skew!
          if (
            params.p_original_submission_id &&
            existing.last_submission_id &&
            params.p_original_submission_id !== existing.last_submission_id
          ) {
            return {
              data: { status: "STALE_VERIFICATION_IGNORED", id: existing.id, lifecycle_status: existing.status },
              error: null,
            };
          }

          if (existing.last_diagnosed_at && Date.parse(params.p_verified_at) < Date.parse(existing.last_diagnosed_at)) {
            return {
              data: { status: "STALE_VERIFICATION_IGNORED", id: existing.id, lifecycle_status: existing.status },
              error: null,
            };
          }

          if (params.p_transition_mode === "provisional" && (existing.resolved || existing.status === "CONFIRMED_FIXED")) {
            return {
              data: { status: "ALREADY_CONFIRMED", id: existing.id, lifecycle_status: existing.status },
              error: null,
            };
          }

          const targetStatus =
            params.p_transition_mode === "provisional" ? "PROVISIONALLY_FIXED" : "CONFIRMED_FIXED";
          existing.status = targetStatus;
          existing.resolved = params.p_transition_mode === "confirmed";
          if (params.p_transition_mode === "provisional") {
            existing.provisionally_fixed_at = existing.provisionally_fixed_at || params.p_verified_at;
          } else {
            existing.resolved_at = params.p_verified_at;
          }
          existing.repair_question_id = params.p_repair_question_id || existing.repair_question_id;
          existing.retest_question_id = params.p_retest_question_id || existing.retest_question_id;
          existing.verification_result = params.p_verification_result || existing.verification_result;
          existing.last_verification_submission_id =
            params.p_retest_submission_id || existing.last_verification_submission_id;
          existing.verified_at =
            !existing.verified_at || Date.parse(params.p_verified_at) > Date.parse(existing.verified_at)
              ? params.p_verified_at
              : existing.verified_at;

          return { data: { status: "TRANSITIONED", id: existing.id, lifecycle_status: targetStatus }, error: null };
        }

        return { data: null, error: { message: `Unknown RPC ${fnName}` } };
      },
    },
  };
}

describe("Phase 3C Closeout Verification (Conditions A–F)", () => {
  // ==========================================================================
  // CONDITION A — Atomic Domain Write + Outbox Enqueue (Crash Rollback Proof)
  // ==========================================================================
  describe("Condition A: Atomic Local Domain Write + Outbox Enqueue across all 6 repositories", () => {
    it("commits domain record AND sync_outbox entry atomically on success across all 6 entity stores", async () => {
      const db = createTransactionalPhase3Db();
      const attemptRepo = new AttemptRepository(db);
      const mistakeRepo = new MistakeRepository(db);
      const achievementRepo = new AchievementRepository(db);

      // 1. Attempt
      await attemptRepo.saveAttemptLocally({
        submissionId: "sub_atom_1",
        userId: "user_atom",
        questionId: "q_1",
        topicId: "BODMAS",
        subjectId: "math",
        chapterId: "numbers",
        answer: "16",
        work: "6+2=8, 8*2=16",
      });
      await attemptRepo.recordCompletedAttempt(
        "sub_atom_1",
        { isCorrect: false, grade: "incorrect", score: 0 },
        { status: "diagnosed", skill: { id: "math-numbers-bodmas" } },
        { userId: "user_atom", questionId: "q_1", topicId: "BODMAS", subjectId: "math", chapterId: "numbers" }
      );
      expect(db.local_attempts.rows[0].processing_status).toBe("COMPLETED");

      // 2. Mistake save + 3. Mistake verify
      const savedMistake = await mistakeRepo.saveMistake({
        submissionId: "sub_atom_1",
        userId: "user_atom",
        topicId: "BODMAS",
        subjectId: "math",
        chapterId: "numbers",
        questionIndex: 0,
        questionText: "6 + 2 * 3",
        correctAnswer: "12",
        solution: "Multiply first",
        diagnosis: {
          status: "diagnosed",
          skill: { id: "math-numbers-bodmas" },
          diagnosis: { smallestSkill: "math-numbers-bodmas", evidenceIds: ["ev_1"], category: "procedural_error" },
        },
      });
      expect(savedMistake.saved).toBe(true);

      const resolvedMistake = await mistakeRepo.resolveMistake({
        userId: "user_atom",
        topicId: "BODMAS",
        questionIndex: 0,
        transitionMode: "provisional",
        retestSubmissionId: "sub_retest_atom_1",
        verification: {
          isPassed: true,
          diagnosedSkillId: "math-numbers-bodmas",
          repairQuestionId: "q_rep_1",
          retestQuestionId: "q_ret_1",
          verifiedAt: new Date().toISOString(),
        },
      });
      expect(resolvedMistake.resolved).toBe(true);

      // 4. Progress
      await progressRepo.saveProgress({
        _db: db,
        userId: "user_atom",
        sid: "math",
        cid: "numbers",
        topicId: "BODMAS",
        completed: true,
        mastered: true,
        score: 100,
      });

      // 5. Spaced review
      await spacedRepo.updateReviewSchedule("BODMAS", true, "high", {
        _db: db,
        userId: "user_atom",
        sid: "math",
        cid: "numbers",
      });

      // 6. User note
      await notesRepo.saveNote("BODMAS", "Always multiply before adding", {
        _db: db,
        userId: "user_atom",
        sid: "math",
        cid: "numbers",
      });

      // 7. Achievement (authoritative local user_achievements + sync_outbox + dedupe)
      const ach1 = await achievementRepo.unlockAchievement("BODMAS Master", { userId: "user_atom" });
      const ach2 = await achievementRepo.unlockAchievement("BODMAS Master", { userId: "user_atom" });
      expect(ach1.saved).toBe(true);
      expect(ach1.queued).toBe(true);
      expect(ach2.deduplicated).toBe(true);
      expect(db.user_achievements.rows).toHaveLength(1);
      expect(db.user_achievements.rows[0].achievement_name).toBe("BODMAS Master");

      // Every single write ran through a transaction and produced its corresponding outbox item
      expect(db.getTransactionCount()).toBeGreaterThanOrEqual(7);
      const outboxOps = db.sync_outbox.rows.map((r) => `${r.entity_type}:${r.operation}`);
      expect(outboxOps).toEqual(
        expect.arrayContaining([
          "attempt:CREATE",
          "mistake:UPSERT_DIAGNOSED",
          "mistake:VERIFY_REPAIR",
          "progress:UPSERT",
          "spaced_review:UPSERT",
          "user_note:UPSERT",
          "achievement:UPSERT",
        ])
      );
      expect(db.sync_outbox.rows).toHaveLength(7);
    });

    it("rolls back BOTH domain store and outbox on mid-transaction crash (zero orphaned writes)", async () => {
      const db = createTransactionalPhase3Db({ failOnOutboxPut: false });
      const attemptRepo = new AttemptRepository(db);
      const mistakeRepo = new MistakeRepository(db);
      const achievementRepo = new AchievementRepository(db);

      // Seed initial captured attempt + an existing NEEDS_ATTENTION mistake (for resolve rollback test)
      await attemptRepo.saveAttemptLocally({
        submissionId: "sub_crash_1",
        userId: "user_crash",
        questionId: "q_crash",
        topicId: "Fractions",
        subjectId: "math",
        chapterId: "numbers",
        answer: "1/3",
      });
      await mistakeRepo.saveMistake({
        submissionId: "sub_seed_m1",
        userId: "user_crash",
        topicId: "Existing Topic",
        subjectId: "math",
        chapterId: "numbers",
        questionIndex: 0,
        questionText: "1/2 + 1/4",
        correctAnswer: "3/4",
        solution: "Common denominator",
        diagnosis: {
          status: "diagnosed",
          skill: { id: "math-fractions-add" },
          diagnosis: { smallestSkill: "math-fractions-add", evidenceIds: ["ev_s1"] },
        },
      });
      // Clear outbox from seed so we can assert zero new outbox rows after crash
      db.sync_outbox.rows.length = 0;

      // Inject mid-transaction crash inside sync_outbox.put()
      db.setFailOnOutboxPut(true);

      // 1. Attempt completion crash -> local_attempts MUST remain CAPTURED (not COMPLETED)
      await expect(
        attemptRepo.recordCompletedAttempt(
          "sub_crash_1",
          { isCorrect: false, grade: "incorrect", score: 0 },
          { status: "diagnosed", skill: { id: "math-fractions-add" } },
          { userId: "user_crash", questionId: "q_crash", topicId: "Fractions", subjectId: "math", chapterId: "numbers" }
        )
      ).rejects.toThrow("SIMULATED_CRASH_DURING_OUTBOX_WRITE");
      expect(db.local_attempts.rows[0].processing_status).toBe("CAPTURED");

      // 2. Mistake save crash -> NO new mistake row committed
      const badSave = await mistakeRepo.saveMistake({
        submissionId: "sub_crash_new_m",
        userId: "user_crash",
        topicId: "Fractions",
        subjectId: "math",
        chapterId: "numbers",
        questionIndex: 2,
        questionText: "2/5 + 1/5",
        correctAnswer: "3/5",
        solution: "Add numerators",
        diagnosis: {
          status: "diagnosed",
          skill: { id: "math-fractions-add" },
          diagnosis: { smallestSkill: "math-fractions-add", evidenceIds: ["ev_c1"] },
        },
      });
      expect(badSave.saved).toBe(false);
      expect(db.user_mistakes.rows).toHaveLength(1); // Only original seeded mistake

      // 3. Mistake resolve crash -> existing mistake MUST stay NEEDS_ATTENTION (not PROVISIONALLY_FIXED)
      const badResolve = await mistakeRepo.resolveMistake({
        userId: "user_crash",
        topicId: "Existing Topic",
        questionIndex: 0,
        transitionMode: "provisional",
        retestSubmissionId: "sub_crash_ret",
        verification: {
          isPassed: true,
          diagnosedSkillId: "math-fractions-add",
          verifiedAt: new Date().toISOString(),
        },
      });
      expect(badResolve.resolved).toBe(false);
      expect(db.user_mistakes.rows[0].status).toBe("NEEDS_ATTENTION");

      // 4. Progress crash -> zero rows in user_progress
      await expect(
        progressRepo.saveProgress({
          _db: db,
          userId: "user_crash",
          sid: "math",
          cid: "numbers",
          topicId: "Fractions",
          completed: true,
          mastered: true,
          score: 95,
        })
      ).rejects.toThrow("SIMULATED_CRASH_DURING_OUTBOX_WRITE");
      expect(db.user_progress.rows).toHaveLength(0);

      // 5. Spaced review crash -> zero rows in spaced_reviews
      await spacedRepo.updateReviewSchedule("Fractions", true, "high", {
        _db: db,
        userId: "user_crash",
        sid: "math",
        cid: "numbers",
      });
      expect(db.spaced_reviews.rows).toHaveLength(0);

      // 6. User note crash -> zero rows in user_notes
      await notesRepo.saveNote("Fractions", "Find LCD", {
        _db: db,
        userId: "user_crash",
        sid: "math",
        cid: "numbers",
      });
      expect(db.user_notes.rows).toHaveLength(0);

      // 7. Achievement crash -> zero rows in user_achievements
      await expect(
        achievementRepo.unlockAchievement("Fraction Ace", { userId: "user_crash" })
      ).rejects.toThrow("SIMULATED_CRASH_DURING_OUTBOX_WRITE");
      expect(db.user_achievements.rows).toHaveLength(0);

      // Zero orphaned outbox entries across all 7 crash scenarios
      expect(db.sync_outbox.rows).toHaveLength(0);
    });
  });

  // ==========================================================================
  // CONDITION B — SQL RPC Security Hardening & Live Verification Script Audit
  // ==========================================================================
  describe("Condition B: SQL RPC Security, search_path, and Least-Privilege Contract", () => {
    const schemaSql = fs.readFileSync(
      path.join(REPO_ROOT, "supabase", "phase3b_canonical_persistence_schema.sql"),
      "utf-8"
    );
    const verifySql = fs.readFileSync(
      path.join(REPO_ROOT, "supabase", "phase3c_live_rpc_rls_verification.sql"),
      "utf-8"
    );

    it("enforces SECURITY INVOKER, zero SECURITY DEFINER, auth.uid() checks, pinned search_path, and revoked anon grants", () => {
      // Zero SECURITY DEFINER functions anywhere in the migration
      expect(schemaSql).not.toMatch(/SECURITY\s+DEFINER/i);

      // All 3 RPCs explicitly use SECURITY INVOKER and derive user from auth.uid() (never p_user_id)
      const rpcs = [
        "record_immutable_attempt",
        "upsert_diagnosed_mistake",
        "apply_verified_mistake_transition",
      ];

      for (const rpc of rpcs) {
        const fnStart = schemaSql.indexOf(`CREATE OR REPLACE FUNCTION public.${rpc}(`);
        expect(fnStart).toBeGreaterThan(-1);
        const fnHeader = schemaSql.slice(fnStart, schemaSql.indexOf("AS $$", fnStart) + 5);

        expect(fnHeader).toMatch(/SECURITY\s+INVOKER/i);
        expect(fnHeader).toMatch(/SET\s+search_path\s*=\s*public,\s*pg_temp/i);
        expect(fnHeader).not.toMatch(/p_user_id/i);

        // Explicit REVOKE FROM PUBLIC, anon + GRANT EXECUTE TO authenticated
        const revokeRegex = new RegExp(`REVOKE\\s+ALL\\s+ON\\s+FUNCTION\\s+public\\.${rpc}[\\s\\S]*?FROM\\s+PUBLIC,\\s*anon;`, "i");
        const grantRegex = new RegExp(`GRANT\\s+EXECUTE\\s+ON\\s+FUNCTION\\s+public\\.${rpc}[\\s\\S]*?TO\\s+authenticated;`, "i");
        expect(schemaSql).toMatch(revokeRegex);
        expect(schemaSql).toMatch(grantRegex);
      }

      // Every single CREATE OR REPLACE FUNCTION in the migration pins search_path
      const fnMatches = [...schemaSql.matchAll(/CREATE\s+OR\s+REPLACE\s+FUNCTION\s+public\.(\w+)/gi)];
      expect(fnMatches.length).toBe(10);
      for (const m of fnMatches) {
        const snippet = schemaSql.slice(m.index, schemaSql.indexOf("AS $$", m.index));
        expect(snippet).toMatch(/SET\s+search_path\s*=\s*public,\s*pg_temp/i);
      }

      // Live verification script enforces SET LOCAL ROLE authenticated & always ROLLBACKs Part 2
      expect(verifySql).toMatch(/SET\s+LOCAL\s+ROLE\s+authenticated/i);
      expect(verifySql).toMatch(/BEGIN;[\s\S]*ROLLBACK;/i);
    });
  });

  // ==========================================================================
  // CONDITION C — Two-Tab Concurrency & Stale-Lease Crash Recovery
  // ==========================================================================
  describe("Condition C: Two-Tab Concurrency, Atomic Leasing & Stale-Lease Recovery", () => {
    it("delivers every queued item EXACTLY ONCE across two concurrent browser tabs without Web Locks", async () => {
      const sharedDb = createTransactionalPhase3Db();
      for (let i = 1; i <= 5; i++) {
        await enqueueOutboxItem(sharedDb, {
          idempotencyKey: `tab_race_item_${i}`,
          userId: "user_tabs",
          entityType: "progress",
          entityId: `math|numbers|Topic ${i}`,
          operation: "UPSERT",
          createdAt: new Date(Date.now() - (6 - i) * 1000).toISOString(),
          payload: { topic_key: `math|numbers|Topic ${i}` },
        });
      }

      const deliveredKeys = [];
      const transport = {
        async deliver(item) {
          await new Promise((r) => setTimeout(r, 12));
          deliveredKeys.push(item.idempotency_key);
        },
      };

      const tab1 = new OutboxWorker({
        database: sharedDb,
        transport,
        getActiveUserIdFn: () => "user_tabs",
        workerId: "worker_tab_1",
        useWebLocks: false,
        leaseDurationMs: 30_000,
      });

      const tab2 = new OutboxWorker({
        database: sharedDb,
        transport,
        getActiveUserIdFn: () => "user_tabs",
        workerId: "worker_tab_2",
        useWebLocks: false,
        leaseDurationMs: 30_000,
      });

      const [res1, res2] = await Promise.all([
        tab1.flushForUser("user_tabs"),
        tab2.flushForUser("user_tabs"),
      ]);

      expect(res1.delivered + res2.delivered).toBe(5);
      expect(deliveredKeys).toHaveLength(5);
      expect(new Set(deliveredKeys).size).toBe(5); // Zero duplicate deliveries!
      expect(sharedDb.sync_outbox.rows).toHaveLength(0);
    });

    it("skips active IN_FLIGHT leases, reclaims expired crashed-tab leases, and fences slow workers", async () => {
      const sharedDb = createTransactionalPhase3Db();
      let nowMs = Date.parse("2026-11-29T10:00:00.000Z");

      // Simulate Tab 1 crashed mid-flight leaving item IN_FLIGHT with 30s lease
      await sharedDb.sync_outbox.put({
        idempotency_key: "crashed_item_1",
        user_id: "user_crash_tab",
        entity_type: "progress",
        entity_id: "math|numbers|Crashed",
        operation: "UPSERT",
        payload: { topic_key: "math|numbers|Crashed" },
        status: OUTBOX_STATUS.IN_FLIGHT,
        claimed_by: "worker_dead_tab",
        lease_expires_at: new Date(nowMs + 30_000).toISOString(),
        attempt_count: 0,
        next_attempt_at: new Date(nowMs - 5_000).toISOString(),
        created_at: new Date(nowMs - 5_000).toISOString(),
      });

      const delivered = [];
      const tab2 = new OutboxWorker({
        database: sharedDb,
        getActiveUserIdFn: () => "user_crash_tab",
        nowFn: () => nowMs,
        workerId: "worker_tab_2",
        useWebLocks: false,
        leaseDurationMs: 30_000,
        transport: {
          async deliver(item) {
            delivered.push(item.idempotency_key);
          },
        },
      });

      // Before lease expires (t + 10s): Tab 2 MUST NOT steal the active lease
      nowMs += 10_000;
      const beforeExpiry = await tab2.flushForUser("user_crash_tab");
      expect(beforeExpiry.delivered).toBe(0);
      expect(delivered).toHaveLength(0);
      expect(sharedDb.sync_outbox.rows[0].claimed_by).toBe("worker_dead_tab");

      // After lease expires (t + 35s): Tab 2 reclaims and delivers cleanly
      nowMs += 25_000;
      const afterExpiry = await tab2.flushForUser("user_crash_tab");
      expect(afterExpiry.delivered).toBe(1);
      expect(delivered).toEqual(["crashed_item_1"]);
      expect(sharedDb.sync_outbox.rows).toHaveLength(0);

      // Slow-worker fencing: if Tab 1's lease is superseded by Tab 2, Tab 1's _finalizeClaimedItem is a no-op
      const fencedId = await sharedDb.sync_outbox.put({
        idempotency_key: "fenced_item_1",
        user_id: "user_crash_tab",
        entity_type: "progress",
        entity_id: "math|numbers|Fenced",
        operation: "UPSERT",
        payload: {},
        status: OUTBOX_STATUS.IN_FLIGHT,
        claimed_by: "worker_tab_2",
        lease_expires_at: new Date(nowMs + 30_000).toISOString(),
        created_at: new Date(nowMs).toISOString(),
      });

      const staleTab1 = new OutboxWorker({
        database: sharedDb,
        workerId: "worker_stale_tab_1",
        useWebLocks: false,
      });

      let clobbered = false;
      const finalized = await staleTab1._finalizeClaimedItem(fencedId, async () => {
        clobbered = true;
      });
      expect(finalized).toBe(false);
      expect(clobbered).toBe(false);
      expect(sharedDb.sync_outbox.rows[0].claimed_by).toBe("worker_tab_2");
    });
  });

  // ==========================================================================
  // CONDITION D — All 7 Remote Mistake Repair Event-Ordering Transitions
  // ==========================================================================
  describe("Condition D: Remote Mistake Repair Event-Ordering & Out-of-Order Recovery", () => {
    it("verifies all 7 repair transitions, out-of-order VERIFY_REPAIR retry, clock-skew guard, and skill-mismatch quarantine", async () => {
      const uid = "user_repair_order";
      const sim = createPhase3bRemoteRpcSimulator(uid);
      const transport = new SupabaseOutboxTransport(sim.supabaseClient);
      const localDb = createTransactionalPhase3Db();

      let nowMs = Date.parse("2026-11-29T10:00:00.000Z");
      const worker = new OutboxWorker({
        database: localDb,
        transport,
        getActiveUserIdFn: () => uid,
        nowFn: () => nowMs,
        baseBackoffMs: 1000,
        useWebLocks: false,
      });

      const topicKey = "math|numbers|Order of Operations";
      const remoteKey = `${uid}::${topicKey}::0`;

      // (7a) OUT-OF-ORDER: VERIFY_REPAIR arrives BEFORE UPSERT_DIAGNOSED!
      await enqueueOutboxItem(localDb, {
        idempotencyKey: "ooo_verify_first",
        userId: uid,
        entityType: "mistake",
        entityId: `${topicKey}#0`,
        operation: "VERIFY_REPAIR",
        createdAt: "2026-11-29T09:59:00.000Z",
        payload: {
          topic_key: topicKey,
          question_index: 0,
          transition_mode: "provisional",
          retest_submission_id: "sub_ret_prov_1",
          verified_skill_id: "math-numbers-bodmas",
          repair_question_id: "q_rep_1",
          retest_question_id: "q_ret_1",
          verification_result: { isPassed: true },
          original_submission_id: "sub_fail_1",
          verified_at: "2026-11-29T09:59:00.000Z",
        },
      });

      const firstPass = await worker.flushForUser(uid);
      // MUST retry (NOT silently delete and NOT dead-letter!)
      expect(firstPass.delivered).toBe(0);
      expect(firstPass.retried).toBe(1);
      expect(firstPass.deadLettered).toBe(0);
      expect(localDb.sync_outbox.rows).toHaveLength(1);
      expect(localDb.sync_outbox.rows[0].status).toBe(OUTBOX_STATUS.PENDING);
      expect(localDb.sync_outbox.rows[0].last_error).toContain("MISTAKE_NOT_YET_SYNCED");

      // (1) New diagnosed failure arrives -> NEEDS_ATTENTION
      await enqueueOutboxItem(localDb, {
        idempotencyKey: "diag_fail_1",
        userId: uid,
        entityType: "mistake",
        entityId: `${topicKey}#0`,
        operation: "UPSERT_DIAGNOSED",
        createdAt: "2026-11-29T09:58:00.000Z",
        payload: {
          topic_key: topicKey,
          question_index: 0,
          subject_id: "math",
          chapter_key: "numbers",
          topic_title: "Order of Operations",
          submission_id: "sub_fail_1",
          skill_id: "math-numbers-bodmas",
          evidence_ids: ["ev_1"],
          diagnosis_category: "procedural_error",
          diagnosis: { status: "diagnosed" },
          event_at: "2026-11-29T09:58:00.000Z",
        },
      });

      // Advance clock past backoff (2s) and flush: diagnosis lands first, then retried verification transitions to PROVISIONALLY_FIXED!
      nowMs += 2000;
      const secondPass = await worker.flushForUser(uid);
      expect(secondPass.delivered).toBe(2);
      expect(sim.remoteMistakes.get(remoteKey).status).toBe("PROVISIONALLY_FIXED");
      expect(sim.remoteMistakes.get(remoteKey).resolved).toBe(false);
      expect(sim.remoteMistakes.get(remoteKey).submission_id).toBe("sub_fail_1");

      // (4) New failure after provisional repair -> reopens NEEDS_ATTENTION preserving original submission_id
      const reopenAfterProv = await transport.deliver({
        user_id: uid,
        entity_type: "mistake",
        operation: "UPSERT_DIAGNOSED",
        payload: {
          topic_key: topicKey,
          question_index: 0,
          subject_id: "math",
          chapter_key: "numbers",
          topic_title: "Order of Operations",
          submission_id: "sub_fail_2",
          skill_id: "math-numbers-bodmas",
          evidence_ids: ["ev_2"],
          event_at: "2026-11-29T10:02:00.000Z",
        },
      });
      expect(reopenAfterProv.lifecycle_status).toBe("NEEDS_ATTENTION");
      expect(sim.remoteMistakes.get(remoteKey).submission_id).toBe("sub_fail_1");
      expect(sim.remoteMistakes.get(remoteKey).last_submission_id).toBe("sub_fail_2");
      expect(sim.remoteMistakes.get(remoteKey).attempt_count).toBe(2);

      // (7b) Delayed older verification referencing sub_fail_1 arriving AFTER sub_fail_2 EVEN WITH CLOCK SKEW (future timestamp!)
      const staleClockSkew = await transport.deliver({
        user_id: uid,
        entity_type: "mistake",
        operation: "VERIFY_REPAIR",
        payload: {
          topic_key: topicKey,
          question_index: 0,
          transition_mode: "provisional",
          retest_submission_id: "sub_ret_stale_skew",
          verified_skill_id: "math-numbers-bodmas",
          original_submission_id: "sub_fail_1",
          verified_at: "2026-11-29T12:00:00.000Z", // Future clock skew!
        },
      });
      expect(staleClockSkew.status).toBe("STALE_VERIFICATION_IGNORED");
      expect(sim.remoteMistakes.get(remoteKey).status).toBe("NEEDS_ATTENTION");

      // (2 & 3) Valid provisional -> confirmed for sub_fail_2
      const prov2 = await transport.deliver({
        user_id: uid,
        entity_type: "mistake",
        operation: "VERIFY_REPAIR",
        payload: {
          topic_key: topicKey,
          question_index: 0,
          transition_mode: "provisional",
          retest_submission_id: "sub_ret_prov_2",
          verified_skill_id: "math-numbers-bodmas",
          original_submission_id: "sub_fail_2",
          verified_at: "2026-11-29T10:03:00.000Z",
        },
      });
      expect(prov2.lifecycle_status).toBe("PROVISIONALLY_FIXED");

      const conf2 = await transport.deliver({
        user_id: uid,
        entity_type: "mistake",
        operation: "VERIFY_REPAIR",
        payload: {
          topic_key: topicKey,
          question_index: 0,
          transition_mode: "confirmed",
          retest_submission_id: "sub_ret_conf_2",
          verified_skill_id: "math-numbers-bodmas",
          original_submission_id: "sub_fail_2",
          verified_at: "2026-11-29T10:04:00.000Z",
        },
      });
      expect(conf2.lifecycle_status).toBe("CONFIRMED_FIXED");
      expect(sim.remoteMistakes.get(remoteKey).resolved).toBe(true);

      // (6) Duplicate verification delivery -> DUPLICATE_OK
      const dupVerify = await transport.deliver({
        user_id: uid,
        entity_type: "mistake",
        operation: "VERIFY_REPAIR",
        payload: {
          topic_key: topicKey,
          question_index: 0,
          transition_mode: "confirmed",
          retest_submission_id: "sub_ret_conf_2",
          verified_skill_id: "math-numbers-bodmas",
          original_submission_id: "sub_fail_2",
          verified_at: "2026-11-29T10:04:00.000Z",
        },
      });
      expect(dupVerify.status).toBe("DUPLICATE_OK");

      // (7c) Delayed provisional arriving after confirmed in same cycle -> ALREADY_CONFIRMED (no regression!)
      const noRegress = await transport.deliver({
        user_id: uid,
        entity_type: "mistake",
        operation: "VERIFY_REPAIR",
        payload: {
          topic_key: topicKey,
          question_index: 0,
          transition_mode: "provisional",
          retest_submission_id: "sub_ret_late_prov",
          verified_skill_id: "math-numbers-bodmas",
          original_submission_id: "sub_fail_2",
          verified_at: "2026-11-29T10:05:00.000Z",
        },
      });
      expect(noRegress.status).toBe("ALREADY_CONFIRMED");
      expect(sim.remoteMistakes.get(remoteKey).status).toBe("CONFIRMED_FIXED");

      // (5) New failure after CONFIRMED_FIXED -> legitimately reopens NEEDS_ATTENTION
      const reopenAfterConf = await transport.deliver({
        user_id: uid,
        entity_type: "mistake",
        operation: "UPSERT_DIAGNOSED",
        payload: {
          topic_key: topicKey,
          question_index: 0,
          subject_id: "math",
          chapter_key: "numbers",
          topic_title: "Order of Operations",
          submission_id: "sub_fail_3",
          skill_id: "math-numbers-bodmas",
          evidence_ids: ["ev_3"],
          event_at: "2026-11-29T10:10:00.000Z",
        },
      });
      expect(reopenAfterConf.lifecycle_status).toBe("NEEDS_ATTENTION");
      expect(sim.remoteMistakes.get(remoteKey).resolved).toBe(false);
      expect(sim.remoteMistakes.get(remoteKey).attempt_count).toBe(3);
      expect(sim.remoteMistakes.get(remoteKey).submission_id).toBe("sub_fail_1");
      expect(sim.remoteMistakes.get(remoteKey).last_submission_id).toBe("sub_fail_3");

      // (7d) Wrong skill + historical skill-less row -> permanent conflict quarantined without blocking
      sim.seedHistoricalRow({
        user_id: uid,
        topic_key: "math|numbers|Legacy Skillless",
        question_index: 0,
        skill_id: null,
      });

      await enqueueOutboxItem(localDb, {
        idempotencyKey: "bad_skill_mismatch",
        userId: uid,
        entityType: "mistake",
        entityId: `${topicKey}#0`,
        operation: "VERIFY_REPAIR",
        createdAt: "2026-11-29T10:11:00.000Z",
        payload: {
          topic_key: topicKey,
          question_index: 0,
          transition_mode: "provisional",
          retest_submission_id: "sub_wrong_skill",
          verified_skill_id: "physics-mechanics-speed",
          original_submission_id: "sub_fail_3",
          verified_at: "2026-11-29T10:11:00.000Z",
        },
      });

      await enqueueOutboxItem(localDb, {
        idempotencyKey: "bad_historical_skillless",
        userId: uid,
        entityType: "mistake",
        entityId: "math|numbers|Legacy Skillless#0",
        operation: "VERIFY_REPAIR",
        createdAt: "2026-11-29T10:11:01.000Z",
        payload: {
          topic_key: "math|numbers|Legacy Skillless",
          question_index: 0,
          transition_mode: "confirmed",
          retest_submission_id: "sub_legacy_try",
          verified_skill_id: "math-numbers-bodmas",
          verified_at: "2026-11-29T10:11:01.000Z",
        },
      });

      nowMs = Date.parse("2026-11-29T10:12:00.000Z");
      const conflictRes = await worker.flushForUser(uid);
      expect(conflictRes.deadLettered).toBe(2);
      const reasons = localDb.quarantined_sync_items.rows.map((r) => r.reason);
      expect(reasons).toEqual(
        expect.arrayContaining(["REPAIR_SKILL_MISMATCH", "MISSING_DIAGNOSED_SKILL"])
      );
    });
  });

  // ==========================================================================
  // CONDITION E — Topic-Key Stability & Curriculum Collision Audit
  // ==========================================================================
  describe("Condition E: Curriculum Topic-Key Collision Audit & Canonical ID Forward-Compat", () => {
    it("produces ZERO collisions across all 2,494 bundled curriculum subtopics and supports canonicalTopicId", () => {
      const curriculum = JSON.parse(
        fs.readFileSync(
          path.join(REPO_ROOT, "frontend", "src", "data", "curriculum.json"),
          "utf-8"
        )
      );

      const seen = new Map();
      const collisions = [];
      let totalSubtopics = 0;

      for (const subject of curriculum) {
        const sid = subject.id;
        for (const chapter of subject.chapters || []) {
          const cid = chapter.id || chapter.chapter_key || chapter.title;
          for (const topic of chapter.topics || []) {
            const leaves =
              typeof topic === "object" && Array.isArray(topic.subtopics) && topic.subtopics.length > 0
                ? topic.subtopics
                : [typeof topic === "string" ? topic : topic.title || topic.name];

            for (const leaf of leaves) {
              const title = typeof leaf === "string" ? leaf : leaf.title || leaf.name;
              const key = buildTopicKey(sid, cid, title);
              totalSubtopics++;
              if (seen.has(key)) {
                collisions.push({ key, first: seen.get(key), second: { sid, cid, title } });
              } else {
                seen.set(key, { sid, cid, title });
              }
            }
          }
        }
      }

      expect(totalSubtopics).toBe(2494);
      expect(seen.size).toBe(2494);
      expect(collisions).toEqual([]);

      // Forward-compatibility: explicit canonicalTopicId overrides title-based key
      expect(
        buildTopicKey("math", "numbers", "Renamed Topic Title", {
          canonicalTopicId: "cbc_math_num_001",
        })
      ).toBe("cbc_math_num_001");
    });
  });

  // ==========================================================================
  // CONDITION F — Telemetry Partial Batch Failure & Local Achievements Store
  // ==========================================================================
  describe("Condition F: Telemetry Partial-Batch Acknowledgment, Retry & Local Achievements", () => {
    let originalLocalStorage;
    let storeMap;

    beforeEach(() => {
      originalLocalStorage = globalThis.localStorage;
      storeMap = new Map();
      globalThis.localStorage = {
        getItem: (k) => (storeMap.has(k) ? storeMap.get(k) : null),
        setItem: (k, v) => storeMap.set(k, String(v)),
        removeItem: (k) => storeMap.delete(k),
        clear: () => storeMap.clear(),
      };
    });

    afterEach(() => {
      globalThis.localStorage = originalLocalStorage;
    });

    it("removes ONLY explicitly acknowledgedIds on partial batch failure, preserves metadata on 503, and drains idempotently on retry", async () => {
      const uid = "user_telemetry_partial";
      const seededEvents = Array.from({ length: 250 }, (_, idx) => ({
        id: `evt_${idx + 1}`,
        client_event_id: `evt_${idx + 1}`,
        user_id: uid,
        subject_id: "math",
        chapter_id: "numbers",
        topic: "BODMAS",
        event_type: "question_answered",
        metadata: {
          topicName: "BODMAS",
          cognitiveLevel: idx % 2 === 0 ? "application" : "recall",
          seq: idx + 1,
        },
        created_at: new Date(Date.parse("2026-11-29T09:00:00.000Z") + idx * 1000).toISOString(),
      }));

      saveQueuedEvents(uid, seededEvents);
      expect(getQueuedEvents(uid)).toHaveLength(250);

      const getSessionFn = () => ({ user: { id: uid }, access_token: "tok_test" });

      // Run 1: Chunk 1 (100) full ack; Chunk 2 (100) partial ack (only 60 acked, 40 failed) -> stops before Chunk 3
      let callNum = 0;
      const run1Payloads = [];
      const res1 = await triggerSync(uid, {
        getSessionFn,
        fetchFn: async (_url, opts) => {
          callNum++;
          const body = JSON.parse(opts.body);
          run1Payloads.push(body.events);
          expect(body.events.length).toBeLessThanOrEqual(100);
          if (callNum === 1) {
            return {
              ok: true,
              status: 200,
              json: async () => ({
                inserted: 100,
                acknowledgedIds: body.events.map((e) => e.client_event_id),
                rejectedIds: [],
                failedChunks: 0,
              }),
            };
          }
          return {
            ok: true,
            status: 200,
            json: async () => ({
              inserted: 60,
              acknowledgedIds: body.events.slice(0, 60).map((e) => e.client_event_id),
              rejectedIds: [],
              failedChunks: 1,
            }),
          };
        },
      });

      expect(callNum).toBe(2); // Stopped cleanly after partial failure on chunk 2
      expect(res1.syncedCount).toBe(160);
      expect(res1.remainingCount).toBe(90);

      const afterRun1 = getQueuedEvents(uid);
      expect(afterRun1).toHaveLength(90);
      expect(afterRun1[0].client_event_id).toBe("evt_161");
      expect(afterRun1[0].metadata.cognitiveLevel).toBe("application");

      // Run 2: Server returns 503 -> ZERO events lost, all 90 stay queued
      const res2 = await triggerSync(uid, {
        getSessionFn,
        fetchFn: async () => ({
          ok: false,
          status: 503,
          json: async () => ({ error: "Telemetry persistence temporarily unavailable", acknowledgedIds: [] }),
        }),
      });
      expect(res2.syncedCount).toBe(0);
      expect(res2.remainingCount).toBe(90);

      // Run 3: Retry succeeds -> all 90 sent with intact client_event_id & metadata, queue empties
      let finalSent = [];
      const res3 = await triggerSync(uid, {
        getSessionFn,
        fetchFn: async (_url, opts) => {
          const body = JSON.parse(opts.body);
          finalSent = body.events;
          return {
            ok: true,
            status: 200,
            json: async () => ({
              inserted: body.events.length,
              acknowledgedIds: body.events.map((e) => e.client_event_id),
              rejectedIds: [],
              failedChunks: 0,
            }),
          };
        },
      });

      expect(res3.syncedCount).toBe(90);
      expect(res3.remainingCount).toBe(0);
      expect(finalSent).toHaveLength(90);
      expect(finalSent[0].client_event_id).toBe("evt_161");
      expect(finalSent[0].metadata).toEqual({
        topicName: "BODMAS",
        cognitiveLevel: "application",
        seq: 161,
      });
    });

    it("verifies backend /api/learning-events contract and dbRecovery coverage for user_achievements & quarantined_sync_items", () => {
      const backendApp = fs.readFileSync(path.join(REPO_ROOT, "backend", "app.js"), "utf-8");
      expect(backendApp).toContain("acknowledgedIds");
      expect(backendApp).toContain("rejectedIds");
      expect(backendApp).toContain("failedChunks");
      expect(backendApp).toContain("res.status(503).json");
      expect(backendApp).toContain("metadata: evt.metadata");

      // dbRecovery protects both new Phase 3C stores
      expect(CRITICAL_USER_STORES).toContain("user_achievements");
      expect(CRITICAL_USER_STORES).toContain("quarantined_sync_items");
    });
  });
});
