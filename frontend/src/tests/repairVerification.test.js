/**
 * Phase 2C — Repair & Retest Skill Identity Verification Test Suite
 *
 * Enforces Tixar's Fundamental Invariant:
 *   Diagnosed Skill ≡ Repair Skill ≡ Retest Skill
 *
 * Covers all 12 Phase 2C required scenarios:
 *  1. Matching diagnosed, repair, and retest skill IDs succeed end-to-end.
 *  2. Mismatched repair skill is rejected with REPAIR_SKILL_MISMATCH.
 *  3. Mismatched retest skill is rejected with RETEST_SKILL_MISMATCH.
 *  4. Missing/generic diagnosed skill ID is rejected with MISSING_DIAGNOSED_SKILL (never defaults to unspecified-skill).
 *  5. Missing retest skill ID is rejected with MISSING_RETEST_SKILL (never falls back to broad topic).
 *  6. Incorrect retest answer with matching skill does NOT resolve the mistake.
 *  7. Correct answer to a different skill throws RETEST_SKILL_MISMATCH and does NOT resolve the mistake.
 *  8. Inconclusive diagnosis is rejected with INCONCLUSIVE_DIAGNOSIS_NO_REPAIR.
 *  9. Duplicate verification is deduplicated (no duplicate lifecycle transitions or remote calls).
 * 10. Historical mistake records remain readable and transition cleanly without crashing.
 * 11. Live session integration: useSessionLoop.js delegates to verifyRepairUseCase.execute (no direct markProvisionallyFixed)
 *     and end-to-end SubmitAnswer -> selectRepairIntervention -> SubmitAnswer(isRepairing) -> VerifyRepair succeeds cleanly.
 * 12. Original submission_id, diagnosis, skill_id, and evidence_ids remain unchanged after verification,
 *     while repair_question_id, retest_question_id, and verification_result are persisted.
 */

