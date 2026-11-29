/**
 * Tixar Phase 2B.2 — Single Diagnostic Authority Test Suite
 *
 * Verifies:
 * 1. One submission through SubmitAnswerUseCase invokes DiagnosticEngine.diagnose() exactly once.
 * 2. grader.js (evaluateAnswer) performs evaluation ONLY (no legacy teacherDiagnosis or misconception diagnosis).
 * 3. FeedbackDisplay.jsx never imports or invokes any diagnostic engine.
 * 4. Correct submissions return state='CORRECT' with zero false misconceptions.
 * 5. Diagnosed submissions retain evidenceIds and skill.id.
 * 6. Inconclusive submissions remain INCONCLUSIVE.
 */

import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { evaluateAnswer } from "../utils/grader.js";
import { SubmitAnswerUseCase } from "../application/use-cases/SubmitAnswer.js";
import { diagnosticEngine } from "../domain/diagnostics/index.js";
import { LEARNING_DIAGNOSIS_STATES } from "../domain/contracts/LearningDiagnosisContract.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function createMockRepos() {
  return {
    attemptRepo: {
      saveAttemptLocally: async (sub) => sub,
      recordCompletedAttempt: async () => {},
      markAttemptFailed: async () => {},
    },
    mistakeRepo: {
      saveMistake: async () => {},
      resolveMistake: async () => {},
    },
  };
}

describe("Phase 2B.2: Single Diagnostic Authority", () => {
  it("grader.js performs evaluation only and never produces a legacy teacherDiagnosis", () => {
    const q = {
      id: "q_bodmas",
      q: "Solve: 6 + 2 × 3",
      ans: "12",
      skillId: "math-numbers-bodmas",
    };

    const resWrong = evaluateAnswer("13", q, "6+2*3\n6+6\n=13");
    expect(resWrong.isCorrect).toBe(false);
    expect(resWrong.teacherDiagnosis).toBeNull();
    expect(resWrong.analysis.teacherDiagnosis).toBeNull();
    expect(resWrong.analysis.diagnosis.type).toBe("pending_diagnosis");

    const resCorrect = evaluateAnswer("12", q, "6+2*3\n6+6\n=12");
    expect(resCorrect.isCorrect).toBe(true);
    expect(resCorrect.teacherDiagnosis).toBeNull();
    expect(resCorrect.analysis.diagnosis.type).toBe("correct");
  });

  it("SubmitAnswerUseCase invokes DiagnosticEngine.diagnose() exactly once per incorrect submission", async () => {
    const { attemptRepo, mistakeRepo } = createMockRepos();
    let callCount = 0;
    const spyEngine = {
      diagnose: (args) => {
        callCount += 1;
        return diagnosticEngine.diagnose(args);
      },
    };

    const useCase = new SubmitAnswerUseCase(attemptRepo, mistakeRepo, spyEngine);
    const feedback = await useCase.execute({
      answer: "13",
      work: "6+2*3\n6+6\n=13",
      question: {
        id: "q_bodmas",
        q: "Solve: 6 + 2 × 3",
        ans: "12",
        skillId: "math-numbers-bodmas",
      },
      userId: "user_1",
      topicId: "Order of Operations",
    });

    expect(callCount).toBe(1);
    expect(feedback.diagnosis.state).toBe(LEARNING_DIAGNOSIS_STATES.DIAGNOSED);
    expect(feedback.teacherDiagnosis).toBe(feedback.diagnosis);
    expect(feedback.diagnosis.skill.id).toBe("math-numbers-bodmas");
    expect(feedback.diagnosis.diagnosis.evidenceIds.length).toBeGreaterThan(0);
  });

  it("SubmitAnswerUseCase invokes DiagnosticEngine.diagnose() exactly once per correct submission with zero false misconceptions", async () => {
    const { attemptRepo, mistakeRepo } = createMockRepos();
    let callCount = 0;
    const spyEngine = {
      diagnose: (args) => {
        callCount += 1;
        return diagnosticEngine.diagnose(args);
      },
    };

    const useCase = new SubmitAnswerUseCase(attemptRepo, mistakeRepo, spyEngine);
    const feedback = await useCase.execute({
      answer: "12",
      work: "6+2*3\n6+6\n=12",
      question: {
        id: "q_bodmas",
        q: "Solve: 6 + 2 × 3",
        ans: "12",
        skillId: "math-numbers-bodmas",
      },
      userId: "user_1",
    });

    expect(callCount).toBe(1);
    expect(feedback.diagnosis.state).toBe(LEARNING_DIAGNOSIS_STATES.CORRECT);
    expect(feedback.diagnosis.whyThisIsWrong).toEqual([]);
    expect(feedback.diagnosis.repair).toBeNull();
  });

  it("Inconclusive submissions remain INCONCLUSIVE through SubmitAnswerUseCase", async () => {
    const { attemptRepo, mistakeRepo } = createMockRepos();
    const useCase = new SubmitAnswerUseCase(attemptRepo, mistakeRepo, diagnosticEngine);

    const feedback = await useCase.execute({
      answer: "21",
      work: "",
      question: {
        id: "q_bare",
        q: "Calculate 8 + 9",
        ans: "17",
        skillId: "math-arithmetic-core",
      },
      userId: "user_1",
    });

    expect(feedback.diagnosis.state).toBe(LEARNING_DIAGNOSIS_STATES.INCONCLUSIVE);
  });

  it("FeedbackDisplay.jsx does not import or call any diagnostic engine", () => {
    const fbPath = path.resolve(__dirname, "../components/learn/quiz/FeedbackDisplay.jsx");
    const source = fs.readFileSync(fbPath, "utf8");

    expect(source).not.toMatch(/diagnoseStudentSubmission/);
    expect(source).not.toMatch(/teacherDiagnoser/);
    expect(source).not.toMatch(/diagnoseKnowledgeGap/);
    expect(source).not.toMatch(/DiagnosticEngine/);
  });
});
