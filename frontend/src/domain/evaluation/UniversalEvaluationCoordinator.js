/**
 * Universal Evaluation Coordinator (Phase 2)
 *
 * Orchestrates deterministic subject-specific evaluation without embedding
 * subject-specific grading rules in the coordinator itself.
 */

import { EvaluatorRegistry } from "./EvaluatorRegistry.js";
import {
  createEvaluationRequest,
  normalizeSubjectKey,
} from "./UniversalEvaluatorContract.js";
import {
  createEvaluationResult,
  GRADE_STATUS,
  validateEvaluationResult,
} from "../contracts/EvaluationResultContract.js";
import { analyzeActionSequence } from "./SequenceAnalyzer.js";

export class UniversalEvaluationCoordinator {
  constructor(registry = new EvaluatorRegistry()) {
    this.registry = registry;
  }

  evaluate(rawRequest = {}) {
    const request =
      rawRequest && rawRequest.subjectId && rawRequest.question
        ? rawRequest
        : createEvaluationRequest(rawRequest);

    if (!request.question || typeof request.question !== "object") {
      throw new Error("[UniversalEvaluationCoordinator] Invalid evaluation request: question is required");
    }

    const subjectKey = normalizeSubjectKey(request.subjectId);
    const adapter = this.registry.get(subjectKey) || this.registry.get("general");

    if (!adapter) {
      return createEvaluationResult({
        isCorrect: false,
        grade: GRADE_STATUS.UNGRADABLE,
        studentAnswer: request.originalAnswer,
        userWork: request.originalWork,
        correctAnswer: String(request.question.ans || request.question.answer || ""),
        submissionId: request.submissionId,
        evaluatorId: "unsupported_subject",
        evaluatorVersion: request.evaluatorVersion || "1.0.0",
        evaluationMode: request.mode,
        evaluationState: "not_evaluated",
        evidenceSufficient: false,
        method: "unsupported_subject",
      });
    }

    const result = adapter.evaluate(request);
    if (!result || typeof result !== "object") {
      throw new Error(`[UniversalEvaluationCoordinator] Adapter '${adapter.id || subjectKey}' returned invalid output`);
    }

    const rawActionEvals = Array.isArray(result.actionEvaluations) ? result.actionEvaluations : [];
    const seqAnalysis = result.sequenceAnalysis || (rawActionEvals.length > 0 ? analyzeActionSequence(rawActionEvals) : null);
    const firstInvalidIdx =
      Number.isInteger(result.firstInvalidActionIndex) && result.firstInvalidActionIndex >= 0
        ? result.firstInvalidActionIndex
        : seqAnalysis?.firstErrorIndex ?? -1;

    const normalized = createEvaluationResult({
      ...result,
      submissionId: result.submissionId ?? request.submissionId,
      evaluatorId: result.evaluatorId || adapter.id || subjectKey,
      evaluatorVersion: result.evaluatorVersion || adapter.version || request.evaluatorVersion || "1.0.0",
      evaluationMode: result.evaluationMode || request.mode,
      studentAnswer: result.studentAnswer ?? request.originalAnswer,
      userWork: result.userWork ?? request.originalWork,
      firstInvalidActionIndex: firstInvalidIdx,
      sequenceAnalysis: seqAnalysis,
    });

    validateEvaluationResult(normalized);
    return normalized;
  }
}
