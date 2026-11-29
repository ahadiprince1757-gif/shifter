/**
 * Tixar Phase 2B.3 — Single Mistake Creation Authority Test Suite
 *
 * Proves:
 * 1. One incorrect diagnosed submission creates exactly one mistake.
 * 2. Reprocessing the same submissionId does not create another mistake or re-sync.
 * 3. Correct submissions create zero mistakes (and zero repair plans).
 * 4. Inconclusive submissions create zero unsupported diagnosed mistakes.
 * 5. Mistake records retain submissionId, canonical diagnosis, evidenceIds, and skillId.
 * 6. Online API delivery works when online.
 * 7. Offline persistence works and enqueues in pending_mistake_sync.
 * 8. Remote API failure does not erase the locally saved mistake (falls back to pending_mistake_sync).
 * 9. Historical mistake records remain readable and compatible with lifecycle updates.
 * 10. useSessionLoop.js no longer performs a duplicate mistakeRepo.saveMistake() call.
 */

import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { SubmitAnswerUseCase } from "../application/use-cases/SubmitAnswer.js";
import { MistakeRepository } from "../infrastructure/repositories/MistakeRepository.js";
import { diagnosticEngine } from "../domain/diagnostics/index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function createInMemoryMistakeDb(initialMistakes = []) {
  let nextId = initialMistakes.length + 1;
  const rows = initialMistakes.map((m, idx) => ({ id: m.id ?? idx + 1, ...m }));
  const pendingSync = [];

  return {
    rows,
    pendingSync,
    user_mistakes: {
      where: (index) => ({
        equals: (val) => ({
          first: async () => {
            if (index === "[user_id+topic_id+question_index]") {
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
            return null;
          },
          toArray: async () => {
            if (index === "[user_id+topic_id]") {
              const [uid, tid] = val;
              return rows.filter(
                (r) => r.user_id === uid && String(r.topic_id) === String(tid)
              );
            }
            return [];
          },
        }),
      }),
      add: async (record) => {
        const id = nextId++;
        rows.push({ id, ...record });
        return id;
      },
      update: async (id, patch) => {
        const target = rows.find((r) => r.id === id);
        if (target) Object.assign(target, patch);
        return target ? 1 : 0;
      },
    },
    pending_mistake_sync: {
      add: async (entry) => {
        pendingSync.push(entry);
        return pendingSync.length;
      },
    },
  };
}

function createMockAttemptRepo() {
  return {
    saveAttemptLocally: async (sub) => sub,
    recordCompletedAttempt: async () => {},
    markAttemptFailed: async () => {},
  };
}

const BODMAS_Q = {
  id: "q_bodmas_1",
  q: "Solve: 6 + 2 × 3",
  ans: "12",
  steps: ["Step 1: 2 × 3 = 6", "Step 2: 6 + 6 = 12"],
  why: "Multiplication precedes addition.",
  skillId: "math-numbers-bodmas",
  subject: "math",
};

