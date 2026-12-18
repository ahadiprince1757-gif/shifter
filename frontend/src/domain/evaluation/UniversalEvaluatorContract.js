/**
 * Universal Evaluation Contract (Phase 2)
 *
 * Defines the shared request & criterion model for all subject adapters.
 */

export const EVALUATION_MODES = Object.freeze({
  SEQUENTIAL: "sequential",
  RETROSPECTIVE: "retrospective",
});

export const UNIVERSAL_EVALUATION_STATES = Object.freeze({
  CORRECT: "correct",
  INCORRECT: "incorrect",
  PARTIALLY_CORRECT: "partially_correct",
  INCOMPLETE: "incomplete",
  NOT_EVALUATED: "not_evaluated",
  INSUFFICIENT_EVIDENCE: "insufficient_evidence",
});

export function normalizeSubjectKey(subject) {
  const s = String(subject || "").trim().toLowerCase();
  if (!s) return "general";
  if (s === "math" || s === "maths" || s.startsWith("math")) return "mathematics";
  if (s === "chem" || s.startsWith("chem")) return "chemistry";
  if (s === "phys" || s.startsWith("phys")) return "physics";
  if (s === "eng" || s.startsWith("eng") || s.includes("language")) return "english";
  if (s === "bio" || s.startsWith("bio")) return "biology";
  return s;
}

export function createEvaluationCriterion({
  criterionId,
  skillId = null,
  description = "",
  expected = null,
  target = "final_answer",
  method = "deterministic",
  mandatory = true,
  acceptedVariations = [],
}) {
  return Object.freeze({
    criterionId: String(criterionId || "criterion"),
    skillId: skillId || null,
    description: String(description || ""),
    expected,
    target,
    method,
    mandatory: Boolean(mandatory),
    acceptedVariations: Array.isArray(acceptedVariations) ? [...acceptedVariations] : [],
  });
}

export function createEvaluationRequest({
  submission = {},
  question = {},
  actions = [],
  currentAction = null,
  previousActions = [],
  mode = EVALUATION_MODES.RETROSPECTIVE,
  criteria = null,
  evaluatorVersion = "1.0.0",
} = {}) {
  const subjectId = normalizeSubjectKey(
    submission.subjectId || question.subject || question.subjectId || "general"
  );
  const questionCriteria = Array.isArray(criteria)
    ? criteria
    : Array.isArray(question.evaluationCriteria)
    ? question.evaluationCriteria.map(createEvaluationCriterion)
    : [];

  return Object.freeze({
    submissionId: submission.submissionId || null,
    questionId: submission.questionId ?? question.id ?? null,
    subjectId,
    topicId: submission.topicId || question.topic || null,
    skillId: submission.skillId || question.skillId || question.skill_id || null,
    subskillId: submission.subskillId || question.subskillId || null,
    question,
    originalAnswer: String(submission.answer ?? submission.studentAnswer ?? ""),
    originalWork: String(submission.work ?? submission.userWork ?? ""),
    actions: Array.isArray(actions) ? actions : [],
    currentAction,
    previousActions: Array.isArray(previousActions) ? previousActions : [],
    mode: mode === EVALUATION_MODES.SEQUENTIAL ? EVALUATION_MODES.SEQUENTIAL : EVALUATION_MODES.RETROSPECTIVE,
    criteria: questionCriteria,
    evaluatorVersion,
  });
}
