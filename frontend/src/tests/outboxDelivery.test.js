/**
 * Phase 3C — User-Scoped Outbox, Safe Legacy Queue Migration & Option A Delivery Test Suite
 *
 * Verifies all Phase 3C requirements and Safeguards A–D:
 *  1. Deterministic `buildTopicKey` / `parseTopicKey` normalization.
 *  2. Strict user isolation in `sync_outbox` across account switches & mid-flush user switches.
 *  3. Safeguard B: Legacy `pending_mistake_sync` & `change_log` migration NEVER guesses owner;
 *     unowned/ambiguous/skill-less rows are quarantined verbatim; unambiguously owned canonical
 *     rows migrate under their verified owner (never the currently logged-in user).
 *  4. End-to-end SubmitAnswer -> MistakeRepository -> VerifyRepair (provisional & confirmed) ->
 *     OutboxWorker -> SupabaseOutboxTransport preserves all 11 provenance fields.
 *  5. Safeguard C: `ATTEMPT_PAYLOAD_CONFLICT` is immediately quarantined to DEAD_LETTER without
 *     blocking healthy subsequent items; `DUPLICATE_OK` resolves cleanly.
 *  6. Transient failures use bounded exponential backoff, never block healthy items (zero
 *     poison-pill stall), and transition to DEAD_LETTER + quarantine after `maxRetries`.
 *  7. Auth errors (`UNAUTHENTICATED` / `401`) pause flush without burning retries or dead-lettering.
 *  8. Unauthenticated / guest mutations stay local and never enqueue into `sync_outbox`.
 *  9. `hasPendingWork()` detects pending `sync_outbox` items even when `change_log` is empty
 *     (eliminating `syncEngine.syncAll()` staleness bypass).
 * 10. Option A transport upserts `progress`, `spaced_review`, `user_note`, and `achievement`
 *     using deterministic `topic_key` and canonical `onConflict` keys.
 * 11. Separate telemetry delivery (`analytics.js`) chunks > 100 events into `<= 100` batches.
 * 12. `useSessionLoop.js` removes duplicate unqueued `recordQuestionAttempt` and routes quiz
 *     progress through `progressRepo.saveProgress`.
 */

