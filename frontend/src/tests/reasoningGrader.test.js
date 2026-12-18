import { describe, it, expect } from "vitest";
import { evaluateAnswer } from "../utils/grader.js";

describe("P0-4: reasoningGrader form compliance and working evaluation", () => {
  it("rejects unsimplified fraction 2/4 when question asks to Simplify 4/8", () => {
    const res = evaluateAnswer("2/4", {
      q: "Simplify 4/8",
      ans: "1/2",
    });

    expect(res.isCorrect).toBe(false);
    expect(res.isAnswerCorrect).toBe(false);
    expect(res.isFormCompliant).toBe(false);
    expect(res.evaluationState).toBe("INCORRECT");
    expect(res.answerEvaluation.method).toBe("unsimplified_fraction");
    expect(res.shouldRecordMistake).toBe(true);
  });

  it("accepts simplified fraction 1/2 when question asks to Simplify 4/8", () => {
    const res = evaluateAnswer("1/2", {
      q: "Simplify 4/8",
      ans: "1/2",
    });

    expect(res.isCorrect).toBe(true);
    expect(res.isFormCompliant).toBe(true);
    expect(res.evaluationState).toBe("CORRECT");
  });

  it("enforces explicit requiredForm: simplified_fraction against decimals", () => {
    const res = evaluateAnswer("0.5", {
      q: "Write 4/8 in simplest form",
      ans: "1/2",
      requiredForm: "simplified_fraction",
    });

    expect(res.isCorrect).toBe(false);
    expect(res.isFormCompliant).toBe(false);
    expect(res.answerEvaluation.method).toBe("unsimplified_fraction");
  });

  it("flags invalid working even when the final answer matches", () => {
    const res = evaluateAnswer(
      "5/6",
      {
        q: "Add 1/2 + 1/3",
        ans: "5/6",
        steps: ["3/6 + 2/6 = 5/6"],
        isRetest: true,
      },
      "1/2 + 1/3 = 2/5"
    );

    expect(res.isAnswerCorrect).toBe(true);
    expect(res.isWorkCorrect).toBe(false);
    expect(res.evaluationState).toBe("INVALID_REASONING");
    expect(res.status).toBe("correct_answer_invalid_reasoning");
    expect(res.knowledgeModel.reasoningValidity).toBe("invalid");
    expect(res.knowledgeModel.safeToInferMastery).toBe(false);
    expect(res.knowledgeModel.requiresAdditionalEvidence).toBe(true);
    expect(res.workingEvaluation.contradictions.length).toBeGreaterThan(0);
  });

  it("flags working-to-answer mismatch as invalid reasoning", () => {
    const res = evaluateAnswer(
      "6",
      {
        q: "What is 2 + 3?",
        ans: "5",
      },
      "2 + 3 = 5"
    );

    expect(res.isAnswerCorrect).toBe(false);
    expect(res.isWorkCorrect).toBe(false);
    expect(res.evaluationState).toBe("INVALID_REASONING");
    expect(
      res.workingEvaluation.contradictions.some(
        (c) => c.type === "working_answer_mismatch"
      )
    ).toBe(true);
  });

  it("marks valid arithmetic working as valid", () => {
    const res = evaluateAnswer(
      "5/6",
      {
        q: "Add 1/2 + 1/3",
        ans: "5/6",
        steps: ["3/6 + 2/6 = 5/6"],
      },
      "3/6 + 2/6 = 5/6"
    );

    expect(res.isAnswerCorrect).toBe(true);
    expect(res.isWorkCorrect).toBe(true);
    expect(res.evaluationState).toBe("CORRECT");
    expect(res.knowledgeModel.reasoningValidity).toBe("valid");
  });

  it("marks missing working as insufficient_evidence without claiming work is valid", () => {
    const res = evaluateAnswer("5/6", {
      q: "Add 1/2 + 1/3",
      ans: "5/6",
    });

    expect(res.isAnswerCorrect).toBe(true);
    expect(res.isWorkCorrect).toBe(null);
    expect(res.evaluationState).toBe("CORRECT");
    expect(res.knowledgeModel.reasoningValidity).toBe("insufficient_evidence");
  });
});