describe("Phase 2B.3: Single Mistake Creation Authority", () => {
  it("1 & 5 & 6. One diagnosed wrong submission creates exactly one mistake with submissionId, skillId, evidenceIds, and online API delivery", async () => {
    const mockDb = createInMemoryMistakeDb();
    const apiCalls = [];
    const mistakeRepo = new MistakeRepository(mockDb, {
      apiSaveMistake: async (payload) => {
        apiCalls.push(payload);
        return true;
      },
      networkService: { isOnline: true },
    });

    const useCase = new SubmitAnswerUseCase(createMockAttemptRepo(), mistakeRepo, diagnosticEngine);

    const res = await useCase.execute({
      submissionId: "sub_unique_1",
      answer: "13",
      work: "6+2*3\n6+6\n=13",
      question: BODMAS_Q,
      userId: "user_1",
      topicId: "Order of Operations",
      subjectId: "math",
      chapterId: "numbers",
      qIdx: 0,
    });

    expect(mockDb.rows.length).toBe(1);
    const saved = mockDb.rows[0];
    expect(saved.submission_id).toBe("sub_unique_1");
    expect(saved.last_submission_id).toBe("sub_unique_1");
    expect(saved.skill_id).toBe("math-numbers-bodmas");
    expect(saved.evidence_ids.length).toBeGreaterThan(0);
    expect(saved.diagnosis?.state).toBe("DIAGNOSED");
    expect(saved.resolved).toBe(false);
    expect(saved.status).toBe("NEEDS_ATTENTION");
    expect(apiCalls.length).toBe(1);
    expect(apiCalls[0].topicTitle).toBe("Order of Operations");
    expect(mockDb.pendingSync.length).toBe(0);
    expect(res.submissionId).toBe("sub_unique_1");
  });

  it("2. Reprocessing the same submissionId is idempotent (zero duplicate rows, zero extra attempts, zero duplicate API calls)", async () => {
    const mockDb = createInMemoryMistakeDb();
    const apiCalls = [];
    const mistakeRepo = new MistakeRepository(mockDb, {
      apiSaveMistake: async (payload) => {
        apiCalls.push(payload);
        return true;
      },
      networkService: { isOnline: true },
    });

    const useCase = new SubmitAnswerUseCase(createMockAttemptRepo(), mistakeRepo, diagnosticEngine);

    const params = {
      submissionId: "sub_retry_42",
      answer: "13",
      work: "6+2*3\n6+6\n=13",
      question: BODMAS_Q,
      userId: "user_1",
      topicId: "Order of Operations",
      subjectId: "math",
      chapterId: "numbers",
      qIdx: 0,
    };

    await useCase.execute(params);
    await useCase.execute(params);

    expect(mockDb.rows.length).toBe(1);
    expect(mockDb.rows[0].attempt_count).toBe(1);
    expect(apiCalls.length).toBe(1);
  });

  it("3. Correct submissions create zero mistakes and zero repair plans", async () => {
    const mockDb = createInMemoryMistakeDb();
    const mistakeRepo = new MistakeRepository(mockDb, {
      apiSaveMistake: async () => true,
      networkService: { isOnline: true },
    });

    const useCase = new SubmitAnswerUseCase(createMockAttemptRepo(), mistakeRepo, diagnosticEngine);

    const res = await useCase.execute({
      answer: "12",
      work: "6+2*3\n6+6\n=12",
      question: BODMAS_Q,
      userId: "user_1",
      topicId: "Order of Operations",
      subjectId: "math",
      chapterId: "numbers",
      qIdx: 0,
    });

    expect(res.isCorrect).toBe(true);
    expect(res.repairPlan).toBeNull();
    expect(mockDb.rows.length).toBe(0);
  });

  it("4. Inconclusive submissions (bare guess without working) create zero unsupported diagnosed mistakes", async () => {
    const mockDb = createInMemoryMistakeDb();
    const mistakeRepo = new MistakeRepository(mockDb, {
      apiSaveMistake: async () => true,
      networkService: { isOnline: true },
    });

    const useCase = new SubmitAnswerUseCase(createMockAttemptRepo(), mistakeRepo, diagnosticEngine);

    const res = await useCase.execute({
      answer: "21",
      work: "",
      question: {
        id: "q_bare",
        q: "Calculate 8 + 9",
        ans: "17",
        skillId: "math-arithmetic-core",
      },
      userId: "user_1",
      topicId: "Arithmetic",
      subjectId: "math",
      chapterId: "numbers",
      qIdx: 2,
    });

    expect(res.diagnosis.state).toBe("INCONCLUSIVE");
    expect(mockDb.rows.length).toBe(0);
  });

  it("7. Offline submission persists locally and enqueues in pending_mistake_sync", async () => {
    const mockDb = createInMemoryMistakeDb();
    let apiCalled = false;
    const mistakeRepo = new MistakeRepository(mockDb, {
      apiSaveMistake: async () => {
        apiCalled = true;
        return true;
      },
      networkService: { isOnline: false },
    });

    const useCase = new SubmitAnswerUseCase(createMockAttemptRepo(), mistakeRepo, diagnosticEngine);

    await useCase.execute({
      submissionId: "sub_offline_1",
      answer: "13",
      work: "6+2*3\n6+6\n=13",
      question: BODMAS_Q,
      userId: "user_1",
      topicId: "Order of Operations",
      subjectId: "math",
      chapterId: "numbers",
      qIdx: 0,
    });

    expect(apiCalled).toBe(false);
    expect(mockDb.rows.length).toBe(1);
    expect(mockDb.pendingSync.length).toBe(1);
    expect(mockDb.pendingSync[0].op).toBe("save");
  });

  it("8. Remote API failure does not erase the locally saved mistake and enqueues retry", async () => {
    const mockDb = createInMemoryMistakeDb();
    const mistakeRepo = new MistakeRepository(mockDb, {
      apiSaveMistake: async () => {
        throw new Error("503 Service Unavailable");
      },
      networkService: { isOnline: true },
    });

    const useCase = new SubmitAnswerUseCase(createMockAttemptRepo(), mistakeRepo, diagnosticEngine);

    await useCase.execute({
      submissionId: "sub_remote_fail",
      answer: "13",
      work: "6+2*3\n6+6\n=13",
      question: BODMAS_Q,
      userId: "user_1",
      topicId: "Order of Operations",
      subjectId: "math",
      chapterId: "numbers",
      qIdx: 0,
    });

    expect(mockDb.rows.length).toBe(1);
    expect(mockDb.rows[0].submission_id).toBe("sub_remote_fail");
    expect(mockDb.pendingSync.length).toBe(1);
  });

  it("9. Historical mistake records remain readable, updatable, and resolvable", async () => {
    const mockDb = createInMemoryMistakeDb([
      {
        id: 1,
        user_id: "user_1",
        topic_id: "Order of Operations",
        subject_id: "math",
        chapter_id: "numbers",
        question_index: 0,
        question_text: "Solve: 6 + 2 × 3",
        correct_answer: "12",
        solution: "12",
        resolved: false,
        attempt_count: 1,
      },
    ]);

    const mistakeRepo = new MistakeRepository(mockDb, {
      apiSaveMistake: async () => true,
      networkService: { isOnline: true },
    });

    const before = await mistakeRepo.getMistakesByTopic("user_1", "Order of Operations");
    expect(before.length).toBe(1);

    await mistakeRepo.resolveMistake({
      userId: "user_1",
      topicId: "Order of Operations",
      questionIndex: 0,
    });

    expect(mockDb.rows[0].resolved).toBe(true);
    expect(mockDb.rows[0].status).toBe("CONFIRMED_FIXED");
  });

  it("10. useSessionLoop.js delegates mistake persistence to SubmitAnswerUseCase and repair verification to VerifyRepairUseCase", () => {
    const loopPath = path.resolve(__dirname, "../hooks/useSessionLoop.js");
    const source = fs.readFileSync(loopPath, "utf8");

    expect(source).not.toMatch(/mistakeRepo\s*\.\s*saveMistake/);
    expect(source).not.toMatch(/mistakeRepo\s*\.\s*markProvisionallyFixed/);
    expect(source).toMatch(/submitAnswerUseCase\.execute/);
    expect(source).toMatch(/verifyRepairUseCase\.execute/);
  });
});
