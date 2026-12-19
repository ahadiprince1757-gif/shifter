import { describe, it, expect } from "vitest";
import { SubmitAnswerUseCase } from "../application/use-cases/SubmitAnswer.js";
import { VerifyRepairUseCase } from "../application/use-cases/VerifyRepair.js";
import { AttemptRepository } from "../infrastructure/repositories/AttemptRepository.js";
import { LEARNING_DIAGNOSIS_STATES } from "../domain/contracts/LearningDiagnosisContract.js";
import { createTestBackendAuthorityTransport } from "./helpers/backendAuthorityTransport.js";

function createOfflineTestHarness(authorityTransport = null) {
  const attempts = [];
  const evidence = [];
  const mistakes = [];
  const outbox = [];

  const mockDb = {
    local_attempts: {
      async put(row) {
        const rec = { ...row, id: row.id || attempts.length + 1 };
        attempts.push(rec);
        return rec.id;
      },
      where(field) {
        return {
          equals(val) {
            return {
              async first() {
                return attempts.find((a) => a[field] === val) || null;
              },
              async modify(updates) {
                for (const a of attempts) {
                  if (a[field] === val) Object.assign(a, updates);
                }
                return 1;
              },
            };
          },
        };
      },
    },
    local_attempt_evidence: {
      where(field) {
        return {
          equals(val) {
            return {
              async toArray() {
                return evidence.filter((e) => e[field] === val);
              },
            };
          },
        };
      },
      async put(row) {
        const rec = { ...row, id: row.id || evidence.length + 1 };
        evidence.push(rec);
        return rec.id;
      },
    },
    sync_outbox: {
      async put(item) {
        const idx = outbox.findIndex((x) => x.idempotency_key === item.idempotency_key);
        if (idx >= 0) outbox[idx] = item;
        else outbox.push(item);
      },
    },
    async transaction(_m, _s, fn) {
      return await fn();
    },
  };

  const mistakeRepoMock = {
    async saveMistake(entry) {
      mistakes.push({ ...entry, resolved: false });
      return { saved: true };
    },
    async resolveMistake(entry) {
      const target = mistakes.find(
        (m) => m.userId === entry.userId && m.topicId === entry.topicId && m.questionIndex === entry.questionIndex
      );
      if (target) {
        target.resolved = true;
        target.verification = entry.verification;
      }
      return { resolved: true, deduplicated: false };
    },
  };

  const attemptRepo = new AttemptRepository(mockDb);
  const submitUseCase = new SubmitAnswerUseCase(attemptRepo, mistakeRepoMock, authorityTransport);
  const verifyUseCase = new VerifyRepairUseCase(mistakeRepoMock);

  return { attempts, evidence, mistakes, outbox, attemptRepo, submitUseCase, verifyUseCase };
}

