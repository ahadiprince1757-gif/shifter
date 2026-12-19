/**
 * Chemistry Deterministic Evaluator Adapter (Phase 2)
 * Evaluates molar mass / stoichiometry steps, formula/equation matching, and units.
 */

import { evaluateAnswer } from "../../../utils/grader.js";
import { evaluateWorkingSteps } from "../stepEvaluator.js";
import { compareQuantities, normalizeQuantity } from "../../../diagnostics/evidence/quantityUnitNormalizer.js";
import { GRADE_STATUS } from "../../contracts/EvaluationResultContract.js";
import { mapParsedStepsToStepRecords } from "../StepEvaluationModel.js";

export class ChemistryEvaluatorAdapter {
  constructor() {
    this.id = "chem_deterministic_v1";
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

    // Unit check when expected answer includes a recognized unit
    const expectedQty = normalizeQuantity(expected);
    const studentQty = normalizeQuantity(originalAnswer);
    let unitOk = true;
    if (expectedQty?.unit) {
      requirementsEvaluated.push("required_unit");
      const cmp = compareQuantities(originalAnswer, expected);
      if (cmp.unitMismatch || !studentQty?.unit) {
        unitOk = false;
        requirementsViolated.push("required_unit");
        missingRequirements.push("required_unit");
      } else if (studentQty?.unit) {
        requirementsSatisfied.push("required_unit");
      }
    }

    // Working / stoichiometry step check (localizes earliest error e.g. 12 + 16*2 vs 12 + 32 = 45)
    if (originalWork && originalWork.trim()) {
      requirementsEvaluated.push("calculation_steps");
      if (stepEval.isWorkCorrect === false) {
        requirementsViolated.push(stepEval.ruleViolated || "calculation_steps");
      } else if (stepEval.isWorkCorrect === true) {
        requirementsSatisfied.push("calculation_steps");
      }
    }

    const finalCorrect = Boolean(raw.isCorrect) && unitOk;
    if (raw.isCorrect) {
      requirementsSatisfied.push("final_answer");
    } else {
      requirementsViolated.push("final_answer");
    }

    const finalAnswerStatus = raw.isCorrect
      ? "correct"
      : !String(originalAnswer || "").trim()
      ? "missing"
      : "incorrect";
    const workingStatus = !(originalWork && originalWork.trim())
      ? "absent"
      : stepEval.isWorkCorrect === true
      ? "valid"
      : stepEval.isWorkCorrect === false
      ? "invalid"
      : "unevaluated";

    return {
      isCorrect: finalCorrect,
      grade: finalCorrect ? GRADE_STATUS.CORRECT : GRADE_STATUS.INCORRECT,
      finalAnswerStatus,
      workingStatus,
      overallResult: finalCorrect
        ? "correct"
        : raw.isCorrect && !unitOk
        ? "partially_correct"
        : raw.grade === GRADE_STATUS.BLANK
        ? "incomplete"
        : "incorrect",
      studentAnswer: originalAnswer,
      userWork: originalWork,
      correctAnswer: raw.correctAnswer || expected,
      solution: raw.solution || "",
      steps: raw.steps || [],
      evaluationState:
        raw.grade === GRADE_STATUS.BLANK
          ? "incomplete"
          : finalCorrect && stepEval.isWorkCorrect !== false
          ? "correct"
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
      method: raw.answerEvaluation?.method || "chemistry_deterministic",
    };
  }
}
