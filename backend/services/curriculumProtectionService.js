/**
 * Curriculum & Question Intelligence Protection Service (Phase 5)
 *
 * Separates downloadable learning content from protected assessment intelligence,
 * enforces server-authoritative question resolution, and tracks curriculum/evaluator
 * version compatibility for delayed offline submissions.
 */

const CURRENT_CURRICULUM_VERSION = "1.0.0";
const CURRENT_EVALUATOR_VERSION = "1.0.0";

const PROTECTED_QUESTION_FIELDS = Object.freeze([
  "ans",
  "answer",
  "Answer",
  "a",
  "A",
  "A1",
  "sol",
  "Solution",
  "soln",
  "acceptedAnswers",
  "evaluationCriteria",
  "requiredConcepts",
  "expectedSequence",
  "misconceptionSignatures",
  "forbiddenConfusions",
  "probe",
  "repairRules",
]);

function stripProtectedFieldsFromQuestion(q) {
  if (!q || typeof q !== "object") return q;
  const safe = {};
  for (const [k, v] of Object.entries(q)) {
    if (!PROTECTED_QUESTION_FIELDS.includes(k)) {
      safe[k] = v;
    }
  }
  return safe;
}

/**
 * Produces a downloadable offline-safe topic bundle containing learning content
 * (notes, question stems, options, public explanations, skillId/subtopicId)
 * without distributing proprietary evaluation criteria or diagnostic signatures.
 */
function buildDownloadableTopicBundle(topicObj, curriculumVersion = CURRENT_CURRICULUM_VERSION) {
  if (!topicObj || typeof topicObj !== "object") return null;
  const qs = Array.isArray(topicObj.qs)
    ? topicObj.qs.map(stripProtectedFieldsFromQuestion)
    : [];
  return {
    id: topicObj.id || null,
    curriculum_id: topicObj.curriculum_id || null,
    chapter_id: topicObj.chapter_id || null,
    topic: topicObj.topic || null,
    notes: Array.isArray(topicObj.notes) ? [...topicObj.notes] : topicObj.notes || [],
    qs,
    curriculum_version: topicObj.curriculum_version || curriculumVersion,
  };
}

/**
 * Resolves the canonical question strictly from trusted server sources,
 * ignoring any client-supplied expected answer or evaluation criteria.
 */
async function resolveAuthoritativeQuestion({
  parsed,
  body = {},
  resolveQuestion,
} = {}) {
  // Never trust client-supplied ans or evaluationCriteria
  const sanitizedBody = { ...body };
  for (const field of PROTECTED_QUESTION_FIELDS) {
    delete sanitizedBody[field];
  }

  const question =
    typeof resolveQuestion === "function"
      ? await resolveQuestion(parsed, sanitizedBody)
      : null;

  if (!question) {
    return {
      question: null,
      curriculum_version: CURRENT_CURRICULUM_VERSION,
      evaluator_version: CURRENT_EVALUATOR_VERSION,
      version_mismatch: false,
    };
  }

  const serverCurriculumVersion =
    question.curriculumVersion || question.curriculum_version || CURRENT_CURRICULUM_VERSION;
  const clientCurriculumVersion =
    body.curriculum_version || body.curriculumVersion || body.content_version || null;

  const versionMismatch =
    Boolean(clientCurriculumVersion) && clientCurriculumVersion !== serverCurriculumVersion;

  return {
    question,
    curriculum_version: serverCurriculumVersion,
    evaluator_version: CURRENT_EVALUATOR_VERSION,
    client_curriculum_version: clientCurriculumVersion,
    version_mismatch: versionMismatch,
  };
}

module.exports = {
  CURRENT_CURRICULUM_VERSION,
  CURRENT_EVALUATOR_VERSION,
  PROTECTED_QUESTION_FIELDS,
  stripProtectedFieldsFromQuestion,
  buildDownloadableTopicBundle,
  resolveAuthoritativeQuestion,
};
