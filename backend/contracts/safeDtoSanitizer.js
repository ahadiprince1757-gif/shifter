/**
 * Safe API Contract Boundary Sanitizer (Phase 2)
 *
 * Ensures backend API responses return learner-facing EvaluationResult and LearningDiagnosis DTOs
 * while stripping backend-internal CandidateFinding traces, internal rule signatures, and strategy internals.
 */

const { AUTHORITY_STATUS } = require("./authorityContract");

function sanitizeClientEvaluationRequest(rawBody = {}) {
  const src = rawBody && typeof rawBody === "object" ? rawBody : {};
  // Strip any client-supplied authoritative criteria, expected answers, or server authority claims
  return {
    submissionId: src.submissionId || src.submission_id || null,
    questionId: src.questionId ?? src.question_id ?? null,
    subjectId: src.subjectId || src.subject_id || null,
    topicId: src.topicId || src.topic_id || null,
    subtopicId: src.subtopicId || src.subtopic_id || null,
    skillId: src.skillId || src.skill_id || null,
    subskillId: src.subskillId || src.subskill_id || null,
    answer: String(src.answer ?? src.studentAnswer ?? src.user_answer ?? ""),
    work: String(src.work ?? src.userWork ?? src.user_work ?? ""),
    actions: Array.isArray(src.actions) ? src.actions : [],
    assistanceEvents: Array.isArray(src.assistanceEvents) ? src.assistanceEvents : [],
    mode: src.mode === "sequential" ? "sequential" : "retrospective",
    clientAuthorityClaim: src.authority_status || src.authorityStatus || null,
  };
}

function sanitizeEvaluationResultForClient(evalResult = {}) {
  if (!evalResult || typeof evalResult !== "object") return null;
  const {
    analysis: _internalAnalysis,
    ...rest
  } = evalResult;

  return {
    evaluationId: rest.evaluationId || null,
    submissionId: rest.submissionId || null,
    actionId: rest.actionId || null,
    isCorrect: Boolean(rest.isCorrect),
    grade: rest.grade || "incorrect",
    evaluationState: rest.evaluationState || null,
    isFormCompliant: rest.isFormCompliant !== false,
    isWorkCorrect: typeof rest.isWorkCorrect === "boolean" ? rest.isWorkCorrect : null,
    firstInvalidStepIndex: Number.isInteger(rest.firstInvalidStepIndex) ? rest.firstInvalidStepIndex : -1,
    firstInvalidActionIndex: Number.isInteger(rest.firstInvalidActionIndex) ? rest.firstInvalidActionIndex : -1,
    requirementsEvaluated: Array.isArray(rest.requirementsEvaluated) ? rest.requirementsEvaluated : [],
    requirementsSatisfied: Array.isArray(rest.requirementsSatisfied) ? rest.requirementsSatisfied : [],
    requirementsViolated: Array.isArray(rest.requirementsViolated) ? rest.requirementsViolated : [],
    missingRequirements: Array.isArray(rest.missingRequirements) ? rest.missingRequirements : [],
    sequenceAnalysis: rest.sequenceAnalysis
      ? {
          sequencePosition: rest.sequenceAnalysis.sequencePosition ?? null,
          violatedRequirement: rest.sequenceAnalysis.violatedRequirement ?? null,
          explanation: rest.sequenceAnalysis.explanation ?? null,
          previousCorrectActions: Array.isArray(rest.sequenceAnalysis.previousCorrectActions)
            ? rest.sequenceAnalysis.previousCorrectActions
            : [],
          evidenceSufficiency: rest.sequenceAnalysis.evidenceSufficiency || "insufficient",
        }
      : null,
    evaluatorVersion: rest.evaluatorVersion || "1.0.0",
    evaluatedAt: rest.evaluatedAt || null,
  };
}

function sanitizeLearningDiagnosisForClient(diag = {}, serverAuthorityStatus = AUTHORITY_STATUS.SERVER_VERIFIED) {
  if (!diag || typeof diag !== "object") return null;
  const safeAuthority =
    serverAuthorityStatus === AUTHORITY_STATUS.SERVER_VERIFIED ||
    serverAuthorityStatus === AUTHORITY_STATUS.SERVER_OVERRIDDEN ||
    serverAuthorityStatus === AUTHORITY_STATUS.INCONCLUSIVE
      ? serverAuthorityStatus
      : AUTHORITY_STATUS.SERVER_VERIFIED;

  return {
    diagnosisId: diag.diagnosisId || null,
    state: diag.state,
    diagnosisStatus: diag.diagnosisStatus || null,
    subject: diag.subject || "general",
    topic: diag.topic || "general",
    subtopicId: diag.subtopicId || null,
    diagnosedSkillId: diag.diagnosedSkillId || diag.skill?.id || null,
    diagnosedSubskillId: diag.diagnosedSubskillId || null,
    violatedRequirement: diag.violatedRequirement || null,
    evidenceSufficiency: diag.evidenceSufficiency || "insufficient",
    skill: diag.skill ? { id: diag.skill.id, name: diag.skill.name } : null,
    diagnosis: diag.diagnosis
      ? {
          category: diag.diagnosis.category,
          smallestSkill: diag.diagnosis.smallestSkill,
          brokenAt: diag.diagnosis.brokenAt,
          explanation: diag.diagnosis.explanation,
          confidence: diag.diagnosis.confidence,
        }
      : null,
    repair: diag.repair
      ? {
          skillId: diag.repair.skillId,
          ruleToRemember: diag.repair.ruleToRemember,
          explanation: diag.repair.explanation,
          steps: Array.isArray(diag.repair.steps) ? diag.repair.steps : [],
        }
      : null,
    retest: diag.retest
      ? {
          skillId: diag.retest.skillId,
          probe: diag.retest.probe || null,
        }
      : null,
    response: diag.response || null,
    authority_status: safeAuthority,
    content_version: diag.content_version || "1.0.0",
    question_version: diag.question_version || "1.0.0",
    grader_version: diag.grader_version || "1.0.0",
    diagnostic_engine_version: diag.diagnostic_engine_version || "1.0.0",
    schema_version: diag.schema_version || "1.0.0",
  };
}

module.exports = {
  sanitizeClientEvaluationRequest,
  sanitizeEvaluationResultForClient,
  sanitizeLearningDiagnosisForClient,
};