import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { buildTopicKey, parseTopicKey } from "../infrastructure/persistence/topicKey.js";
import {
  OutboxWorker,
  OUTBOX_STATUS,
  enqueueOutboxItem,
} from "../infrastructure/sync/OutboxWorker.js";
import { SupabaseOutboxTransport } from "../infrastructure/sync/SupabaseOutboxTransport.js";
import { AttemptRepository } from "../infrastructure/repositories/AttemptRepository.js";
import { MistakeRepository } from "../infrastructure/repositories/MistakeRepository.js";
import { SubmitAnswerUseCase } from "../application/use-cases/SubmitAnswer.js";
import { VerifyRepairUseCase } from "../application/use-cases/VerifyRepair.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// ── In-memory Dexie-compatible full store mock ──────────────────────────────
function createInMemoryPhase3Db({
  user_mistakes = [],
  pending_mistake_sync = [],
  change_log = [],
  user_progress = [],
  sync_outbox = [],
} = {}) {
  const makeAutoTable = (seed = [], uniqueKeyField = null) => {
    const rows = seed.map((r, i) => ({ id: r.id ?? i + 1, ...r }));
    let nextId = rows.reduce((m, r) => Math.max(m, Number(r.id) || 0), 0) + 1;

    return {
      rows,
      async toArray() {
        return rows.map((r) => ({ ...r }));
      },
      async count() {
        return rows.length;
      },
      async get(id) {
        return rows.find((r) => r.id === id) || null;
      },
      async add(record) {
        const id = nextId++;
        rows.push({ id, ...record });
        return id;
      },
      async put(record) {
        if (uniqueKeyField && record[uniqueKeyField] != null) {
          const idx = rows.findIndex((r) => r[uniqueKeyField] === record[uniqueKeyField]);
          if (idx >= 0) {
            rows[idx] = { ...rows[idx], ...record, id: rows[idx].id };
            return rows[idx].id;
          }
        }
        if (record.id != null) {
          const idx = rows.findIndex((r) => r.id === record.id);
          if (idx >= 0) {
            rows[idx] = { ...rows[idx], ...record };
            return rows[idx].id;
          }
        }
        const id = record.id ?? nextId++;
        rows.push({ id, ...record });
        return id;
      },
      async update(id, patch) {
        const idx = rows.findIndex((r) => r.id === id);
        if (idx >= 0) {
          rows[idx] = { ...rows[idx], ...patch };
          return 1;
        }
        return 0;
      },
      async delete(id) {
        const idx = rows.findIndex((r) => r.id === id);
        if (idx >= 0) rows.splice(idx, 1);
      },
      where(field) {
        return {
          equals(val) {
            return {
              async first() {
                if (field === "[user_id+topic_id+question_index]") {
                  const [uid, tid, qIdx] = val;
                  return (
                    rows.find(
                      (r) =>
                        r.user_id === uid &&
                        String(r.topic_id) === String(tid) &&
                        Number(r.question_index) === Number(qIdx)
                    ) || null
                  );
                }
                return rows.find((r) => r[field] === val) || null;
              },
              async toArray() {
                return rows.filter((r) => r[field] === val);
              },
              async modify(updates) {
                for (let i = 0; i < rows.length; i++) {
                  if (rows[i][field] === val) {
                    rows[i] = { ...rows[i], ...updates };
                  }
                }
              },
            };
          },
        };
      },
    };
  };

  const db = {
    local_attempts: makeAutoTable([], "submission_id"),
    user_mistakes: makeAutoTable(user_mistakes),
    sync_outbox: makeAutoTable(sync_outbox, "idempotency_key"),
    quarantined_sync_items: makeAutoTable([]),
    pending_mistake_sync: makeAutoTable(pending_mistake_sync),
    change_log: makeAutoTable(change_log),
    user_progress: makeAutoTable(user_progress),
    async transaction(_mode, _tables, fn) {
      return await fn();
    },
  };

  return db;
}

const BODMAS_Q = {
  id: "q_bodmas_orig",
  q: "Solve: 6 + 2 × 3",
  ans: "12",
  subject: "math",
  chapter: "numbers",
  topic: "Order of Operations",
  skillId: "math-numbers-bodmas",
};

const BODMAS_RETEST = {
  id: "q_bodmas_retest",
  q: "Solve: 4 + 3 × 2",
  ans: "10",
  subject: "math",
  chapter: "numbers",
  topic: "Order of Operations",
  skillId: "math-numbers-bodmas",
};

