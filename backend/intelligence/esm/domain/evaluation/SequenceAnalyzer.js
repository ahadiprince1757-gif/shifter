/**
 * Deterministic Sequence Analyzer & First Demonstrable Error Identifier (Phase 3.4)
 *
 * Rules:
 * 1. Never blame a later action for an earlier established error.
 * 2. Never classify not_evaluated / insufficient_evidence as incorrect.
 * 3. Preserve preceding correct actions even when final answer is wrong.
 * 4. Distinguish first incorrect action from first missing/unevaluable evidence.
 */

import { STEP_EVALUATION_STATUS } from "./StepEvaluationModel.js";

export function analyzeActionSequence(actionEvaluations = []) {
  const ordered = [...(Array.isArray(actionEvaluations) ? actionEvaluations : [])].sort(
    (a, b) => (a.sequenceNumber ?? a.index ?? 0) - (b.sequenceNumber ?? b.index ?? 0)
  );

  if (ordered.length === 0) {
    return Object.freeze({
      firstErrorActionId: null,
      firstErrorIndex: -1,
      sequencePosition: null,
      errorClassification: null,
      violatedRequirement: null,
      explanation: null,
      supportingEvidence: [],
      previousCorrectActions: [],
      firstMissingEvidenceIndex: -1,
      evidenceSufficiency: "insufficient",
      limitations: ["No step-level actions were available for sequence analysis."],
    });
  }

  const previousCorrectActions = [];
  const limitations = [];
  let firstMissingEvidenceIndex = -1;
  let firstError = null;
  let firstErrorIdx = -1;

  for (let i = 0; i < ordered.length; i += 1) {
    const step = ordered[i];
    const status = step.evaluationStatus || step.status || STEP_EVALUATION_STATUS.NOT_EVALUATED;

    if (status === STEP_EVALUATION_STATUS.CORRECT) {
      previousCorrectActions.push({
        actionId: step.actionId || null,
        sequenceNumber: step.sequenceNumber ?? i + 1,
        inputEvidence: step.inputEvidence ?? step.raw ?? "",
      });
      continue;
    }

    if (
      status === STEP_EVALUATION_STATUS.NOT_EVALUATED ||
      status === STEP_EVALUATION_STATUS.INSUFFICIENT_EVIDENCE ||
      status === STEP_EVALUATION_STATUS.INCOMPLETE
    ) {
      if (firstMissingEvidenceIndex === -1) {
        firstMissingEvidenceIndex = i;
      }
      limitations.push(
        `Action ${step.sequenceNumber ?? i + 1} (${step.inputEvidence || step.raw || "step"}) could not be definitively evaluated (${status}).`
      );
      continue;
    }

    if (status === STEP_EVALUATION_STATUS.INCORRECT || step.correctness === false) {
      firstError = step;
      firstErrorIdx = i;
      break;
    }
  }

  const hasEvaluated = ordered.some((s) => {
    const st = s.evaluationStatus || s.status;
    return st === STEP_EVALUATION_STATUS.CORRECT || st === STEP_EVALUATION_STATUS.INCORRECT;
  });

  const evidenceSufficiency = !hasEvaluated
    ? "insufficient"
    : firstMissingEvidenceIndex !== -1 && (firstErrorIdx === -1 || firstMissingEvidenceIndex < firstErrorIdx)
    ? "partial"
    : "sufficient";

  return Object.freeze({
    firstErrorActionId: firstError?.actionId || null,
    firstErrorIndex: firstErrorIdx,
    sequencePosition: firstError ? firstError.sequenceNumber ?? firstErrorIdx + 1 : null,
    errorClassification: firstError?.errorClassification || firstError?.ruleViolated || null,
    violatedRequirement: firstError?.violatedRequirement || firstError?.ruleViolated || null,
    explanation: firstError?.explanation || null,
    supportingEvidence: firstError
      ? [
          {
            actionId: firstError.actionId || null,
            inputEvidence: firstError.inputEvidence ?? firstError.raw ?? "",
            evidenceReferences: firstError.evidenceReferences || [],
          },
        ]
      : [],
    previousCorrectActions,
    firstMissingEvidenceIndex,
    evidenceSufficiency,
    limitations,
  });
}
