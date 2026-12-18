/**
 * Universal Step Evaluation Model (Phase 3.1)
 *
 * Shared, subject-agnostic representation of an individual learner action's evaluation.
 * Distinguishes correct, incorrect, partially_correct, incomplete, not_evaluated, and insufficient_evidence.
 */

export const STEP_EVALUATION_STATUS = Object.freeze({
  CORRECT: "correct",
  INCORRECT: "incorrect",
  PARTIALLY_CORRECT: "partially_correct",
  INCOMPLETE: "incomplete",
  NOT_EVALUATED: "not_evaluated",
  INSUFFICIENT_EVIDENCE: "insufficient_evidence",
});

export function createStepEvaluationRecord({
  actionId = null,
  submissionId = null,
  sequenceNumber = 1,
  actionType = "step_entry",
  inputEvidence = "",
  expectedRequirement = null,
  evaluationStatus = STEP_EVALUATION_STATUS.NOT_EVALUATED,
  correctness = null,
  errorClassification = null,
  violatedRequirement = null,
  explanationCode = null,
  explanation = null,
  evaluatorId = null,
  evaluatorVersion = "1.0.0",
  evidenceReferences = [],
} = {}) {
  const status = Object.values(STEP_EVALUATION_STATUS).includes(evaluationStatus)
    ? evaluationStatus
    : STEP_EVALUATION_STATUS.NOT_EVALUATED;

  // Missing or unevaluated evidence must never be marked incorrect
  const resolvedCorrectness =
    status === STEP_EVALUATION_STATUS.CORRECT
      ? true
      : status === STEP_EVALUATION_STATUS.INCORRECT
      ? false
      : typeof correctness === "boolean"
      ? correctness
      : null;

  return Object.freeze({
    actionId: actionId || `act_${submissionId || "sub"}_${sequenceNumber}`,
    submissionId: submissionId || null,
    sequenceNumber: Number.isInteger(sequenceNumber) ? sequenceNumber : 1,
    actionType: String(actionType || "step_entry"),
    inputEvidence: String(inputEvidence ?? ""),
    expectedRequirement: expectedRequirement || null,
    evaluationStatus: status,
    correctness: resolvedCorrectness,
    errorClassification: resolvedCorrectness === false ? errorClassification || null : null,
    violatedRequirement: resolvedCorrectness === false ? violatedRequirement || null : null,
    explanationCode: explanationCode || null,
    explanation: explanation || null,
    evaluatorId: evaluatorId || null,
    evaluatorVersion: String(evaluatorVersion || "1.0.0"),
    evidenceReferences: Array.isArray(evidenceReferences) ? [...evidenceReferences] : [],
  });
}

export function mapParsedStepsToStepRecords({
  steps = [],
  submissionId = null,
  evaluatorId = null,
  evaluatorVersion = "1.0.0",
}) {
  return (Array.isArray(steps) ? steps : []).map((s, idx) =>
    createStepEvaluationRecord({
      actionId: `act_${submissionId || "sub"}_${idx + 1}`,
      submissionId,
      sequenceNumber: idx + 1,
      actionType: s.operation || "step_entry",
      inputEvidence: s.raw || "",
      expectedRequirement: s.domain || null,
      evaluationStatus:
        s.isValid === true
          ? STEP_EVALUATION_STATUS.CORRECT
          : s.isValid === false
          ? STEP_EVALUATION_STATUS.INCORRECT
          : STEP_EVALUATION_STATUS.NOT_EVALUATED,
      correctness: typeof s.isValid === "boolean" ? s.isValid : null,
      errorClassification: s.ruleViolated || null,
      violatedRequirement: s.ruleViolated || null,
      explanation: s.explanation || null,
      evaluatorId,
      evaluatorVersion,
    })
  );
}
