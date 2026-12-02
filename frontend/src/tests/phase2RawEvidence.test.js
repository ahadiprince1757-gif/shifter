import { describe, it, expect } from "vitest";
import { AttemptRepository } from "../infrastructure/repositories/AttemptRepository.js";
import { createSubmissionEntity } from "../domain/contracts/SubmissionEntity.js";
import { AUTHORITY_STATUS } from "../domain/contracts/AuthorityContract.js";
import { OutboxWorker } from "../infrastructure/sync/OutboxWorker.js";
import { SupabaseOutboxTransport } from "../infrastructure/sync/SupabaseOutboxTransport.js";
import { recordQuestionAttempt } from "../services/attemptService.js";
import { logLearningEvent } from "../services/learningEvents.js";

function createInMemoryAttemptDb() {
  const local_attempts = [];
  const sync_outbox = [];
  let nextOutboxId = 1;

  const makeWhere = (rows, field) => ({
    equals(val) {
      return {
        async first() {
          return rows.find((r) => r[field] === val) || null;
        },
        async toArray() {
          return rows.filter((r) => r[field] === val).map((r) => ({ ...r }));
        },
        async modify(updates) {
          let count = 0;
          for (const r of rows) {
            if (r[field] === val) {
              Object.assign(r, updates);
              count++;
            }
          }
          return count;
        },
      };
    },
  });

  return {
    local_attempts: {
      rows: local_attempts,
      async put(record) {
        const idx = local_attempts.findIndex((r) => r.submission_id === record.submission_id);
        if (idx >= 0) local_attempts[idx] = { ...record };
        else local_attempts.push({ ...record });
      },
      where(field) {
        return makeWhere(local_attempts, field);
      },
    },
    sync_outbox: {
      rows: sync_outbox,
      async toArray() {
        return sync_outbox.map((r) => ({ ...r }));
      },
      async get(id) {
        return sync_outbox.find((r) => r.id === id) || null;
      },
      async put(record) {
        const idx = sync_outbox.findIndex((r) => r.idempotency_key === record.idempotency_key);
        if (idx >= 0) {
          sync_outbox[idx] = { ...sync_outbox[idx], ...record };
          return sync_outbox[idx].id;
        }
        const id = nextOutboxId++;
        sync_outbox.push({ id, ...record });
        return id;
      },
      async update(id, updates) {
        const row = sync_outbox.find((r) => r.id === id);
        if (row) Object.assign(row, updates);
      },
      async delete(id) {
        const idx = sync_outbox.findIndex((r) => r.id === id);
        if (idx >= 0) sync_outbox.splice(idx, 1);
      },
      where(field) {
        return makeWhere(sync_outbox, field);
      },
    },
    async transaction(_mode, _stores, fn) {
      return await fn();
    },
  };
}

describe("Phase 2 — Raw Evidence & Server Attempt Authority", () => {
  it("persists PROVISIONAL_CLIENT attempt locally and reconciles SERVER_OVERRIDDEN on sync", async () => {
    const db = createInMemoryAttemptDb();
    const repo = new AttemptRepository(db);

    const sub = createSubmissionEntity({
      submissionId: "sub_phase2_1",
      userId: "user_1",
      questionId: "0",
      topicId: "Order of Operations",
      subjectId: "math",
      chapterId: "ch1",
      answer: "13",
      work: "6+2*3=13",
    });

    await repo.saveAttemptLocally(sub);
    expect(db.local_attempts.rows[0].authority_status).toBe(AUTHORITY_STATUS.PROVISIONAL_CLIENT);
    expect(db.local_attempts.rows[0].schema_version).toBe("1.0.0");

    const { outboxRecord } = await repo.recordCompletedAttempt(
      sub.submissionId,
      { isCorrect: true, score: 100, userWork: "6+2*3=13", studentAnswer: "13" },
      { status: "correct", skill: { id: "bodmas" } },
      {
        userId: "user_1",
        questionId: "0",
        subjectId: "math",
        chapterId: "ch1",
        topicId: "Order of Operations",
      }
    );

    expect(outboxRecord.payload.authority_status).toBe(AUTHORITY_STATUS.PROVISIONAL_CLIENT);
    expect(outboxRecord.payload.client_is_correct).toBe(true);
    expect(outboxRecord.payload.client_score).toBe(100);
    expect(outboxRecord.payload.user_answer).toBe("13");
    expect(outboxRecord.payload.user_work).toBe("6+2*3=13");

    const transport = new SupabaseOutboxTransport(null, {
      submitAttemptAuthority: async (payload) => ({
        status: "INSERTED",
        submission_id: payload.submission_id,
        authority_status: AUTHORITY_STATUS.SERVER_OVERRIDDEN,
        server_is_correct: false,
        server_score: 0,
      }),
    });

    const worker = new OutboxWorker({
      database: db,
      transport,
      getActiveUserIdFn: () => "user_1",
    });

    const res = await worker.flushForUser("user_1");
    expect(res).toEqual({
      delivered: 1,
      retried: 0,
      deadLettered: 0,
      skipped: 0,
      pausedForAuth: false,
    });
    expect(db.sync_outbox.rows.length).toBe(0);

    // Local attempt reconciled to server truth while preserving student's raw work
    expect(db.local_attempts.rows[0].authority_status).toBe(AUTHORITY_STATUS.SERVER_OVERRIDDEN);
    expect(db.local_attempts.rows[0].server_is_correct).toBe(false);
    expect(db.local_attempts.rows[0].server_score).toBe(0);
    expect(db.local_attempts.rows[0].is_correct).toBe(false);
    expect(db.local_attempts.rows[0].score).toBe(0);
    expect(db.local_attempts.rows[0].work).toBe("6+2*3=13");
  });

  it("blocks direct client question_attempts inserts and separates assessment events from learningEvents", async () => {
    const directRes = await recordQuestionAttempt({
      questionId: 1,
      isCorrect: true,
      score: 100,
    });
    expect(directRes).toBeNull();

    const rejectedAssessmentEvt = await logLearningEvent({
      eventType: "question_answered",
      subjectId: "math",
    });
    expect(rejectedAssessmentEvt).toBe(false);
  });
});
