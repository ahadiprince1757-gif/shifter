import { describe, it, expect } from "vitest";
import {
  STEP_EVALUATION_STATUS,
  createStepEvaluationRecord,
} from "../domain/evaluation/StepEvaluationModel.js";
import { analyzeActionSequence } from "../domain/evaluation/SequenceAnalyzer.js";
import { universalEvaluationCoordinator } from "../domain/evaluation/index.js";

describe("Phase 3.1–3.4: Universal Step Evaluation & First Demonstrable Error", () => {
  it("3.1: distinguishes not_evaluated and insufficient_evidence from incorrect", () => {
    const uneval = createStepEvaluationRecord({
      submissionId: "sub_1",
      sequenceNumber: 1,
      inputEvidence: "Setup step",
      evaluationStatus: STEP_EVALUATION_STATUS.NOT_EVALUATED,
    });
    expect(uneval.correctness).toBe(null);
    expect(uneval.errorClassification).toBe(null);

    const insuff = createStepEvaluationRecord({
      submissionId: "sub_1",
      sequenceNumber: 2,
      inputEvidence: "Ambiguous text",
      evaluationStatus: STEP_EVALUATION_STATUS.INSUFFICIENT_EVIDENCE,
    });
    expect(insuff.correctness).toBe(null);
  });

  it("3.4 (CO2 Chemistry example): preserves Steps 1-2 as correct and pinpoints Step 3 (45 instead of 44) as first error", () => {
    const res = universalEvaluationCoordinator.evaluate({
      submission: {
        submissionId: "sub_co2",
        answer: "45 g/mol",
        work: "12 + (2 * 16)\n12 + 32\n45",
      },
      question: {
        id: "q_co2",
        subject: "Chemistry",
        q: "Calculate the relative molecular mass of CO2 (C=12, O=16)",
        ans: "44 g/mol",
      },
    });

    expect(res.isCorrect).toBe(false);
    expect(res.firstInvalidActionIndex).toBe(2);
    expect(res.sequenceAnalysis.sequencePosition).toBe(3);
    expect(res.sequenceAnalysis.previousCorrectActions.length).toBe(2);
    expect(res.sequenceAnalysis.previousCorrectActions.map((a) => a.inputEvidence)).toEqual([
      "12 + (2 * 16)",
      "12 + 32",
    ]);
    expect(res.sequenceAnalysis.errorClassification).toBe("invalid_arithmetic_step");
  });

  it("3.4 (Rule 1 & 2): does not blame later step for earlier error and distinguishes earlier unevaluated step", () => {
    const seq = analyzeActionSequence([
      createStepEvaluationRecord({
        actionId: "a1",
        sequenceNumber: 1,
        inputEvidence: "Prose note",
        evaluationStatus: STEP_EVALUATION_STATUS.NOT_EVALUATED,
      }),
      createStepEvaluationRecord({
        actionId: "a2",
        sequenceNumber: 2,
        inputEvidence: "2x = 14",
        evaluationStatus: STEP_EVALUATION_STATUS.INCORRECT,
        errorClassification: "transposition_sign_flip",
        violatedRequirement: "transposition_sign_flip",
      }),
      createStepEvaluationRecord({
        actionId: "a3",
        sequenceNumber: 3,
        inputEvidence: "x = 7",
        evaluationStatus: STEP_EVALUATION_STATUS.INCORRECT,
        errorClassification: "propagated_error",
      }),
    ]);

    expect(seq.firstErrorActionId).toBe("a2");
    expect(seq.sequencePosition).toBe(2);
    expect(seq.firstMissingEvidenceIndex).toBe(0);
    expect(seq.evidenceSufficiency).toBe("partial");
    expect(seq.limitations.length).toBe(1);
  });

  it("3.3 (Biology sequence): identifies earliest out-of-order stage while preserving earlier correct stages", () => {
    const res = universalEvaluationCoordinator.evaluate({
      submission: {
        submissionId: "sub_bio_seq",
        answer: "Prophase -> Anaphase -> Metaphase -> Telophase",
      },
      question: {
        id: "q_bio_mitosis",
        subject: "Biology",
        q: "Order mitosis",
        expectedSequence: ["Prophase", "Metaphase", "Anaphase", "Telophase"],
      },
    });

    expect(res.isCorrect).toBe(false);
    expect(res.firstInvalidActionIndex).toBe(1);
    expect(res.sequenceAnalysis.sequencePosition).toBe(2);
    expect(res.sequenceAnalysis.previousCorrectActions.length).toBe(1);
    expect(res.sequenceAnalysis.errorClassification).toBe("sequence_order_error");
  });

  it("3.3 (Physics multi-step): localizes arithmetic step error separately from valid setup", () => {
    const res = universalEvaluationCoordinator.evaluate({
      submission: {
        submissionId: "sub_phys_steps",
        answer: "25 m/s",
        work: "100 / 5\n25",
      },
      question: {
        id: "q_phys_steps",
        subject: "Physics",
        q: "Calculate speed for 100 m in 5 s",
        ans: "20 m/s",
      },
    });

    expect(res.isCorrect).toBe(false);
    expect(res.sequenceAnalysis.previousCorrectActions.length).toBe(1);
    expect(res.sequenceAnalysis.sequencePosition).toBe(2);
    expect(res.sequenceAnalysis.errorClassification).toBe("invalid_arithmetic_step");
  });
});
