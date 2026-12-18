import { describe, it, expect } from "vitest";
import { evaluateWorkingSteps } from "../domain/evaluation/stepEvaluator.js";
import { evaluateAnswer } from "../utils/grader.js";
import { buildEvidenceBundle } from "../diagnostics/evidence/universalEvidenceExtractor.js";

describe("P1-1: Structured Mathematical Step Parser & Domain Evaluators", () => {
  it("validates multi-step linear equation solving", () => {
    const res = evaluateWorkingSteps(
      "2x + 3 = 11\n2x = 11 - 3\n2x = 8\nx = 4",
      { q: "Solve 2x + 3 = 11", ans: "4" },
      "4"
    );

    expect(res.isWorkCorrect).toBe(true);
    expect(res.firstInvalidStepIndex).toBe(-1);
    expect(res.steps.length).toBe(4);
    expect(res.steps.every((s) => s.isValid === true)).toBe(true);
  });

  it("localizes linear equation transposition sign-flip at step 1", () => {
    const res = evaluateWorkingSteps(
      "2x + 3 = 11\n2x = 11 + 3\n2x = 14\nx = 7",
      { q: "Solve 2x + 3 = 11", ans: "4" },
      "7"
    );

    expect(res.isWorkCorrect).toBe(false);
    expect(res.firstInvalidStepIndex).toBe(1);
    expect(res.domain).toBe("linear_equations");
    expect(res.ruleViolated).toBe("transposition_sign_flip");
  });

  it("localizes final-division arithmetic slip (2x = 8 -> x = 5) at step 3", () => {
    const res = evaluateWorkingSteps(
      "2x + 3 = 11\n2x = 11 - 3\n2x = 8\nx = 5",
      { q: "Solve 2x + 3 = 11", ans: "4" },
      "5"
    );

    expect(res.isWorkCorrect).toBe(false);
    expect(res.firstInvalidStepIndex).toBe(3);
    expect(res.domain).toBe("linear_equations");
    expect(res.ruleViolated).toBe("final_division_arithmetic_slip");
  });

  it("detects fraction numerator+denominator independent addition", () => {
    const res = evaluateWorkingSteps(
      "1/2 + 1/3 = 2/5",
      { q: "Add 1/2 + 1/3", ans: "5/6" },
      "5/6"
    );

    expect(res.isWorkCorrect).toBe(false);
    expect(res.firstInvalidStepIndex).toBe(0);
    expect(res.domain).toBe("fractions");
    expect(res.ruleViolated).toBe("added_numerators_and_denominators_independently");
  });

  it("detects signed integer subtraction error (-3 - 5 = 2)", () => {
    const res = evaluateWorkingSteps(
      "-3 - 5 = 2",
      { q: "Evaluate -3 - 5", ans: "-8" },
      "2"
    );

    expect(res.isWorkCorrect).toBe(false);
    expect(res.firstInvalidStepIndex).toBe(0);
    expect(res.domain).toBe("integers_signs");
    expect(res.ruleViolated).toBe("signed_integer_arithmetic_error");
  });

  it("detects algebraic unlike-terms combination (2x + 3 = 5x)", () => {
    const res = evaluateWorkingSteps(
      "2x + 3 = 5x",
      { q: "Simplify 2x + 3", ans: "2x + 3" },
      "5x"
    );

    expect(res.isWorkCorrect).toBe(false);
    expect(res.firstInvalidStepIndex).toBe(0);
    expect(res.domain).toBe("algebraic_like_terms");
    expect(res.ruleViolated).toBe("unlike_terms_combined");
  });

  it("detects BODMAS left-to-right order of operations violation (4 + 3 * 2 = 14)", () => {
    const res = evaluateWorkingSteps(
      "4 + 3 * 2 = 14",
      { q: "Solve 4 + 3 * 2", ans: "10" },
      "14"
    );

    expect(res.isWorkCorrect).toBe(false);
    expect(res.firstInvalidStepIndex).toBe(0);
    expect(res.domain).toBe("bodmas");
    expect(res.ruleViolated).toBe("order_of_operations_violation");
  });

  it("populates firstInvalidStepIndex and structuredSteps in grader and EvidenceBundle", () => {
    const question = { q: "Solve 2x + 3 = 11", ans: "4", steps: ["2x = 8", "x = 4"] };
    const work = "2x + 3 = 11\n2x = 11 + 3\nx = 7";

    const graded = evaluateAnswer("7", question, work);
    expect(graded.isWorkCorrect).toBe(false);
    expect(graded.firstInvalidStepIndex).toBe(1);
    expect(graded.workingEvaluation.parsedSteps.length).toBe(3);

    const bundle = buildEvidenceBundle({
      studentAnswer: "7",
      userWork: work,
      question,
      evaluation: graded,
    });
    expect(bundle.stepAnalysis.isWorkCorrect).toBe(false);
    expect(bundle.stepAnalysis.firstInvalidStepIndex).toBe(1);
    expect(bundle.stepAnalysis.structuredSteps.length).toBe(3);
  });
});