describe("Phase 3C — User-Scoped Outbox, Safe Legacy Queue Migration & Option A Delivery", () => {
  it("1. buildTopicKey & parseTopicKey produce deterministic canonical keys without double-prefixing", () => {
    expect(buildTopicKey("Math", "Numbers", "Number  Systems ")).toBe("math|numbers|Number Systems");
    expect(buildTopicKey("math", "numbers", "math|numbers|Number Systems")).toBe("math|numbers|Number Systems");
    expect(buildTopicKey("math", "numbers", "")).toBe("");
    expect(parseTopicKey("physics|kinematics|Average Speed")).toEqual({
      subjectId: "physics",
      chapterKey: "kinematics",
      topicTitle: "Average Speed",
    });
  });

  it("2. Strict user isolation: User B login never flushes User A's offline outbox items; mid-flush switch halts", async () => {
    const mockDb = createInMemoryPhase3Db();
    await enqueueOutboxItem(mockDb, {
      idempotencyKey: "op_user_a_1",
      userId: "user_A",
      entityType: "progress",
      entityId: "math|numbers|BODMAS",
      operation: "UPSERT",
      payload: { topic_key: "math|numbers|BODMAS" },
    });
    await enqueueOutboxItem(mockDb, {
      idempotencyKey: "op_user_b_1",
      userId: "user_B",
      entityType: "progress",
      entityId: "physics|motion|Speed",
      operation: "UPSERT",
      payload: { topic_key: "physics|motion|Speed" },
    });
    await enqueueOutboxItem(mockDb, {
      idempotencyKey: "op_user_b_2",
      userId: "user_B",
      entityType: "progress",
      entityId: "physics|motion|Velocity",
      operation: "UPSERT",
      payload: { topic_key: "physics|motion|Velocity" },
    });

    const delivered = [];
    let currentUser = "user_B";

    const worker = new OutboxWorker({
      database: mockDb,
      getActiveUserIdFn: () => currentUser,
      transport: {
        async deliver(item) {
          delivered.push({ user: item.user_id, key: item.idempotency_key });
          // Simulate user switching away mid-flush after User B's first item
          if (item.idempotency_key === "op_user_b_1") {
            currentUser = "user_C";
          }
        },
      },
    });

    const res = await worker.flushForUser("user_B");
    expect(res.delivered).toBe(1);
    expect(res.pausedForAuth).toBe(true);
    expect(delivered).toEqual([{ user: "user_B", key: "op_user_b_1" }]);

    // User A's item and User B's second item remain safely untouched in sync_outbox
    const remainingKeys = mockDb.sync_outbox.rows.map((r) => r.idempotency_key);
    expect(remainingKeys).toContain("op_user_a_1");
    expect(remainingKeys).toContain("op_user_b_2");
  });

  it("3. Safeguard B: Legacy pending_mistake_sync & change_log migration never guesses owner and quarantines unowned/ambiguous/skill-less rows", async () => {
    const mockDb = createInMemoryPhase3Db({
      user_mistakes: [
        // Unambiguous canonical mistake owned by User A
        {
          id: 1,
          user_id: "user_A",
          topic_id: "Order of Operations",
          subject_id: "math",
          chapter_id: "numbers",
          question_index: 0,
          question_text: "Solve: 6 + 2 × 3",
          skill_id: "math-numbers-bodmas",
          submission_id: "sub_legacy_a1",
          last_submission_id: "sub_legacy_a1",
          evidence_ids: ["ev_1"],
          diagnosis_category: "procedural_error",
          diagnosis: { state: "DIAGNOSED", skill: { id: "math-numbers-bodmas" } },
        },
        // Ambiguous mistake matching BOTH User A and User B
        {
          id: 2,
          user_id: "user_A",
          topic_id: "Fractions",
          subject_id: "math",
          chapter_id: "numbers",
          question_index: 1,
          question_text: "Add 1/2 + 1/3",
          skill_id: "math-numbers-fractions",
        },
        {
          id: 3,
          user_id: "user_B",
          topic_id: "Fractions",
          subject_id: "math",
          chapter_id: "numbers",
          question_index: 1,
          question_text: "Add 1/2 + 1/3",
          skill_id: "math-numbers-fractions",
        },
        // Single-owner legacy mistake lacking canonical skill_id
        {
          id: 4,
          user_id: "user_A",
          topic_id: "Old Topic",
          subject_id: "math",
          chapter_id: "numbers",
          question_index: 2,
          question_text: "Old Q",
        },
      ],
      pending_mistake_sync: [
        // 3a. No local owner match -> MUST quarantine (UNVERIFIED_OWNER), NEVER assign to current user!
        {
          id: 101,
          op: "save",
          payload: { sid: "bio", cid: "cells", topicTitle: "Ghost Topic", questionIndex: 9 },
          created_at: "2026-11-28T10:00:00.000Z",
        },
        // 3b. Matches 2 distinct users -> MUST quarantine (AMBIGUOUS_OWNER)
        {
          id: 102,
          op: "save",
          payload: { sid: "math", cid: "numbers", topicTitle: "Fractions", questionIndex: 1, questionText: "Add 1/2 + 1/3" },
          created_at: "2026-11-28T10:01:00.000Z",
        },
        // 3c. Matches User A only, but lacks canonical skill_id -> MUST quarantine (LEGACY_MISSING_PROVENANCE)
        {
          id: 103,
          op: "save",
          payload: { sid: "math", cid: "numbers", topicTitle: "Old Topic", questionIndex: 2, questionText: "Old Q" },
          created_at: "2026-11-28T10:02:00.000Z",
        },
        // 3d. Unambiguously owned by User A with canonical skill_id -> migrates under user_A (NOT user_B!)
        {
          id: 104,
          op: "save",
          payload: { sid: "math", cid: "numbers", topicTitle: "Order of Operations", questionIndex: 0, questionText: "Solve: 6 + 2 × 3" },
          created_at: "2026-11-28T10:03:00.000Z",
        },
      ],
      change_log: [
        // 3e-1. Unowned progress change -> quarantined
        {
          id: 201,
          type: "progress_update",
          entity_id: "missing_entity",
          payload: { sid: "math", cid: "numbers", topicId: "Integers" },
          timestamp: Date.now(),
          synced: false,
        },
        // 3e-2. Verified owner progress change -> migrated under user_A
        {
          id: 202,
          type: "progress_update",
          entity_id: "user_A_Integers",
          payload: { userId: "user_A", sid: "math", cid: "numbers", topicId: "Integers", completed: true, score: 90, mastered: false },
          timestamp: Date.now(),
          synced: false,
        },
      ],
    });

    // Suppose User B is currently signed in when migration runs!
    const worker = new OutboxWorker({
      database: mockDb,
      getActiveUserIdFn: () => "user_B",
      transport: { async deliver() {} },
    });

    const summary = await worker.migrateLegacyQueues();
    expect(summary.migratedMistakes).toBe(1);
    expect(summary.migratedProgress).toBe(1);
    expect(summary.quarantined).toBe(4); // 3a + 3b + 3c + 3e-1

    // Zero items assigned to User B!
    expect(mockDb.sync_outbox.rows.every((r) => r.user_id === "user_A")).toBe(true);
    expect(mockDb.sync_outbox.rows.length).toBe(2);

    // Check migrated mistake carries full provenance & canonical topic_key
    const migratedMistake = mockDb.sync_outbox.rows.find((r) => r.entity_type === "mistake");
    expect(migratedMistake.payload.skill_id).toBe("math-numbers-bodmas");
    expect(migratedMistake.payload.submission_id).toBe("sub_legacy_a1");
    expect(migratedMistake.payload.topic_key).toBe("math|numbers|Order of Operations");

    // Check all quarantined items preserved their exact original payloads
    const reasons = mockDb.quarantined_sync_items.rows.map((q) => q.reason);
    expect(reasons).toEqual([
      "UNVERIFIED_OWNER",
      "AMBIGUOUS_OWNER",
      "LEGACY_MISSING_PROVENANCE",
      "UNVERIFIED_OWNER",
    ]);
    expect(mockDb.quarantined_sync_items.rows[0].original_payload.payload.topicTitle).toBe("Ghost Topic");
    expect(mockDb.pending_mistake_sync.rows.length).toBe(0);
  });

  it("4. End-to-end SubmitAnswer -> MistakeRepository -> VerifyRepair (provisional & confirmed) -> OutboxWorker -> SupabaseOutboxTransport preserves all 11 provenance fields", async () => {
    const mockDb = createInMemoryPhase3Db();
    const attemptRepo = new AttemptRepository(mockDb);
    const mistakeRepo = new MistakeRepository(mockDb); // Uses canonical sync_outbox!
    const submitUseCase = new SubmitAnswerUseCase(attemptRepo, mistakeRepo);
    const verifyUseCase = new VerifyRepairUseCase(mistakeRepo);

    // 1. Diagnosed failure
    const failRes = await submitUseCase.execute({
      submissionId: "sub_e2e_fail_1",
      answer: "13",
      work: "6+2*3\n6+6\n=13",
      question: BODMAS_Q,
      userId: "student_e2e",
      topicId: "Order of Operations",
      subjectId: "math",
      chapterId: "numbers",
      qIdx: 0,
    });

    // 2. Provisional verification
    await verifyUseCase.execute({
      repairPlan: failRes.repairPlan,
      retestQuestion: BODMAS_RETEST,
      originalDiagnosis: failRes.diagnosis,
      studentAnswer: "10",
      userId: "student_e2e",
      topicId: "Order of Operations",
      originalQuestionIndex: 0,
      retestSubmissionId: "sub_e2e_retest_prov",
      transitionMode: "provisional",
    });

    // 3. Confirmed verification
    await verifyUseCase.execute({
      repairPlan: failRes.repairPlan,
      retestQuestion: BODMAS_RETEST,
      originalDiagnosis: failRes.diagnosis,
      studentAnswer: "10",
      userId: "student_e2e",
      topicId: "Order of Operations",
      originalQuestionIndex: 0,
      retestSubmissionId: "sub_e2e_retest_conf",
      transitionMode: "confirmed",
    });

    // Expect 4 outbox entries: 1 attempt + 1 diagnosed mistake + 1 provisional verify + 1 confirmed verify
    expect(mockDb.sync_outbox.rows.length).toBe(4);

    // Dispatch all 4 through real SupabaseOutboxTransport into mock Supabase client
    const rpcCalls = [];
    const mockSupabase = {
      async rpc(fnName, params) {
        rpcCalls.push({ fnName, params });
        return { data: { status: "OK" }, error: null };
      },
    };
    const transport = new SupabaseOutboxTransport(mockSupabase);
    const worker = new OutboxWorker({
      database: mockDb,
      transport,
      getActiveUserIdFn: () => "student_e2e",
    });

    const flushRes = await worker.flushForUser("student_e2e");
    expect(flushRes.delivered).toBe(4);
    expect(flushRes.deadLettered).toBe(0);
    expect(mockDb.sync_outbox.rows.length).toBe(0);

    // Verify exact Option A RPC calls & all 11 provenance fields transmitted
    const attemptRpc = rpcCalls.find((c) => c.fnName === "record_immutable_attempt");
    const mistakeRpc = rpcCalls.find((c) => c.fnName === "upsert_diagnosed_mistake");
    const verifyRpcs = rpcCalls.filter((c) => c.fnName === "apply_verified_mistake_transition");

    expect(attemptRpc.params.p_submission_id).toBe("sub_e2e_fail_1");
    expect(attemptRpc.params.p_user_work).toBe("6+2*3\n6+6\n=13");
    expect(attemptRpc.params.p_topic_key).toBe("math|numbers|Order of Operations");

    expect(mistakeRpc.params.p_submission_id).toBe("sub_e2e_fail_1");
    expect(mistakeRpc.params.p_skill_id).toBe("math-numbers-bodmas");
    expect(mistakeRpc.params.p_diagnosis?.state).toBe("DIAGNOSED");
    expect(mistakeRpc.params.p_evidence_ids.length).toBeGreaterThan(0);
    expect(mistakeRpc.params.p_diagnosis_category).toBeTruthy();
    expect(mistakeRpc.params.p_topic_key).toBe("math|numbers|Order of Operations");

    expect(verifyRpcs.length).toBe(2);
    expect(verifyRpcs[0].params.p_transition_mode).toBe("provisional");
    expect(verifyRpcs[0].params.p_verified_skill_id).toBe("math-numbers-bodmas");
    expect(verifyRpcs[0].params.p_retest_submission_id).toBe("sub_e2e_retest_prov");
    expect(verifyRpcs[0].params.p_repair_question_id).toBe("q_bodmas_orig");
    expect(verifyRpcs[0].params.p_retest_question_id).toBe("q_bodmas_retest");
    expect(verifyRpcs[0].params.p_verification_result.isPassed).toBe(true);

    expect(verifyRpcs[1].params.p_transition_mode).toBe("confirmed");
    expect(verifyRpcs[1].params.p_retest_submission_id).toBe("sub_e2e_retest_conf");
  });

  it("5. Safeguard C: ATTEMPT_PAYLOAD_CONFLICT quarantines immediately without blocking healthy subsequent items; DUPLICATE_OK succeeds", async () => {
    const mockDb = createInMemoryPhase3Db();
    await enqueueOutboxItem(mockDb, {
      idempotencyKey: "attempt_conflict_1",
      userId: "user_1",
      entityType: "attempt",
      entityId: "sub_conflict",
      operation: "CREATE",
      payload: { submission_id: "sub_conflict", user_answer: "tampered" },
      createdAt: "2026-11-28T10:00:00.000Z",
    });
    await enqueueOutboxItem(mockDb, {
      idempotencyKey: "attempt_dup_ok",
      userId: "user_1",
      entityType: "attempt",
      entityId: "sub_dup",
      operation: "CREATE",
      payload: { submission_id: "sub_dup", user_answer: "12" },
      createdAt: "2026-11-28T10:00:01.000Z",
    });

    const mockSupabase = {
      async rpc(_fn, params) {
        if (params.p_submission_id === "sub_conflict") {
          return {
            data: null,
            error: {
              code: "P0001",
              message: 'ATTEMPT_PAYLOAD_CONFLICT: submission_id "sub_conflict" already exists with a different payload',
            },
          };
        }
        return { data: { status: "DUPLICATE_OK" }, error: null };
      },
    };

    const worker = new OutboxWorker({
      database: mockDb,
      transport: new SupabaseOutboxTransport(mockSupabase),
      getActiveUserIdFn: () => "user_1",
    });

    const res = await worker.flushForUser("user_1");
    expect(res.deadLettered).toBe(1);
    expect(res.delivered).toBe(1); // Healthy item behind conflict STILL delivered!

    expect(mockDb.quarantined_sync_items.rows.length).toBe(1);
    expect(mockDb.quarantined_sync_items.rows[0].reason).toBe("ATTEMPT_PAYLOAD_CONFLICT");
    expect(mockDb.sync_outbox.rows[0].status).toBe(OUTBOX_STATUS.DEAD_LETTER);
  });

  it("6. Transient errors use exponential backoff, never block healthy items, and quarantine to DEAD_LETTER after maxRetries", async () => {
    const mockDb = createInMemoryPhase3Db();
    let nowMs = Date.parse("2026-11-29T12:00:00.000Z");

    await enqueueOutboxItem(mockDb, {
      idempotencyKey: "flaky_item",
      userId: "user_1",
      entityType: "progress",
      entityId: "t1",
      operation: "UPSERT",
      payload: { topic_key: "math|numbers|Flaky" },
      createdAt: new Date(nowMs - 2000).toISOString(),
    });
    await enqueueOutboxItem(mockDb, {
      idempotencyKey: "healthy_item",
      userId: "user_1",
      entityType: "progress",
      entityId: "t2",
      operation: "UPSERT",
      payload: { topic_key: "math|numbers|Healthy" },
      createdAt: new Date(nowMs - 1000).toISOString(),
    });

    const worker = new OutboxWorker({
      database: mockDb,
      getActiveUserIdFn: () => "user_1",
      nowFn: () => nowMs,
      baseBackoffMs: 1000,
      maxRetries: 3,
      transport: {
        async deliver(item) {
          if (item.idempotency_key === "flaky_item") {
            throw new Error("503 Service Unavailable");
          }
        },
      },
    });

    // Attempt 1: flaky fails (backoff 1000ms), healthy STILL delivers (zero poison-pill!)
    const r1 = await worker.flushForUser("user_1");
    expect(r1.retried).toBe(1);
    expect(r1.delivered).toBe(1);
    expect(mockDb.sync_outbox.rows[0].attempt_count).toBe(1);
    expect(Date.parse(mockDb.sync_outbox.rows[0].next_attempt_at)).toBe(nowMs + 1000);

    // Too early (only +500ms) -> skipped by backoff
    nowMs += 500;
    const rEarly = await worker.flushForUser("user_1");
    expect(rEarly.retried).toBe(0);

    // Attempt 2 (+500ms -> backoff 2000ms)
    nowMs += 500;
    const r2 = await worker.flushForUser("user_1");
    expect(r2.retried).toBe(1);
    expect(mockDb.sync_outbox.rows[0].attempt_count).toBe(2);
    expect(Date.parse(mockDb.sync_outbox.rows[0].next_attempt_at)).toBe(nowMs + 2000);

    // Attempt 3 (+2000ms -> reaches maxRetries=3 -> DEAD_LETTER + quarantined)
    nowMs += 2000;
    const r3 = await worker.flushForUser("user_1");
    expect(r3.deadLettered).toBe(1);
    expect(mockDb.sync_outbox.rows[0].status).toBe(OUTBOX_STATUS.DEAD_LETTER);
    expect(mockDb.quarantined_sync_items.rows.length).toBe(1);
    expect(mockDb.quarantined_sync_items.rows[0].reason).toBe("MAX_RETRIES_EXCEEDED");
  });

  it("7. Auth failure (401 / UNAUTHENTICATED) pauses flush cleanly without burning retries or dead-lettering", async () => {
    const mockDb = createInMemoryPhase3Db();
    await enqueueOutboxItem(mockDb, {
      idempotencyKey: "auth_pause_item",
      userId: "user_1",
      entityType: "progress",
      entityId: "t1",
      operation: "UPSERT",
      payload: { topic_key: "math|numbers|T1" },
    });

    const worker = new OutboxWorker({
      database: mockDb,
      getActiveUserIdFn: () => "user_1",
      transport: {
        async deliver() {
          const err = new Error("UNAUTHENTICATED: JWT expired");
          err.status = 401;
          throw err;
        },
      },
    });

    const res = await worker.flushForUser("user_1");
    expect(res.pausedForAuth).toBe(true);
    expect(res.deadLettered).toBe(0);
    expect(mockDb.sync_outbox.rows[0].status).toBe(OUTBOX_STATUS.PENDING);
    expect(mockDb.sync_outbox.rows[0].attempt_count).toBe(0);
  });

  it("8. Guest / anonymous mutations stay local and never enqueue into sync_outbox", async () => {
    const mockDb = createInMemoryPhase3Db();
    const attemptRepo = new AttemptRepository(mockDb);
    const mistakeRepo = new MistakeRepository(mockDb);
    const submitUseCase = new SubmitAnswerUseCase(attemptRepo, mistakeRepo);

    await submitUseCase.execute({
      submissionId: "sub_guest_1",
      answer: "13",
      work: "6+2*3\n6+6\n=13",
      question: BODMAS_Q,
      userId: "anonymous",
      topicId: "Order of Operations",
      subjectId: "math",
      chapterId: "numbers",
      qIdx: 0,
    });

    expect(mockDb.local_attempts.rows.length).toBe(1);
    expect(mockDb.user_mistakes.rows.length).toBe(1);
    expect(mockDb.sync_outbox.rows.length).toBe(0);
  });

  it("9. hasPendingWork detects pending sync_outbox work even when change_log is empty (P0-4 staleness guard fix)", async () => {
    const mockDb = createInMemoryPhase3Db();
    const worker = new OutboxWorker({
      database: mockDb,
      getActiveUserIdFn: () => "user_1",
    });

    expect(await worker.hasPendingWork("user_1")).toBe(false);

    await enqueueOutboxItem(mockDb, {
      idempotencyKey: "pending_mistake_1",
      userId: "user_1",
      entityType: "mistake",
      entityId: "math|numbers|BODMAS#0",
      operation: "UPSERT_DIAGNOSED",
      payload: {},
    });

    expect(mockDb.change_log.rows.length).toBe(0);
    expect(await worker.hasPendingWork("user_1")).toBe(true);
    expect(await worker.hasPendingWork("user_2")).toBe(false);
  });

  it("10. Option A transport upserts progress, spaced_review, user_note, and achievement with canonical conflict keys", async () => {
    const upserts = [];
    const mockSupabase = {
      from(table) {
        return {
          async upsert(row, opts) {
            upserts.push({ table, row, opts });
            return { error: null };
          },
        };
      },
    };
    const transport = new SupabaseOutboxTransport(mockSupabase);

    await transport.deliver({
      user_id: "u1",
      entity_type: "progress",
      operation: "UPSERT",
      payload: { topic_key: "math|numbers|BODMAS", topic_title: "BODMAS", completed: true, mastered: true, score: 100 },
    });
    await transport.deliver({
      user_id: "u1",
      entity_type: "spaced_review",
      operation: "UPSERT",
      payload: { topic_key: "math|numbers|BODMAS", next_review_at: "2026-12-01T00:00:00Z", interval_days: 3 },
    });
    await transport.deliver({
      user_id: "u1",
      entity_type: "user_note",
      operation: "UPSERT",
      payload: { topic_key: "math|numbers|BODMAS", note_text: "Multiply before add" },
    });
    await transport.deliver({
      user_id: "u1",
      entity_type: "achievement",
      operation: "UPSERT",
      payload: { achievement_name: "Mastered: BODMAS" },
    });

    expect(upserts.map((u) => [u.table, u.opts.onConflict])).toEqual([
      ["progress", "user_id,topic_key"],
      ["spaced_reviews", "user_id,topic_key"],
      ["user_notes", "user_id,topic_key"],
      ["achievements", "user_id,achievement_name"],
    ]);
  });

  it("11. Separate telemetry pipeline (analytics.js & backend/app.js) chunks <= 100 events and preserves idempotency + metadata", () => {
    const analyticsSrc = fs.readFileSync(path.resolve(__dirname, "../utils/analytics.js"), "utf8");
    const backendSrc = fs.readFileSync(path.resolve(__dirname, "../../../backend/app.js"), "utf8");

    expect(analyticsSrc).toMatch(/MAX_TELEMETRY_BATCH_SIZE\s*=\s*100/);
    expect(analyticsSrc).toMatch(/safeEvents\.slice\(i,\s*i\s*\+\s*MAX_TELEMETRY_BATCH_SIZE\)/);

    expect(backendSrc).not.toMatch(/UPSERT_FALLBACK_TO_INSERT/);
    expect(backendSrc).toMatch(/onConflict:\s*["']user_id,client_event_id["']/);
    expect(backendSrc).toMatch(/metadata:\s*evt\.metadata/);
  });

  it("12. useSessionLoop removes duplicate unqueued recordQuestionAttempt and routes progress through progressRepo", () => {
    const loopSrc = fs.readFileSync(path.resolve(__dirname, "../hooks/useSessionLoop.js"), "utf8");
    const syncSrc = fs.readFileSync(path.resolve(__dirname, "../sync/syncEngine.js"), "utf8");

    expect(loopSrc).not.toMatch(/recordQuestionAttempt/);
    expect(loopSrc).toMatch(/progressRepo[\s\S]*saveProgress/);
    expect(loopSrc).toMatch(/verifyRepairUseCase\.execute/);
    expect(syncSrc).toMatch(/outboxWorker\.hasPendingWork/);
    expect(syncSrc).toMatch(/outboxWorker\.migrateLegacyQueues/);
    expect(syncSrc).toMatch(/outboxWorker\.flushForUser/);
  });
});
