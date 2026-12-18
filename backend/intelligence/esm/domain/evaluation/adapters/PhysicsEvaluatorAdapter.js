/**
 * Physics Deterministic Evaluator Adapter (Phase 2)
 * Evaluates formula/substitution steps, unit equivalence/omission, and required explanations.
 */

import { evaluateAnswer } from "../../../utils/grader.js";
import { evaluateWorkingSteps } from "../stepEvaluator.js";
import { compareQuantities, normalizeQuantity } from "../../../diagnostics/evidence/quantityUnitNormalizer.js";
import { GRADE_STATUS } from "../../contracts/EvaluationResultContract.js";
import { mapParsedStepsToStepRecords } from "../StepEvaluationModel.js";

export class PhysicsEvaluatorAdapter {
  constructor() {
    this.id = "phys_deterministic_v1";
    this.version = "1.0.0";
  }

  evaluate(request) {
    const { question, originalAnswer, originalWork } = request;
    const expected = String(question.ans || question.answer || question.correctAnswer || "");
    const raw = evaluateAnswer(originalAnswer, question, originalWork);
    const stepEval = evaluateWorkingSteps(originalWork, question, originalAnswer);

    const requirementsEvaluated = ["final_answer"];
    const requirementsSatisfied = [];
    const requirementsViolated = [];
    const missingRequirements = [];

    // Unit check via canonical quantity normalizer (e.g. 36 km/h === 10 m/s, missing unit fails)
    const expectedQty = normalizeQuantity(expected);
    const studentQty = normalizeQuantity(originalAnswer);
    let unitMatched = true;
    let unitEquivalentCorrect = false;
    if (expectedQty?.unit) {
      requirementsEvaluated.push("required_unit");
      const cmp = compareQuantities(originalAnswer, expected);
      if (cmp.equal && !cmp.unitMismatch && studentQty?.unit) {
        unitEquivalentCorrect = true;
        requirementsSatisfied.push("required_unit");
      } else if (cmp.unitMismatch || !studentQty?.unit) {
        unitMatched = false;
        requirementsViolated.push("required_unit");
        missingRequirements.push("required_unit");
      }
    }

    // Optional required explanation concepts
    const reqConcepts = Array.isArray(question.requiredConcepts) ? question.requiredConcepts : [];
    let explanationOk = true;
    if (reqConcepts.length > 0) {
      requirementsEvaluated.push("required_explanation");
      const combined = `${originalAnswer} ${originalWork}`.toLowerCase();
      const missing = reqConcepts.filter((c) => !combined.includes(String(c).toLowerCase()));
      if (missing.length > 0) {
        explanationOk = false;
        requirementsViolated.push("required_explanation");
        missingRequirements.push(...missing);
      } else {
        requirementsSatisfied.push("required_explanation");
      }
    }

    if (originalWork && originalWork.trim()) {
      requirementsEvaluated.push("calculation_steps");
      if (stepEval.isWorkCorrect === false) {
        requirementsViolated.push(stepEval.ruleViolated || "calculation_steps");
      } else if (stepEval.isWorkCorrect === true) {
        requirementsSatisfied.push("calculation_steps");
      }
    }

    const isNumericAndUnitValid = unitMatched && (raw.isCorrect || unitEquivalentCorrect);
    const finalCorrect = Boolean(isNumericAndUnitValid && explanationOk);

    if (finalCorrect) requirementsSatisfied.push("final_answer");
    else requirementsViolated.push("final_answer");

    const isPartial = !finalCorrect && (isNumericAndUnitValid || requirementsSatisfied.length > 0) && reqConcepts.length > 0;

    return {
      isCorrect: finalCorrect,
      grade: finalCorrect
        ? GRADE_STATUS.CORRECT
        : isPartial
        ? GRADE_STATUS.PARTIAL
        : GRADE_STATUS.INCORRECT,
      studentAnswer: originalAnswer,
      userWork: originalWork,
      correctAnswer: raw.correctAnswer || expected,
      solution: raw.solution || "",
      steps: raw.steps || [],
      matchedConcepts: raw.matchedConcepts || [],
      missingConcepts: raw.missingConcepts || [],
      partialInfo: raw.partialInfo || null,
      analysis: raw.analysis || null,
      evaluationState:
        raw.grade === GRADE_STATUS.BLANK
          ? "incomplete"
          : finalCorrect && stepEval.isWorkCorrect !== false
          ? "correct"
          : isPartial
          ? "partially_correct"
          : "incorrect",
      isWorkCorrect: stepEval.isWorkCorrect,
      firstInvalidStepIndex: stepEval.firstInvalidStepIndex,
      firstInvalidActionIndex: stepEval.firstInvalidStepIndex,
      requirementsEvaluated,
      requirementsSatisfied,
      requirementsViolated,
      missingRequirements,
      actionEvaluations: mapParsedStepsToStepRecords({
        steps: stepEval.steps,
        submissionId: request.submissionId,
        evaluatorId: this.id,
        evaluatorVersion: this.version,
      }),
      evidenceSufficient: raw.grade !== GRADE_STATUS.UNGRADABLE,
      method: unitEquivalentCorrect ? "physics_unit_equivalence" : raw.answerEvaluation?.method || "physics_deterministic",
    };
  }
}