import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { SubmitAnswerUseCase } from "../application/use-cases/SubmitAnswer.js";
import { VerifyRepairUseCase } from "../application/use-cases/VerifyRepair.js";
import { MistakeRepository } from "../infrastructure/repositories/MistakeRepository.js";
import {
  canonicalSkillId,
  isValidCanonicalSkillId,
  validateRetestSkill,
  RETEST_SKILL_MISMATCH,
  REPAIR_SKILL_MISMATCH,
  MISSING_DIAGNOSED_SKILL,
  MISSING_RETEST_SKILL,
  INCONCLUSIVE_DIAGNOSIS_NO_REPAIR,
} from "../domain/contracts/RepairVerificationContract.js";
import {
  createRepairPlan,
  selectRepairIntervention,
} from "../utils/repairInterventionSelector.js";
import { createTestBackendAuthorityTransport } from "./helpers/backendAuthorityTransport.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// ── In-memory Dexie-compatible DB mock with update telemetry ─────────────────
function createInMemoryMistakeDb(initialRows = []) {
  const rows = initialRows.map((r, i) => ({ id: r.id ?? i + 1, ...r }));
  const pendingSync = [];
  let nextId = rows.reduce((max, r) => Math.max(max, r.id || 0), 0) + 1;
  let updateCount = 0;

  return {
    rows,
    pendingSync,
    getUpdateCount: () => updateCount,
    user_mistakes: {
      where(index) {
        return {
          equals(val) {
            return {
              async first() {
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
              async toArray() {
                if (index === "[user_id+topic_id]") {
                  const [uid, tid] = val;
                  return rows.filter(
                    (r) => r.user_id === uid && String(r.topic_id) === String(tid)
                  );
                }
                return [];
              },
            };
          },
        };
      },
      async add(record) {
        const id = nextId++;
        rows.push({ id, ...record });
        return id;
      },
      async update(id, patch) {
        const idx = rows.findIndex((r) => r.id === id);
        if (idx >= 0) {
          rows[idx] = { ...rows[idx], ...patch };
          updateCount++;
        }
        return 1;
      },
    },
    pending_mistake_sync: {
      async add(entry) {
        pendingSync.push({ id: pendingSync.length + 1, ...entry });
        return pendingSync.length;
      },
    },
  };
}

function createNoopAttemptRepo() {
  return {
    attempts: [],
    async saveAttemptLocally(sub) {
      this.attempts.push({ phase: "pre", ...sub });
      return sub;
    },
    async recordCompletedAttempt(submissionId, evaluation, diagnosis, meta) {
      this.attempts.push({ phase: "complete", submissionId, evaluation, diagnosis, meta });
    },
    async markAttemptFailed() {},
  };
}

const BODMAS_QUESTION = {
  id: "q_bodmas_orig",
  q: "Solve: 6 + 2 × 3",
  ans: "12",
  subject: "math",
  chapter: "numbers",
  topic: "Order of Operations",
  skillId: "math-numbers-bodmas",
  conceptId: "math_numbers_bodmas",
  steps: [
    "Step 1: Multiply 2 × 3 = 6.",
    "Step 2: Add 6 + 6 = 12.",
  ],
  why: "Multiplication must be performed before addition.",
};

const MATCHING_RETEST_QUESTION = {
  id: "q_bodmas_retest",
  q: "Solve: 4 + 3 × 2",
  ans: "10",
  subject: "math",
  chapter: "numbers",
  topic: "Order of Operations",
  skillId: "math_numbers_bodmas", // Underscore variant normalizes to math-numbers-bodmas
  conceptId: "math_numbers_bodmas",
};

const DIFFERENT_SKILL_SAME_TOPIC_QUESTION = {
  id: "q_fractions_retest",
  q: "Calculate: 1/2 + 1/4",
  ans: "3/4",
  subject: "math",
  chapter: "numbers",
  topic: "Order of Operations", // Intentionally same broad topic!
  skillId: "math-numbers-fractions",
  conceptId: "math_numbers_bodmas",
};

const MISSING_SKILL_SAME_TOPIC_QUESTION = {
  id: "q_no_skill",
  q: "Calculate: 5 + 2 × 4",
  ans: "13",
  subject: "math",
  chapter: "numbers",
  topic: "math-numbers-bodmas", // Topic matches skill string, but NO explicit skillId!
};

const PHYSICS_SPEED_QUESTION = {
  id: "q_phys_speed",
  q: "Calculate speed: 100 km in 2 h",
  ans: "50",
  subject: "physics",
  chapter: "kinematics",
  topic: "Speed and Velocity",
  skillId: "physics.mechanics.speed",
};

const submitUseCaseTransport = () =>
  createTestBackendAuthorityTransport((qKey) => {
    const map = {
      [BODMAS_QUESTION.id]: BODMAS_QUESTION,
      [MATCHING_RETEST_QUESTION.id]: MATCHING_RETEST_QUESTION,
      [DIFFERENT_SKILL_SAME_TOPIC_QUESTION.id]: DIFFERENT_SKILL_SAME_TOPIC_QUESTION,
      [MISSING_SKILL_SAME_TOPIC_QUESTION.id]: MISSING_SKILL_SAME_TOPIC_QUESTION,
      [PHYSICS_SPEED_QUESTION.id]: PHYSICS_SPEED_QUESTION,
    };
    return map[qKey] || BODMAS_QUESTION;
  });

describe("Phase 2C — Repair & Retest Skill Identity Verification", () => {
  it("1. Matching diagnosed, repair, and retest skill IDs succeed end-to-end", async () => {
    const mockDb = createInMemoryMistakeDb();
    const attemptRepo = createNoopAttemptRepo();
    const mistakeRepo = new MistakeRepository(mockDb, {
      apiSaveMistake: async () => true,
      apiResolveMistake: async () => true,
      networkService: { isOnline: true },
    });
    const submitUseCase = new SubmitAnswerUseCase(attemptRepo, mistakeRepo, submitUseCaseTransport());
    const verifyUseCase = new VerifyRepairUseCase(mistakeRepo);

    // Step 1: Student fails BODMAS with written working -> DIAGNOSED
    const failRes = await submitUseCase.execute({
      submissionId: "sub_orig_1",
      answer: "13",
      work: "6+2*3\n6+6\n=13",
      question: BODMAS_QUESTION,
      userId: "student_1",
      topicId: "Order of Operations",
      subjectId: "math",
      chapterId: "numbers",
      qIdx: 0,
    });

    expect(failRes.diagnosis.state).toBe("DIAGNOSED");
    expect(failRes.repairPlan.diagnosedSkillId).toBe("math-numbers-bodmas");
    expect(failRes.repairPlan.repairSkillId).toBe("math-numbers-bodmas");
    expect(failRes.repairPlan.canVerifyRepair).toBe(true);
    expect(mockDb.rows.length).toBe(1);
    expect(mockDb.rows[0].status).toBe("NEEDS_ATTENTION");

    // Step 2: Select repair probe from a mixed topic bank (must pick ONLY explicit matching skillId)
    const { probe } = selectRepairIntervention(failRes.repairPlan, [
      BODMAS_QUESTION,
      MISSING_SKILL_SAME_TOPIC_QUESTION,
      DIFFERENT_SKILL_SAME_TOPIC_QUESTION,
      MATCHING_RETEST_QUESTION,
    ]);

    expect(probe.id).toBe("q_bodmas_retest");
    expect(canonicalSkillId(probe.skillId)).toBe("math-numbers-bodmas");

    // Step 3: Verify retest in provisional mode (live immediate retest)
    const provisionalRes = await verifyUseCase.execute({
      repairPlan: failRes.repairPlan,
      retestQuestion: probe,
      originalDiagnosis: failRes.diagnosis,
      studentAnswer: "10",
      userId: "student_1",
      topicId: "Order of Operations",
      originalQuestionIndex: 0,
      retestSubmissionId: "sub_retest_1",
      transitionMode: "provisional",
    });

    expect(provisionalRes.isPassed).toBe(true);
    expect(provisionalRes.verification.diagnosedSkillId).toBe("math-numbers-bodmas");
    expect(provisionalRes.verification.repairSkillId).toBe("math-numbers-bodmas");
    expect(provisionalRes.verification.retestSkillId).toBe("math-numbers-bodmas");
    expect(provisionalRes.resolution.resolved).toBe(true);
    expect(provisionalRes.resolution.status).toBe("PROVISIONALLY_FIXED");
    expect(mockDb.rows[0].status).toBe("PROVISIONALLY_FIXED");
    expect(mockDb.rows[0].resolved).toBe(false);

    // Step 4: Verify spaced confirmation transitions to CONFIRMED_FIXED
    const confirmedRes = await verifyUseCase.execute({
      repairPlan: failRes.repairPlan,
      retestQuestion: probe,
      originalDiagnosis: failRes.diagnosis,
      studentAnswer: "10",
      userId: "student_1",
      topicId: "Order of Operations",
      originalQuestionIndex: 0,
      retestSubmissionId: "sub_retest_confirm_1",
      transitionMode: "confirmed",
    });

    expect(confirmedRes.isPassed).toBe(true);
    expect(confirmedRes.resolution.status).toBe("CONFIRMED_FIXED");
    expect(mockDb.rows[0].status).toBe("CONFIRMED_FIXED");
    expect(mockDb.rows[0].resolved).toBe(true);
  });

  it("2. Mismatched repair skill is rejected with REPAIR_SKILL_MISMATCH", async () => {
    const mockDb = createInMemoryMistakeDb([
      {
        user_id: "student_1",
        topic_id: "Order of Operations",
        question_index: 0,
        status: "NEEDS_ATTENTION",
        resolved: false,
        skill_id: "math-numbers-bodmas",
      },
    ]);
    const mistakeRepo = new MistakeRepository(mockDb);
    const verifyUseCase = new VerifyRepairUseCase(mistakeRepo);

    const mismatchedPlan = {
      diagnosedSkillId: "math-numbers-bodmas",
      repairSkillId: "math-numbers-fractions",
      originalQuestion: BODMAS_QUESTION,
      semanticSkill: { skillId: "math-numbers-fractions" },
    };

    // selectRepairIntervention rejects repair skill divergence
    expect(() => selectRepairIntervention(mismatchedPlan, [MATCHING_RETEST_QUESTION])).toThrowError(
      expect.objectContaining({ code: REPAIR_SKILL_MISMATCH })
    );

    // VerifyRepairUseCase rejects repair skill divergence
    await expect(
      verifyUseCase.execute({
        repairPlan: mismatchedPlan,
        retestQuestion: MATCHING_RETEST_QUESTION,
        studentAnswer: "10",
        userId: "student_1",
        topicId: "Order of Operations",
        originalQuestionIndex: 0,
      })
    ).rejects.toMatchObject({ code: REPAIR_SKILL_MISMATCH });

    // Also reject when originalDiagnosis.skill.id disagrees with repairPlan.skillId
    await expect(
      verifyUseCase.execute({
        repairPlan: { skillId: "math-numbers-fractions" },
        originalDiagnosis: { state: "DIAGNOSED", skill: { id: "math-numbers-bodmas" } },
        retestQuestion: MATCHING_RETEST_QUESTION,
        studentAnswer: "10",
        userId: "student_1",
        topicId: "Order of Operations",
        originalQuestionIndex: 0,
      })
    ).rejects.toMatchObject({ code: REPAIR_SKILL_MISMATCH });

    expect(mockDb.rows[0].status).toBe("NEEDS_ATTENTION");
    expect(mockDb.rows[0].resolved).toBe(false);
  });

  it("3. Mismatched retest skill throws RETEST_SKILL_MISMATCH", async () => {
    const mockDb = createInMemoryMistakeDb([
      {
        user_id: "student_1",
        topic_id: "Order of Operations",
        question_index: 0,
        status: "NEEDS_ATTENTION",
        resolved: false,
      },
    ]);
    const mistakeRepo = new MistakeRepository(mockDb);
    const verifyUseCase = new VerifyRepairUseCase(mistakeRepo);

    const plan = {
      diagnosedSkillId: "math-numbers-bodmas",
      repairSkillId: "math-numbers-bodmas",
    };

    expect(() => validateRetestSkill(DIFFERENT_SKILL_SAME_TOPIC_QUESTION, plan)).toThrowError(
      expect.objectContaining({ code: RETEST_SKILL_MISMATCH })
    );

    await expect(
      verifyUseCase.execute({
        repairPlan: plan,
        retestQuestion: DIFFERENT_SKILL_SAME_TOPIC_QUESTION,
        studentAnswer: "3/4",
        userId: "student_1",
        topicId: "Order of Operations",
        originalQuestionIndex: 0,
      })
    ).rejects.toMatchObject({ code: RETEST_SKILL_MISMATCH });

    expect(mockDb.rows[0].resolved).toBe(false);
  });

  it("4. Missing or generic diagnosed skill ID is rejected with MISSING_DIAGNOSED_SKILL without guessing", async () => {
    expect(canonicalSkillId(null)).toBe("");
    expect(canonicalSkillId("")).toBe("");
    expect(isValidCanonicalSkillId("general")).toBe(false);
    expect(isValidCanonicalSkillId("unspecified-skill")).toBe(false);
    expect(canonicalSkillId("physics.mechanics.speed")).toBe("physics-mechanics-speed");

    const verifyUseCase = new VerifyRepairUseCase(new MistakeRepository(createInMemoryMistakeDb()));

    for (const badSkill of [null, "", "general", "unspecified-skill", "unknown"]) {
      const badPlan = {
        diagnosedSkillId: badSkill,
        repairSkillId: badSkill,
        originalQuestion: { id: "q_x", q: "Solve x", ans: "2", topic: "Algebra" },
        semanticSkill: { skillId: badSkill, topicId: "Algebra" },
      };

      expect(() => selectRepairIntervention(badPlan, [])).toThrowError(
        expect.objectContaining({ code: MISSING_DIAGNOSED_SKILL })
      );

      await expect(
        verifyUseCase.execute({
          repairPlan: badPlan,
          retestQuestion: { id: "q_y", q: "Solve x", ans: "2" },
          studentAnswer: "2",
        })
      ).rejects.toMatchObject({ code: MISSING_DIAGNOSED_SKILL });
    }
  });

  it("5. Missing retest skill ID is rejected with MISSING_RETEST_SKILL (no broad topic fallback)", async () => {
    const mockDb = createInMemoryMistakeDb([
      {
        user_id: "student_1",
        topic_id: "Order of Operations",
        question_index: 0,
        status: "NEEDS_ATTENTION",
        resolved: false,
      },
    ]);
    const verifyUseCase = new VerifyRepairUseCase(new MistakeRepository(mockDb));

    const plan = {
      diagnosedSkillId: "math-numbers-bodmas",
      repairSkillId: "math-numbers-bodmas",
    };

    // Even though MISSING_SKILL_SAME_TOPIC_QUESTION.topic === "math-numbers-bodmas", it has NO explicit skillId
    await expect(
      verifyUseCase.execute({
        repairPlan: plan,
        retestQuestion: MISSING_SKILL_SAME_TOPIC_QUESTION,
        studentAnswer: "13",
        userId: "student_1",
        topicId: "Order of Operations",
        originalQuestionIndex: 0,
      })
    ).rejects.toMatchObject({ code: MISSING_RETEST_SKILL });

    expect(mockDb.rows[0].status).toBe("NEEDS_ATTENTION");
    expect(mockDb.rows[0].resolved).toBe(false);
  });

  it("6. Incorrect retest answer with matching skill does NOT resolve the mistake", async () => {
    const mockDb = createInMemoryMistakeDb([
      {
        user_id: "student_1",
        topic_id: "Order of Operations",
        question_index: 0,
        status: "NEEDS_ATTENTION",
        resolved: false,
        skill_id: "math-numbers-bodmas",
      },
    ]);
    const verifyUseCase = new VerifyRepairUseCase(new MistakeRepository(mockDb));

    const result = await verifyUseCase.execute({
      repairPlan: {
        diagnosedSkillId: "math-numbers-bodmas",
        repairSkillId: "math-numbers-bodmas",
        originalQuestion: BODMAS_QUESTION,
      },
      retestQuestion: MATCHING_RETEST_QUESTION,
      studentAnswer: "14", // Wrong: (4 + 3) * 2 instead of 4 + (3 * 2) = 10
      userId: "student_1",
      topicId: "Order of Operations",
      originalQuestionIndex: 0,
      retestSubmissionId: "sub_retest_wrong",
    });

    expect(result.isPassed).toBe(false);
    expect(result.verification.isPassed).toBe(false);
    expect(result.resolution.resolved).toBe(false);
    expect(mockDb.rows[0].status).toBe("NEEDS_ATTENTION");
    expect(mockDb.rows[0].resolved).toBe(false);
    expect(mockDb.getUpdateCount()).toBe(0);
  });

  it("7. Correct answer to a different skill throws RETEST_SKILL_MISMATCH and does NOT resolve the mistake", async () => {
    const mockDb = createInMemoryMistakeDb([
      {
        user_id: "student_1",
        topic_id: "Order of Operations",
        question_index: 0,
        status: "NEEDS_ATTENTION",
        resolved: false,
        skill_id: "math-numbers-bodmas",
      },
    ]);
    const verifyUseCase = new VerifyRepairUseCase(new MistakeRepository(mockDb));

    await expect(
      verifyUseCase.execute({
        repairPlan: {
          diagnosedSkillId: "math-numbers-bodmas",
          repairSkillId: "math-numbers-bodmas",
        },
        retestQuestion: PHYSICS_SPEED_QUESTION,
        studentAnswer: "50", // Exact correct answer for physics speed, wrong skill!
        userId: "student_1",
        topicId: "Order of Operations",
        originalQuestionIndex: 0,
      })
    ).rejects.toMatchObject({ code: RETEST_SKILL_MISMATCH });

    expect(mockDb.rows[0].status).toBe("NEEDS_ATTENTION");
    expect(mockDb.rows[0].resolved).toBe(false);
    expect(mockDb.getUpdateCount()).toBe(0);
  });

  it("8. Inconclusive diagnosis is rejected with INCONCLUSIVE_DIAGNOSIS_NO_REPAIR", async () => {
    const mockDb = createInMemoryMistakeDb();
    const attemptRepo = createNoopAttemptRepo();
    const mistakeRepo = new MistakeRepository(mockDb);
    const submitUseCase = new SubmitAnswerUseCase(attemptRepo, mistakeRepo, submitUseCaseTransport());
    const verifyUseCase = new VerifyRepairUseCase(mistakeRepo);

    // Bare wrong answer without working -> DiagnosticEngine returns INCONCLUSIVE
    const bareQuestion = {
      id: "q_inconclusive",
      q: "Calculate the perimeter of a 5 cm by 3 cm rectangle.",
      ans: "16",
      subject: "math",
      topic: "Perimeter",
      skillId: "math-geometry-perimeter",
    };

    const failRes = await submitUseCase.execute({
      submissionId: "sub_inconc_1",
      answer: "99",
      work: "",
      question: bareQuestion,
      userId: "student_1",
      topicId: "Perimeter",
      qIdx: 0,
    });

    expect(failRes.diagnosis.state).toBe("INCONCLUSIVE");
    expect(failRes.repairPlan.diagnosisState).toBe("INCONCLUSIVE");
    expect(failRes.repairPlan.canVerifyRepair).toBe(false);
    expect(mockDb.rows.length).toBe(0); // Phase 2B.3: no mistake written for INCONCLUSIVE

    expect(() => selectRepairIntervention(failRes.repairPlan, [bareQuestion])).toThrowError(
      expect.objectContaining({ code: INCONCLUSIVE_DIAGNOSIS_NO_REPAIR })
    );

    await expect(
      verifyUseCase.execute({
        repairPlan: failRes.repairPlan,
        retestQuestion: { ...bareQuestion, id: "q_inconclusive_retest" },
        originalDiagnosis: failRes.diagnosis,
        studentAnswer: "16",
        userId: "student_1",
        topicId: "Perimeter",
        originalQuestionIndex: 0,
      })
    ).rejects.toMatchObject({ code: INCONCLUSIVE_DIAGNOSIS_NO_REPAIR });
  });

  it("9. Duplicate verification is deduplicated with no duplicate lifecycle transitions or remote calls", async () => {
    const mockDb = createInMemoryMistakeDb([
      {
        user_id: "student_1",
        topic_id: "Order of Operations",
        subject_id: "math",
        chapter_id: "numbers",
        question_index: 0,
        status: "NEEDS_ATTENTION",
        resolved: false,
        skill_id: "math-numbers-bodmas",
      },
    ]);

    let apiResolveCalls = 0;
    const mistakeRepo = new MistakeRepository(mockDb, {
      apiResolveMistake: async () => {
        apiResolveCalls++;
        return true;
      },
      networkService: { isOnline: true },
    });
    const verifyUseCase = new VerifyRepairUseCase(mistakeRepo);
    const plan = {
      diagnosedSkillId: "math-numbers-bodmas",
      repairSkillId: "math-numbers-bodmas",
      originalQuestion: BODMAS_QUESTION,
    };

    // Duplicate provisional verification with same retestSubmissionId
    const p1 = await verifyUseCase.execute({
      repairPlan: plan,
      retestQuestion: MATCHING_RETEST_QUESTION,
      studentAnswer: "10",
      userId: "student_1",
      topicId: "Order of Operations",
      originalQuestionIndex: 0,
      retestSubmissionId: "sub_dup_prov",
      transitionMode: "provisional",
    });
    const p2 = await verifyUseCase.execute({
      repairPlan: plan,
      retestQuestion: MATCHING_RETEST_QUESTION,
      studentAnswer: "10",
      userId: "student_1",
      topicId: "Order of Operations",
      originalQuestionIndex: 0,
      retestSubmissionId: "sub_dup_prov",
      transitionMode: "provisional",
    });

    expect(p1.resolution.deduplicated).toBe(false);
    expect(p2.resolution.deduplicated).toBe(true);
    expect(mockDb.getUpdateCount()).toBe(1);

    // Duplicate confirmed verification
    const c1 = await verifyUseCase.execute({
      repairPlan: plan,
      retestQuestion: MATCHING_RETEST_QUESTION,
      studentAnswer: "10",
      userId: "student_1",
      topicId: "Order of Operations",
      originalQuestionIndex: 0,
      retestSubmissionId: "sub_dup_conf",
      transitionMode: "confirmed",
    });
    const c2 = await verifyUseCase.execute({
      repairPlan: plan,
      retestQuestion: MATCHING_RETEST_QUESTION,
      studentAnswer: "10",
      userId: "student_1",
      topicId: "Order of Operations",
      originalQuestionIndex: 0,
      retestSubmissionId: "sub_dup_conf_2",
      transitionMode: "confirmed",
    });

    expect(c1.resolution.deduplicated).toBe(false);
    expect(c1.resolution.status).toBe("CONFIRMED_FIXED");
    expect(c2.resolution.deduplicated).toBe(true);
    expect(mockDb.getUpdateCount()).toBe(2); // 1 provisional + 1 confirmed, zero duplicate writes
    expect(apiResolveCalls).toBe(1);
  });

  it("10. Historical mistake records remain readable, CANNOT bypass missing-skill verification, and verify only after canonical re-diagnosis", async () => {
    const mockDb = createInMemoryMistakeDb([
      {
        id: 42,
        user_id: "legacy_user",
        topic_id: "Order of Operations",
        subject_id: "math",
        chapter_id: "numbers",
        question_index: 0,
        question_text: "Solve: 6 + 2 × 3",
        correct_answer: "12",
        solution: "12",
        resolved: false,
        attempt_count: 1,
        // Intentionally NO submission_id, diagnosis, skill_id, evidence_ids, or status
      },
      {
        id: 43,
        user_id: "legacy_user",
        topic_id: "Order of Operations",
        subject_id: "math",
        chapter_id: "numbers",
        question_index: 1,
        question_text: "Calculate: 1/2 + 1/4",
        correct_answer: "3/4",
        solution: "3/4",
        skill_id: "math-numbers-fractions",
        status: "NEEDS_ATTENTION",
        resolved: false,
        attempt_count: 1,
      },
    ]);

    const attemptRepo = createNoopAttemptRepo();
    const mistakeRepo = new MistakeRepository(mockDb, {
      apiSaveMistake: async () => true,
      apiResolveMistake: async () => true,
      networkService: { isOnline: true },
    });
    const submitUseCase = new SubmitAnswerUseCase(attemptRepo, mistakeRepo, submitUseCaseTransport());
    const verifyUseCase = new VerifyRepairUseCase(mistakeRepo);

    // 10a. Historical record is readable (Gaps / ledger compatibility)
    const existingBefore = await mistakeRepo.getMistakesByTopic("legacy_user", "Order of Operations");
    expect(existingBefore.length).toBe(2);
    expect(existingBefore[0].id).toBe(42);

    // 10b. Verification using the historical record's missing skill is rejected with MISSING_DIAGNOSED_SKILL
    await expect(
      verifyUseCase.execute({
        repairPlan: {
          diagnosedSkillId: existingBefore[0].skill_id,
          originalQuestion: BODMAS_QUESTION,
        },
        originalDiagnosis: existingBefore[0].diagnosis || null,
        retestQuestion: MATCHING_RETEST_QUESTION,
        studentAnswer: "10",
        userId: "legacy_user",
        topicId: "Order of Operations",
        originalQuestionIndex: 0,
      })
    ).rejects.toMatchObject({ code: MISSING_DIAGNOSED_SKILL });

    // 10c. Even supplying an external repairPlan CANNOT bypass missing skill_id on the stored historical row!
    await expect(
      verifyUseCase.execute({
        repairPlan: {
          diagnosedSkillId: "math-numbers-bodmas",
          repairSkillId: "math-numbers-bodmas",
          originalQuestion: BODMAS_QUESTION,
        },
        retestQuestion: MATCHING_RETEST_QUESTION,
        studentAnswer: "10",
        userId: "legacy_user",
        topicId: "Order of Operations",
        originalQuestionIndex: 0,
        retestSubmissionId: "sub_legacy_bypass_attempt",
        transitionMode: "provisional",
      })
    ).rejects.toMatchObject({ code: MISSING_DIAGNOSED_SKILL });

    expect(mockDb.rows[0].resolved).toBe(false);
    expect(mockDb.rows[0].status).toBeUndefined();
    expect(mockDb.getUpdateCount()).toBe(0);

    // 10d. Stored mistake with a DIFFERENT canonical skill_id rejects with REPAIR_SKILL_MISMATCH
    await expect(
      verifyUseCase.execute({
        repairPlan: {
          diagnosedSkillId: "math-numbers-bodmas",
          repairSkillId: "math-numbers-bodmas",
          originalQuestion: BODMAS_QUESTION,
        },
        retestQuestion: MATCHING_RETEST_QUESTION,
        studentAnswer: "10",
        userId: "legacy_user",
        topicId: "Order of Operations",
        originalQuestionIndex: 1,
        retestSubmissionId: "sub_stored_mismatch",
        transitionMode: "provisional",
      })
    ).rejects.toMatchObject({ code: REPAIR_SKILL_MISMATCH });

    expect(mockDb.rows[1].status).toBe("NEEDS_ATTENTION");
    expect(mockDb.rows[1].resolved).toBe(false);
    expect(mockDb.getUpdateCount()).toBe(0);

    // 10e. Legitimate re-diagnosis upgrades the historical record with canonical skill_id, after which verification succeeds
    const reDiagRes = await submitUseCase.execute({
      submissionId: "sub_legacy_rediag",
      answer: "13",
      work: "6+2*3\n6+6\n=13",
      question: BODMAS_QUESTION,
      userId: "legacy_user",
      topicId: "Order of Operations",
      subjectId: "math",
      chapterId: "numbers",
      qIdx: 0,
    });
    expect(mockDb.rows[0].skill_id).toBe("math-numbers-bodmas");
    expect(mockDb.rows[0].diagnosis?.state).toBe("DIAGNOSED");

    const verifiedAfterUpgrade = await verifyUseCase.execute({
      repairPlan: reDiagRes.repairPlan,
      retestQuestion: MATCHING_RETEST_QUESTION,
      originalDiagnosis: reDiagRes.diagnosis,
      studentAnswer: "10",
      userId: "legacy_user",
      topicId: "Order of Operations",
      originalQuestionIndex: 0,
      retestSubmissionId: "sub_legacy_retest_valid",
      transitionMode: "provisional",
    });

    expect(verifiedAfterUpgrade.isPassed).toBe(true);
    expect(verifiedAfterUpgrade.resolution.resolved).toBe(true);
    expect(mockDb.rows[0].status).toBe("PROVISIONALLY_FIXED");
    expect(mockDb.rows[0].retest_question_id).toBe("q_bodmas_retest");
    expect(mockDb.rows[0].verification_result.isPassed).toBe(true);
  });

  it("11. Live session integration: useSessionLoop wires verifyRepairUseCase and removes direct markProvisionallyFixed", async () => {
    const loopPath = path.resolve(__dirname, "../hooks/useSessionLoop.js");
    const source = fs.readFileSync(loopPath, "utf8");

    // Source-level wiring verification
    expect(source).toMatch(/import\s+\{\s*verifyRepairUseCase\s*\}\s+from\s+["']\.\.\/application\/use-cases\/VerifyRepair\.js["']/);
    expect(source).toMatch(/verifyRepairUseCase\.execute\(/);
    expect(source).toMatch(/setCurrentRepairPlan\(feedbackRes\.repairPlan\)/);
    expect(source).not.toMatch(/markProvisionallyFixed/);
    expect(source).not.toMatch(/from\s+["']\.\.\/repository\/mistakeRepo["']/);

    // Behavioral simulation of the exact live session loop sequence
    const mockDb = createInMemoryMistakeDb();
    const attemptRepo = createNoopAttemptRepo();
    const mistakeRepo = new MistakeRepository(mockDb, {
      apiSaveMistake: async () => true,
      apiResolveMistake: async () => true,
      networkService: { isOnline: true },
    });
    const submitUseCase = new SubmitAnswerUseCase(attemptRepo, mistakeRepo, submitUseCaseTransport());
    const verifyUseCase = new VerifyRepairUseCase(mistakeRepo);

    // 1. Live failure submission (isRepairing = false)
    const initialFeedback = await submitUseCase.execute({
      submissionId: "sub_live_fail",
      answer: "13",
      work: "6+2*3\n6+6\n=13",
      question: BODMAS_QUESTION,
      userId: "live_user",
      topicId: "Order of Operations",
      subjectId: "math",
      chapterId: "numbers",
      qIdx: 0,
      isRepairing: false,
    });
    expect(mockDb.rows.length).toBe(1);

    // 2. User triggers executeRepair -> selectRepairIntervention
    const { probe } = selectRepairIntervention(initialFeedback.repairPlan, [
      BODMAS_QUESTION,
      MATCHING_RETEST_QUESTION,
    ]);

    // 3. User submits retest answer (isRepairing = true): SubmitAnswer + VerifyRepair
    const retestFeedback = await submitUseCase.execute({
      submissionId: "sub_live_retest",
      answer: "10",
      work: "3*2=6\n4+6=10",
      question: probe,
      userId: "live_user",
      topicId: "Order of Operations",
      subjectId: "math",
      chapterId: "numbers",
      qIdx: 0,
      isRepairing: true,
    });

    const verifyRes = await verifyUseCase.execute({
      repairPlan: initialFeedback.repairPlan,
      retestQuestion: probe,
      originalDiagnosis: initialFeedback.repairPlan.diagnosisObj,
      studentAnswer: "10",
      userWork: "3*2=6\n4+6=10",
      userId: "live_user",
      topicId: "Order of Operations",
      originalQuestionIndex: 0,
      retestSubmissionId: retestFeedback.submissionId,
      transitionMode: "provisional",
    });

    expect(mockDb.rows.length).toBe(1); // Still exactly 1 mistake record
    expect(verifyRes.isPassed).toBe(true);
    expect(mockDb.rows[0].status).toBe("PROVISIONALLY_FIXED");
  });

  it("12. Original submission_id, diagnosis, skill_id, and evidence_ids remain unchanged while repair verification fields are stored", async () => {
    const mockDb = createInMemoryMistakeDb();
    const attemptRepo = createNoopAttemptRepo();
    const mistakeRepo = new MistakeRepository(mockDb, {
      apiSaveMistake: async () => true,
      apiResolveMistake: async () => true,
      networkService: { isOnline: true },
    });
    const submitUseCase = new SubmitAnswerUseCase(attemptRepo, mistakeRepo, submitUseCaseTransport());
    const verifyUseCase = new VerifyRepairUseCase(mistakeRepo);

    const failRes = await submitUseCase.execute({
      submissionId: "sub_immutable_orig",
      answer: "13",
      work: "6+2*3\n6+6\n=13",
      question: BODMAS_QUESTION,
      userId: "student_immut",
      topicId: "Order of Operations",
      subjectId: "math",
      chapterId: "numbers",
      qIdx: 0,
    });

    // Snapshot original diagnostic fields before repair verification
    const before = structuredClone({
      submission_id: mockDb.rows[0].submission_id,
      diagnosis: mockDb.rows[0].diagnosis,
      skill_id: mockDb.rows[0].skill_id,
      evidence_ids: mockDb.rows[0].evidence_ids,
    });

    expect(before.submission_id).toBe("sub_immutable_orig");
    expect(before.skill_id).toBe("math-numbers-bodmas");
    expect(before.diagnosis?.state).toBe("DIAGNOSED");
    expect(Array.isArray(before.evidence_ids)).toBe(true);
    expect(before.evidence_ids.length).toBeGreaterThan(0);

    // Run repair verification
    await verifyUseCase.execute({
      repairPlan: failRes.repairPlan,
      retestQuestion: MATCHING_RETEST_QUESTION,
      originalDiagnosis: failRes.diagnosis,
      studentAnswer: "10",
      userId: "student_immut",
      topicId: "Order of Operations",
      originalQuestionIndex: 0,
      retestSubmissionId: "sub_immutable_retest",
      transitionMode: "confirmed",
    });

    const after = mockDb.rows[0];

    // Original diagnostic identity & provenance MUST be strictly preserved
    expect(after.submission_id).toBe(before.submission_id);
    expect(after.skill_id).toBe(before.skill_id);
    expect(after.evidence_ids).toEqual(before.evidence_ids);
    expect(after.diagnosis).toEqual(before.diagnosis);

    // Verification provenance MUST be stored
    expect(after.repair_question_id).toBe("q_bodmas_orig");
    expect(after.retest_question_id).toBe("q_bodmas_retest");
    expect(after.last_verification_submission_id).toBe("sub_immutable_retest");
    expect(after.verification_result).toMatchObject({
      diagnosedSkillId: "math-numbers-bodmas",
      repairSkillId: "math-numbers-bodmas",
      retestSkillId: "math-numbers-bodmas",
      repairQuestionId: "q_bodmas_orig",
      retestQuestionId: "q_bodmas_retest",
      retestSubmissionId: "sub_immutable_retest",
      isPassed: true,
    });
    expect(after.status).toBe("CONFIRMED_FIXED");
    expect(after.resolved).toBe(true);
  });
});
