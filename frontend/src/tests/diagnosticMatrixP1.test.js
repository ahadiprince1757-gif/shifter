import { describe, it, expect } from "vitest";
import { DiagnosticEngine } from "../domain/diagnostics/engine/DiagnosticEngine.js";
import { evaluateAnswer } from "../utils/grader.js";
import { LEARNING_DIAGNOSIS_STATES } from "../domain/contracts/LearningDiagnosisContract.js";

const engine = new DiagnosticEngine();

describe("P1-2: DiagnosticEngine Misconception Library & Part 21 Matrix", () => {
  it("1A: Fraction addition 1/2 + 1/3 = 2/5 diagnoses FRACTION_ADD_DENOMINATORS / added_numerators_and_denominators_independently", () => {
    const question = { q: "Add 1/2 + 1/3", ans: "5/6", skillId: "math-fractions-addition" };
    const evaluation = evaluateAnswer("2/5", question, "1/2 + 1/3 = 2/5");
    const result = engine.diagnose({
      submission: { studentAnswer: "2/5", userWork: "1/2 + 1/3 = 2/5" },
      question,
      evaluation,
    });

    expect(result.state).toBe(LEARNING_DIAGNOSIS_STATES.DIAGNOSED);
    expect(result.diagnosis.brokenAt).toMatch(/added_numerators_and_denominators|FRACTION_ADD_DENOMINATORS/i);
  });

  it("1B: Bogus working 1/2 + 1/3 = 2/5 with correct final answer 5/6 does NOT return CORRECT", () => {
    const question = { q: "Add 1/2 + 1/3", ans: "5/6", skillId: "math-fractions-addition" };
    const evaluation = evaluateAnswer("5/6", question, "1/2 + 1/3 = 2/5");
    const result = engine.diagnose({
      submission: { studentAnswer: "5/6", userWork: "1/2 + 1/3 = 2/5" },
      question,
      evaluation,
    });

    expect(result.state).toBe(LEARNING_DIAGNOSIS_STATES.DIAGNOSED);
    expect(result.diagnosis.brokenAt).toBeTruthy();
  });

  it("2A: Unsimplified fraction 2/4 for Simplify 4/8 diagnoses UNSIMPLIFIED_FRACTION with probe", () => {
    const question = { q: "Simplify 4/8", ans: "1/2", skillId: "math-fractions-simplify" };
    const evaluation = evaluateAnswer("2/4", question, "");
    const result = engine.diagnose({
      submission: { studentAnswer: "2/4", userWork: "" },
      question,
      evaluation,
    });

    expect(result.state).toBe(LEARNING_DIAGNOSIS_STATES.DIAGNOSED);
    expect(result.diagnosis.brokenAt).toBe("UNSIMPLIFIED_FRACTION");
    expect(result.retest.probe.correctAnswer).toBe("2/3");
  });

  it("3C: Negative integer subtraction -3 - 5 = 2 diagnoses NEGATIVE_INTEGER_SUBTRACTION with probe", () => {
    const question = { q: "Evaluate -3 - 5", ans: "-8", skillId: "math-integers-subtraction" };
    const evaluation = evaluateAnswer("2", question, "-3 - 5 = 2");
    const result = engine.diagnose({
      submission: { studentAnswer: "2", userWork: "-3 - 5 = 2" },
      question,
      evaluation,
    });

    expect(result.state).toBe(LEARNING_DIAGNOSIS_STATES.DIAGNOSED);
    expect(result.diagnosis.brokenAt).toMatch(/NEGATIVE_INTEGER_SUBTRACTION|signed_integer_arithmetic_error/i);
  });

  it("5C: Linear equation transposition sign-flip 2x + 3 = 11 -> 2x = 11 + 3 -> x = 7", () => {
    const question = { q: "Solve 2x + 3 = 11", ans: "4", skillId: "math-algebra-linear-equations" };
    const work = "2x + 3 = 11\n2x = 11 + 3\n2x = 14\nx = 7";
    const evaluation = evaluateAnswer("7", question, work);
    const result = engine.diagnose({
      submission: { studentAnswer: "7", userWork: work },
      question,
      evaluation,
    });

    expect(result.state).toBe(LEARNING_DIAGNOSIS_STATES.DIAGNOSED);
    expect(result.diagnosis.brokenAt).toMatch(/transposition_sign_flip|EQUATION_TRANSPOSITION_SIGN_FLIP/i);
  });

  it("5D: Arithmetic slip during valid algebra 2x + 3 = 11 -> 2x = 8 -> x = 5", () => {
    const question = { q: "Solve 2x + 3 = 11", ans: "4", skillId: "math-algebra-linear-equations" };
    const work = "2x + 3 = 11\n2x = 11 - 3\n2x = 8\nx = 5";
    const evaluation = evaluateAnswer("5", question, work);
    const result = engine.diagnose({
      submission: { studentAnswer: "5", userWork: work },
      question,
      evaluation,
    });

    expect(result.state).toBe(LEARNING_DIAGNOSIS_STATES.DIAGNOSED);
    expect(result.diagnosis.brokenAt).toMatch(/final_division_arithmetic_slip|ALGEBRA_ARITHMETIC_SLIP/i);
  });

  it("6A: BODMAS left-to-right 4 + 3 * 2 = 14 diagnoses order of operations", () => {
    const question = { q: "Evaluate 4 + 3 * 2", ans: "10", skillId: "math-numbers-bodmas" };
    const evaluation = evaluateAnswer("14", question, "4 + 3 * 2 = 14");
    const result = engine.diagnose({
      submission: { studentAnswer: "14", userWork: "4 + 3 * 2 = 14" },
      question,
      evaluation,
    });

    expect(result.state).toBe(LEARNING_DIAGNOSIS_STATES.DIAGNOSED);
    expect(result.diagnosis.brokenAt).toMatch(/order_of_operations|BODMAS/i);
  });

  it("6B: Algebraic unlike terms 2x + 3 = 5x diagnoses unlike_terms_combined", () => {
    const question = { q: "Simplify 2x + 3", ans: "2x + 3", skillId: "math-algebra-like-terms" };
    const evaluation = evaluateAnswer("5x", question, "2x + 3 = 5x");
    const result = engine.diagnose({
      submission: { studentAnswer: "5x", userWork: "2x + 3 = 5x" },
      question,
      evaluation,
    });

    expect(result.state).toBe(LEARNING_DIAGNOSIS_STATES.DIAGNOSED);
    expect(result.diagnosis.brokenAt).toBe("unlike_terms_combined");
  });

  it("6C: Valid working + correct answer returns CORRECT", () => {
    const question = { q: "Solve 2x + 3 = 11", ans: "4", skillId: "math-algebra-linear-equations" };
    const work = "2x + 3 = 11\n2x = 8\nx = 4";
    const evaluation = evaluateAnswer("4", question, work);
    const result = engine.diagnose({
      submission: { studentAnswer: "4", userWork: work },
      question,
      evaluation,
    });

    expect(result.state).toBe(LEARNING_DIAGNOSIS_STATES.CORRECT);
  });

  it("F: Bare wrong answer with no working stays INCONCLUSIVE when ambiguous", () => {
    const question = { q: "Calculate 15 + 27", ans: "42", skillId: "math-arithmetic-addition" };
    const evaluation = evaluateAnswer("99", question, "");
    const result = engine.diagnose({
      submission: { studentAnswer: "99", userWork: "" },
      question,
      evaluation,
    });

    expect(result.state).toBe(LEARNING_DIAGNOSIS_STATES.INCONCLUSIVE);
  });
});
