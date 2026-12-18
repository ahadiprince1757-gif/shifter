/**
 * Evaluation Result Contract
 *
 * Models the output of LocalEvaluator.
 * Separates correctness determination from cognitive error diagnosis.
 */

export const GRADE_STATUS = Object.freeze({
  CORRECT: "correct",
  INCORRECT: "incorrect",
  PARTIAL: "partial",
  BLANK: "blank",
  UNGRADABLE: "ungradable",
});

export function createEvaluationResult({
  isCorrect = false,
  grade = GRADE_STATUS.INCORRECT,
  studentAnswer = "",
  userWork = "",
  correctAnswer = "",
  solution = "",
  steps = [],
  partialInfo = null,
  analysis = null,
  matchedConcepts = [],
  missingConcepts = [],
  questionWhy = "",
  method = "deterministic",
  confidence = 1.0,
  evaluationState = null,
  isFormCompliant = true,
  isWorkCorrect = null,
  firstInvalidStepIndex = -1,
  reasoningValidity = "not_evaluated",
  missingRequirements = [],
  evaluationId = null,
  actionId = null,
  evaluatedAt = null,
  requirementEvaluated = null,
  evidenceSufficient = null,
  submissionId = null,
  evaluatorId = null,
  evaluatorVersion = null,
  evaluationMode = "retrospective",
  requirementsEvaluated = [],
  requirementsSatisfied = [],
  requirementsViolated = [],
  actionEvaluations = [],
  firstInvalidActionIndex = -1,
  sequenceAnalysis = null,
}) {
  return {
    isCorrect: Boolean(isCorrect),
    grade: Object.values(GRADE_STATUS).includes(grade) ? grade : (isCorrect ? GRADE_STATUS.CORRECT : GRADE_STATUS.INCORRECT),
    studentAnswer: String(studentAnswer || ""),
    userWork: String(userWork || ""),
    correctAnswer: String(correctAnswer || ""),
    solution: String(solution || ""),
    steps: Array.isArray(steps) ? steps.map(String) : [],
    partialInfo: partialInfo && typeof partialInfo === "object" ? {
      matchedCount: Number(partialInfo.matchedCount || 0),
      totalRequired: Number(partialInfo.totalRequired || 0),
      percent: Number(partialInfo.percent || 0),
    } : null,
    analysis: analysis && typeof analysis === "object" ? analysis : null,
    matchedConcepts: Array.isArray(matchedConcepts) ? matchedConcepts : [],
    missingConcepts: Array.isArray(missingConcepts) ? missingConcepts : [],
    questionWhy: String(questionWhy || ""),
    method: String(method || "deterministic"),
    confidence: Number(confidence || 1.0),
    evaluationState:
      evaluationState ||
      (grade === GRADE_STATUS.BLANK
        ? "INCOMPLETE"
        : grade === GRADE_STATUS.UNGRADABLE
        ? "INCONCLUSIVE"
        : grade === GRADE_STATUS.PARTIAL
        ? "PARTIALLY_CORRECT"
        : isCorrect
        ? "CORRECT"
        : "INCORRECT"),
    isFormCompliant: isFormCompliant !== false,
    isWorkCorrect: typeof isWorkCorrect === "boolean" ? isWorkCorrect : null,
    firstInvalidStepIndex: Number.isInteger(firstInvalidStepIndex) ? firstInvalidStepIndex : -1,
    reasoningValidity: String(reasoningValidity || "not_evaluated"),
    missingRequirements: Array.isArray(missingRequirements) ? missingRequirements.map(String) : [],
    evaluationId: evaluationId || `eval_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    actionId: actionId || null,
    evaluatedAt: evaluatedAt || new Date().toISOString(),
    requirementEvaluated: requirementEvaluated || null,
    evidenceSufficient:
      typeof evidenceSufficient === "boolean"
        ? evidenceSufficient
        : grade !== GRADE_STATUS.UNGRADABLE,
    submissionId: submissionId || null,
    evaluatorId: evaluatorId || null,
    evaluatorVersion: evaluatorVersion || null,
    evaluationMode: evaluationMode || "retrospective",
    requirementsEvaluated: Array.isArray(requirementsEvaluated) ? [...requirementsEvaluated] : [],
    requirementsSatisfied: Array.isArray(requirementsSatisfied) ? [...requirementsSatisfied] : [],
    requirementsViolated: Array.isArray(requirementsViolated) ? [...requirementsViolated] : [],
    actionEvaluations: Array.isArray(actionEvaluations) ? [...actionEvaluations] : [],
    firstInvalidActionIndex: Number.isInteger(firstInvalidActionIndex) ? firstInvalidActionIndex : -1,
    sequenceAnalysis: sequenceAnalysis && typeof sequenceAnalysis === "object" ? sequenceAnalysis : null,
  };
}

export function validateEvaluationResult(res) {
  if (!res || typeof res !== "object") {
    throw new Error("[EvaluationResult] Invalid evaluation result object");
  }
  if (typeof res.isCorrect !== "boolean") {
    throw new Error("[EvaluationResult] isCorrect must be a boolean");
  }
  if (!Object.values(GRADE_STATUS).includes(res.grade)) {
    throw new Error(`[EvaluationResult] Invalid grade: ${res.grade}`);
  }
  if (typeof res.userWork !== "string") {
    throw new Error("[EvaluationResult] userWork must be preserved as string");
  }
  return true;
}