describe("Phase 3.9: Complete Offline 5-Subject End-to-End Validation", () => {
  const journeys = [
    {
      name: "Mathematics (Linear Equation Transposition)",
      subjectId: "Mathematics",
      topicId: "linear-equations",
      skillId: "math-algebra-linear-equations",
      question: {
        id: "q_math_e2e",
        subject: "Mathematics",
        q: "Solve 2x + 3 = 11",
        ans: "4",
        steps: ["2x = 11 - 3", "2x = 8", "x = 4"],
        skillId: "math-algebra-linear-equations",
      },
      badAnswer: "7",
      badWork: "2x + 3 = 11\n2x = 11 + 3\nx = 7",
      expectedErrPos: 2,
      correctedAnswer: "4",
      retestQuestion: {
        id: "q_math_retest",
        subject: "Mathematics",
        q: "Solve 3x + 2 = 14",
        ans: "4",
        skillId: "math-algebra-linear-equations",
      },
      retestAnswer: "4",
    },
    {
      name: "Chemistry (CO2 Relative Molecular Mass)",
      subjectId: "Chemistry",
      topicId: "molar-mass",
      skillId: "chem-molar-mass",
      question: {
        id: "q_chem_e2e",
        subject: "Chemistry",
        q: "Calculate the relative molecular mass of CO2 (C=12, O=16)",
        ans: "44 g/mol",
        steps: ["12 + (2 * 16)", "12 + 32", "44 g/mol"],
        skillId: "chem-molar-mass",
      },
      badAnswer: "45 g/mol",
      badWork: "12 + (2 * 16)\n12 + 32\n45",
      expectedErrPos: 3,
      correctedAnswer: "44 g/mol",
      retestQuestion: {
        id: "q_chem_retest",
        subject: "Chemistry",
        q: "Calculate the relative molecular mass of H2O (H=1, O=16)",
        ans: "18 g/mol",
        skillId: "chem-molar-mass",
      },
      retestAnswer: "18 g/mol",
    },
    {
      name: "Physics (Speed Multi-Step Calculation)",
      subjectId: "Physics",
      topicId: "kinematics",
      skillId: "phys-kinematics-speed",
      question: {
        id: "q_phys_e2e",
        subject: "Physics",
        q: "Calculate speed for 100 m in 5 s",
        ans: "20 m/s",
        steps: ["100 / 5", "20 m/s"],
        skillId: "phys-kinematics-speed",
      },
      badAnswer: "25 m/s",
      badWork: "100 / 5\n25",
      expectedErrPos: 2,
      correctedAnswer: "20 m/s",
      retestQuestion: {
        id: "q_phys_retest",
        subject: "Physics",
        q: "Calculate speed for 60 m in 3 s",
        ans: "20 m/s",
        skillId: "phys-kinematics-speed",
      },
      retestAnswer: "20 m/s",
    },
    {
      name: "English (Capitalization & End Punctuation)",
      subjectId: "English",
      topicId: "sentence-mechanics",
      skillId: "eng-sentence-mechanics",
      question: {
        id: "q_eng_e2e",
        subject: "English",
        q: "Rewrite in past tense: She goes home.",
        ans: "She went home.",
        acceptedAnswers: ["She went home."],
        requireCapitalization: true,
        requireEndPunctuation: true,
        skillId: "eng-sentence-mechanics",
      },
      badAnswer: "she went home",
      badWork: "",
      expectedErrPos: 1,
      correctedAnswer: "She went home.",
      retestQuestion: {
        id: "q_eng_retest",
        subject: "English",
        q: "Rewrite in past tense: He runs fast.",
        ans: "He ran fast.",
        acceptedAnswers: ["He ran fast."],
        requireCapitalization: true,
        requireEndPunctuation: true,
        skillId: "eng-sentence-mechanics",
      },
      retestAnswer: "He ran fast.",
    },
    {
      name: "Biology (Mitosis Sequence Ordering)",
      subjectId: "Biology",
      topicId: "cell-division",
      skillId: "bio-mitosis-sequence",
      question: {
        id: "q_bio_e2e",
        subject: "Biology",
        q: "Order the stages of mitosis",
        expectedSequence: ["Prophase", "Metaphase", "Anaphase", "Telophase"],
        skillId: "bio-mitosis-sequence",
      },
      badAnswer: "Prophase -> Anaphase -> Metaphase -> Telophase",
      badWork: "",
      expectedErrPos: 2,
      correctedAnswer: "Prophase -> Metaphase -> Anaphase -> Telophase",
      retestQuestion: {
        id: "q_bio_retest",
        subject: "Biology",
        q: "Order the stages of mitosis",
        expectedSequence: ["Prophase", "Metaphase", "Anaphase", "Telophase"],
        skillId: "bio-mitosis-sequence",
      },
      retestAnswer: "Prophase -> Metaphase -> Anaphase -> Telophase",
    },
  ];

  for (const j of journeys) {
    it(`completes full offline diagnostic-repair-retest lifecycle for ${j.name}`, async () => {
      const h = createOfflineTestHarness(
        createTestBackendAuthorityTransport({
          [j.question.id]: j.question,
          [j.retestQuestion.id]: j.retestQuestion,
        })
      );

      // 1. Learner submits incorrect work
      const subRes = await h.submitUseCase.execute({
        submissionId: `sub_${j.skillId}`,
        userId: "student_1",
        subjectId: j.subjectId,
        topicId: j.topicId,
        chapterId: "ch1",
        qIdx: 0,
        question: j.question,
        answer: j.badAnswer,
        work: j.badWork,
      });

      expect(subRes.isCorrect).toBe(false);
      expect(subRes.sequenceAnalysis.sequencePosition).toBe(j.expectedErrPos);
      expect(subRes.diagnosis.state).toBe(LEARNING_DIAGNOSIS_STATES.DIAGNOSED);
      expect(subRes.diagnosis.skill.id).toBe(j.skillId);
      expect(subRes.diagnosis.response.universalFeedback.response.assessmentStatement).toBeTruthy();

      // 2. Learner receives assistance and submits correction (preserving original actions)
      await h.attemptRepo.recordAssistanceEvent(`sub_${j.skillId}`, {
        assistanceId: `ast_${j.skillId}`,
        userId: "student_1",
        skillId: j.skillId,
        type: "targeted_hint",
        level: 1,
        contentRef: "Check the highlighted step.",
      });
      await h.attemptRepo.recordCorrection(`sub_${j.skillId}`, {
        actionId: `corr_${j.skillId}`,
        parentActionId: subRes.evidenceHistory.actions[0].actionId,
        userId: "student_1",
        skillId: j.skillId,
        correctedContent: j.correctedAnswer,
        assisted: true,
      });

      const history = await h.attemptRepo.getEvidenceHistory(`sub_${j.skillId}`);
      expect(history.actions.length).toBeGreaterThanOrEqual(1);
      expect(history.assistanceEvents.length).toBe(1);
      expect(history.corrections.length).toBe(1);

      // 3. Independent retest on the SAME skill verifies mastery
      const verifyRes = await h.verifyUseCase.execute({
        repairPlan: subRes.repairPlan,
        retestQuestion: j.retestQuestion,
        originalDiagnosis: subRes.diagnosis,
        studentAnswer: j.retestAnswer,
        userId: "student_1",
        topicId: j.topicId,
        originalQuestionIndex: 0,
        retestSubmissionId: `retest_${j.skillId}`,
        evidenceContext: {
          isOriginal: false,
          isCorrection: false,
          wasAssisted: false,
          assistanceLevel: null,
        },
      });

      expect(verifyRes.isPassed).toBe(true);
      expect(verifyRes.verification.diagnosedSkillId).toBe(j.skillId);
      expect(verifyRes.verification.retestSkillId).toBe(j.skillId);
      expect(verifyRes.verification.evidenceContext.wasAssisted).toBe(false);
      expect(verifyRes.resolution.resolved).toBe(true);
      expect(h.mistakes[0].resolved).toBe(true);
    });
  }
});
