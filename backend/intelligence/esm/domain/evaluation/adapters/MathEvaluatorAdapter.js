/**
 * Mathematics Deterministic Evaluator Adapter (Phase 2)
 * Reuses grader.js + stepEvaluator.js for both sequential and retrospective modes.
 */

import { evaluateAnswer } from "../../../utils/grader.js";
import { evaluateWorkingSteps } from "../stepEvaluator.js";
import { GRADE_STATUS } from "../../contracts/EvaluationResultContract.js";
import { EVALUATION_MODES } from "../UniversalEvaluatorContract.js";
import { mapParsedStepsToStepRecords } from "../StepEvaluationModel.js";

export class MathEvaluatorAdapter {
  constructor() {
    this.id = "math_deterministic_v1";
    this.version = "1.0.0";
  }

  evaluate(request) {
    const { question, originalAnswer, originalWork, mode, currentAction, previousActions } = request;

    // Sequential mode: evaluate single incoming action in context of prior actions
    if (mode === EVALUATION_MODES.SEQUENTIAL && currentAction) {
      const combinedWork = [...previousActions, currentAction]
        .map((a) => String(a?.content || "").trim())
        .filter(Boolean)
        .join("\n");
      const stepEval = evaluateWorkingSteps(combinedWork, question, originalAnswer);
      const lastStep = stepEval.steps[stepEval.steps.length - 1] || null;
      const isStepValid = lastStep ? lastStep.isValid !== false : true;
      const violated = !isStepValid ? [lastStep.ruleViolated || "invalid_step"] : [];

      return {
        isCorrect: isStepValid,
        grade: isStepValid ? GRADE_STATUS.CORRECT : GRADE_STATUS.INCORRECT,
        studentAnswer: String(currentAction.content || ""),
        userWork: combinedWork,
        correctAnswer: String(question.ans || question.answer || ""),
        evaluationState: isStepValid ? "correct" : "incorrect",
        isWorkCorrect: stepEval.isWorkCorrect,
        firstInvalidStepIndex: stepEval.firstInvalidStepIndex,
        firstInvalidActionIndex: stepEval.firstInvalidStepIndex,
        requirementsEvaluated: ["step_validity"],
        requirementsSatisfied: isStepValid ? ["step_validity"] : [],
        requirementsViolated: violated,
        actionEvaluations: mapParsedStepsToStepRecords({
          steps: stepEval.steps,
          submissionId: request.submissionId,
          evaluatorId: this.id,
          evaluatorVersion: this.version,
        }),
        evidenceSufficient: lastStep?.isValid !== null,
      };
    }

    // Retrospective mode: full response + ordered working evaluation
    const raw = evaluateAnswer(originalAnswer, question, originalWork);
    const stepEval = evaluateWorkingSteps(originalWork, question, originalAnswer);

    const requirementsEvaluated = ["final_answer"];
    const requirementsSatisfied = [];
    const requirementsViolated = [];
    const missingRequirements = [];

    if (raw.isAnswerCorrect) requirementsSatisfied.push("final_answer");
    else requirementsViolated.push("final_answer");

    if (raw.isFormCompliant === false) {
      requirementsEvaluated.push("required_form");
      requirementsViolated.push("required_form");
      missingRequirements.push("required_form");
    }

    if (originalWork && originalWork.trim()) {
      requirementsEvaluated.push("method_validity");
      if (stepEval.isWorkCorrect === false || raw.isWorkCorrect === false) {
        requirementsViolated.push(stepEval.ruleViolated || "method_validity");
      } else if (stepEval.isWorkCorrect === true) {
        requirementsSatisfied.push("method_validity");
      }
    }

    const evalState =
      raw.grade === GRADE_STATUS.BLANK
        ? "incomplete"
        : raw.grade === GRADE_STATUS.UNGRADABLE
        ? "not_evaluated"
        : raw.grade === GRADE_STATUS.PARTIAL
        ? "partially_correct"
        : raw.isCorrect && stepEval.isWorkCorrect !== false
        ? "correct"
        : "incorrect";

    return {
      isCorrect: Boolean(raw.isCorrect),
      grade: raw.grade || (raw.isCorrect ? GRADE_STATUS.CORRECT : GRADE_STATUS.INCORRECT),
      studentAnswer: originalAnswer,
      userWork: originalWork,
      correctAnswer: raw.correctAnswer || "",
      solution: raw.solution || "",
      steps: raw.steps || [],
      matchedConcepts: raw.matchedConcepts || [],
      missingConcepts: raw.missingConcepts || [],
      partialInfo: raw.partialInfo || null,
      analysis: raw.analysis || null,
      evaluationState: evalState,
      isFormCompliant: raw.isFormCompliant !== false,
      isWorkCorrect: stepEval.isWorkCorrect ?? raw.isWorkCorrect ?? null,
      firstInvalidStepIndex: stepEval.firstInvalidStepIndex,
      firstInvalidActionIndex: stepEval.firstInvalidStepIndex,
      reasoningValidity: raw.knowledgeModel?.reasoningValidity || "not_evaluated",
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
      method: raw.answerEvaluation?.method || "deterministic",
      confidence: raw.answerEvaluation?.confidence ?? 1.0,
    };
  }
}
