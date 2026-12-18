/**
 * Biology Deterministic Evaluator Adapter (Phase 2)
 * Evaluates scientific terminology, partial concept coverage, process sequence order, and diagram labels.
 */

import { evaluateAnswer } from "../../../utils/grader.js";
import { GRADE_STATUS } from "../../contracts/EvaluationResultContract.js";
import { createStepEvaluationRecord, STEP_EVALUATION_STATUS } from "../StepEvaluationModel.js";

export class BiologyEvaluatorAdapter {
  constructor() {
    this.id = "bio_deterministic_v1";
    this.version = "1.0.0";
  }

  evaluate(request) {
    const { question, originalAnswer, originalWork } = request;
    const ans = String(originalAnswer || "").trim();
    const expected = question.ans ?? question.answer ?? question.correctAnswer ?? "";

    if (!ans) {
      return {
        isCorrect: false,
        grade: GRADE_STATUS.BLANK,
        studentAnswer: originalAnswer,
        userWork: originalWork,
        correctAnswer: String(expected || ""),
        evaluationState: "incomplete",
        requirementsEvaluated: ["response_provided"],
        requirementsSatisfied: [],
        requirementsViolated: ["response_provided"],
        missingRequirements: ["response_provided"],
        evidenceSufficient: false,
      };
    }

    const requirementsEvaluated = [];
    const requirementsSatisfied = [];
    const requirementsViolated = [];
    const missingRequirements = [];

    // 1. Biological process sequence ordering (when question.expectedSequence is provided)
    if (Array.isArray(question.expectedSequence) && question.expectedSequence.length > 0) {
      requirementsEvaluated.push("process_sequence");
      const studentSeq = ans
        .split(/[\n,->→]+/)
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean);
      const expectedSeq = question.expectedSequence.map((s) => String(s).trim().toLowerCase());
      const exactOrder =
        studentSeq.length === expectedSeq.length &&
        expectedSeq.every((step, idx) => studentSeq[idx] === step);
      if (exactOrder) {
        requirementsSatisfied.push("process_sequence");
      } else {
        requirementsViolated.push("process_sequence");
        missingRequirements.push("correct_sequence_order");
      }

      const stepRecords = expectedSeq.map((expStep, idx) => {
        const stuStep = studentSeq[idx] || "";
        const ok = stuStep === expStep;
        return createStepEvaluationRecord({
          submissionId: request.submissionId,
          sequenceNumber: idx + 1,
          actionType: "sequence_step",
          inputEvidence: stuStep,
          expectedRequirement: expStep,
          evaluationStatus: !stuStep
            ? STEP_EVALUATION_STATUS.INCOMPLETE
            : ok
            ? STEP_EVALUATION_STATUS.CORRECT
            : STEP_EVALUATION_STATUS.INCORRECT,
          correctness: stuStep ? ok : null,
          errorClassification: stuStep && !ok ? "sequence_order_error" : null,
          violatedRequirement: stuStep && !ok ? `expected_${expStep}` : null,
          explanation: stuStep && !ok ? `Expected '${expStep}' at position ${idx + 1}, got '${stuStep}'.` : null,
          evaluatorId: this.id,
          evaluatorVersion: this.version,
        });
      });

      return {
        isCorrect: exactOrder,
        grade: exactOrder ? GRADE_STATUS.CORRECT : GRADE_STATUS.INCORRECT,
        studentAnswer: originalAnswer,
        userWork: originalWork,
        correctAnswer: question.expectedSequence.join(" → "),
        evaluationState: exactOrder ? "correct" : "incorrect",
        requirementsEvaluated,
        requirementsSatisfied,
        requirementsViolated,
        missingRequirements,
        actionEvaluations: stepRecords,
        firstInvalidActionIndex: stepRecords.findIndex((r) => r.correctness === false),
        evidenceSufficient: true,
        method: "biology_sequence_check",
      };
    }

    // 2. Multi-concept / terminology criteria (supports partial correctness)
    const reqTerms = Array.isArray(question.requiredConcepts) ? question.requiredConcepts : [];
    if (reqTerms.length > 0) {
      const combined = `${ans} ${originalWork}`.toLowerCase();
      const matched = [];
      const missing = [];
      for (const term of reqTerms) {
        const critId = `term:${term}`;
        requirementsEvaluated.push(critId);
        if (combined.includes(String(term).toLowerCase())) {
          matched.push(term);
          requirementsSatisfied.push(critId);
        } else {
          missing.push(term);
          requirementsViolated.push(critId);
          missingRequirements.push(term);
        }
      }

      const allMatched = missing.length === 0;
      const someMatched = matched.length > 0 && !allMatched;

      return {
        isCorrect: allMatched,
        grade: allMatched
          ? GRADE_STATUS.CORRECT
          : someMatched
          ? GRADE_STATUS.PARTIAL
          : GRADE_STATUS.INCORRECT,
        studentAnswer: originalAnswer,
        userWork: originalWork,
        correctAnswer: String(expected || reqTerms.join(", ")),
        matchedConcepts: matched,
        missingConcepts: missing,
        partialInfo: someMatched
          ? {
              matchedCount: matched.length,
              totalRequired: reqTerms.length,
              percent: Math.round((matched.length / reqTerms.length) * 100),
            }
          : null,
        evaluationState: allMatched
          ? "correct"
          : someMatched
          ? "partially_correct"
          : "incorrect",
        requirementsEvaluated,
        requirementsSatisfied,
        requirementsViolated,
        missingRequirements,
        evidenceSufficient: true,
        method: "biology_terminology_criteria",
      };
    }

    // 3. Standard deterministic / diagram-label fallback via grader.js
    const raw = evaluateAnswer(originalAnswer, question, originalWork);
    requirementsEvaluated.push("terminology_match");
    if (raw.isCorrect) requirementsSatisfied.push("terminology_match");
    else requirementsViolated.push("terminology_match");

    return {
      isCorrect: Boolean(raw.isCorrect),
      grade: raw.grade || (raw.isCorrect ? GRADE_STATUS.CORRECT : GRADE_STATUS.INCORRECT),
      studentAnswer: originalAnswer,
      userWork: originalWork,
      correctAnswer: raw.correctAnswer || String(expected || ""),
      evaluationState:
        raw.grade === GRADE_STATUS.PARTIAL
          ? "partially_correct"
          : raw.isCorrect
          ? "correct"
          : "incorrect",
      requirementsEvaluated,
      requirementsSatisfied,
      requirementsViolated,
      missingRequirements,
      evidenceSufficient: raw.grade !== GRADE_STATUS.UNGRADABLE,
      method: raw.answerEvaluation?.method || "biology_deterministic",
    };
  }
}
