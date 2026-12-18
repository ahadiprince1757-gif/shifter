import { describe, it, expect } from "vitest";
import { DiagnosticEngine } from "../domain/diagnostics/engine/DiagnosticEngine.js";
import { evaluateAnswer } from "../utils/grader.js";
import { validateUniversalFeedback } from "../diagnostics/response/feedbackDecisionEngine.js";

const engine = new DiagnosticEngine();

describe("Universal Feedback Intelligence (Phases 1–3)", () => {
  it("produces concise feedback without bloated worked lessons for simple correct answers", () => {
    const question = { q: "What is the past tense of go?", ans: "went", skillId: "eng-past-tense" };
    const evaluation = evaluateAnswer("went", question, "");
    const diag = engine.diagnose({
      submission: { studentAnswer: "went", userWork: "" },
      question,
      evaluation,
    });

    const uf = diag.response.universalFeedback;
    expect(validateUniversalFeedback(uf)).toBe(true);
    expect(uf.assessment.status).toBe("CORRECT");
    expect(uf.response.assessmentStatement).toBe("That's correct!");
    expect(uf.response.workedExample).toBe(null);
    expect(uf.response.reminder).toBe(null);
  });

  it("warns when final answer matches but working is invalid (1B)", () => {
    const question = { q: "Add 1/2 + 1/3", ans: "5/6", skillId: "math-fractions-addition" };
    const evaluation = evaluateAnswer("5/6", question, "1/2 + 1/3 = 2/5");
    const diag = engine.diagnose({
      submission: { studentAnswer: "5/6", userWork: "1/2 + 1/3 = 2/5" },
      question,
      evaluation,
    });

    const uf = diag.response.universalFeedback;
    expect(validateUniversalFeedback(uf)).toBe(true);
    expect(uf.assessment.answerCorrect).toBe(true);
    expect(uf.assessment.reasoningValid).toBe(false);
    expect(uf.assessment.status).toBe("INVALID_REASONING");
    expect(uf.response.assessmentStatement).toMatch(/working has an error/i);
  });

  it("flags unsimplified fraction requirement while acknowledging numeric equivalence", () => {
    const question = { q: "Simplify 4/8", ans: "1/2", skillId: "math-fractions-simplify" };
    const evaluation = evaluateAnswer("2/4", question, "");
    const diag = engine.diagnose({
      submission: { studentAnswer: "2/4", userWork: "" },
      question,
      evaluation,
    });

    const uf = diag.response.universalFeedback;
    expect(validateUniversalFeedback(uf)).toBe(true);
    expect(uf.evidence.missingRequirements).toContain("Simplify to lowest terms");
    expect(uf.response.assessmentStatement).toMatch(/simplify/i);
    expect(uf.response.correction).toContain("1/2");
  });

  it("acknowledges valid initial step and explains transposition sign-flip", () => {
    const question = {
      q: "Solve 2x + 3 = 11",
      ans: "4",
      steps: ["2x = 11 - 3", "2x = 8", "x = 4"],
      skillId: "math-algebra-linear-equations",
    };
    const work = "2x + 3 = 11\n2x = 11 + 3\nx = 7";
    const evaluation = evaluateAnswer("7", question, work);
    const diag = engine.diagnose({
      submission: { studentAnswer: "7", userWork: work },
      question,
      evaluation,
    });

    const uf = diag.response.universalFeedback;
    expect(validateUniversalFeedback(uf)).toBe(true);
    expect(uf.evidence.correctElements.length).toBeGreaterThan(0);
    expect(uf.response.explanation).toBeTruthy();
    expect(uf.response.workedExample).toEqual(["2x = 11 - 3", "2x = 8", "x = 4"]);
  });

  it("stays honest and inconclusive when no working is provided on an ambiguous wrong answer", () => {
    const question = { q: "Calculate 15 + 27", ans: "42", skillId: "math-arithmetic-addition" };
    const evaluation = evaluateAnswer("99", question, "");
    const diag = engine.diagnose({
      submission: { studentAnswer: "99", userWork: "" },
      question,
      evaluation,
    });

    const uf = diag.response.universalFeedback;
    expect(validateUniversalFeedback(uf)).toBe(true);
    expect(uf.assessment.evidenceSufficient).toBe(false);
    expect(uf.assessment.status).toBe("INCONCLUSIVE");
    expect(uf.response.explanation).toMatch(/without written steps/i);
  });
});
