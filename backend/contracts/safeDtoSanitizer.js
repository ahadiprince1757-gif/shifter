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
    evaluatorId: rest.evaluatorId || null,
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
          evidenceIds: Array.isArray(diag.diagnosis.evidenceIds)
            ? diag.diagnosis.evidenceIds
            : [],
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
    response: diag.response
      ? {
          whatYouDid: diag.response.whatYouDid || null,
          whatYouDidRight: Array.isArray(diag.response.whatYouDidRight)
            ? diag.response.whatYouDidRight.map(String)
            : [],
          whyYourThinkingBroke: diag.response.whyYourThinkingBroke || null,
          universalFeedback: sanitizeUniversalFeedbackForClient(
            diag.response.universalFeedback || null
          ),
        }
      : null,
    authority_status: safeAuthority,
    content_version: diag.content_version || "1.0.0",
    question_version: diag.question_version || "1.0.0",
    grader_version: diag.grader_version || "1.0.0",
    diagnostic_engine_version: diag.diagnostic_engine_version || "1.0.0",
    schema_version: diag.schema_version || "1.0.0",
  };
}

function sanitizeUniversalFeedbackForClient(uf) {
  if (!uf || typeof uf !== "object") return null;
  return {
    assessment: uf.assessment
      ? {
          status: uf.assessment.status || null,
          answerCorrect: Boolean(uf.assessment.answerCorrect),
          reasoningValid:
            typeof uf.assessment.reasoningValid === "boolean"
              ? uf.assessment.reasoningValid
              : null,
        }
      : {},
    response: uf.response
      ? {
          assessmentStatement: uf.response.assessmentStatement || null,
          acknowledgement: uf.response.acknowledgement || null,
          explanation: uf.response.explanation || null,
          correction: uf.response.correction || null,
          workedExample: Array.isArray(uf.response.workedExample)
            ? uf.response.workedExample.map(String)
            : [],
          reminder: uf.response.reminder || null,
          counterExample: uf.response.counterExample
            ? {
                yourCalculation: String(uf.response.counterExample.yourCalculation || ""),
                correctApplication: String(uf.response.counterExample.correctApplication || ""),
                contrastStatement: String(uf.response.counterExample.contrastStatement || ""),
                rule: String(uf.response.counterExample.rule || ""),
              }
            : null,
          demonstratedUnderstanding: Array.isArray(uf.response.demonstratedUnderstanding)
            ? uf.response.demonstratedUnderstanding.map(String)
            : [],
        }
      : {},
  };
}

function sanitizeCorrectiveInstructionForClient(ci) {
  if (!ci || typeof ci !== "object") return null;
  return {
    status: ci.status || "unsupported",
    corrections: Array.isArray(ci.corrections)
      ? ci.corrections.map((c, idx) => ({
          correctionId: `corr_${idx + 1}`,
          skillId: c.skillId || null,
          where: c.where
            ? {
                locationType: c.where.locationType || "whole_response",
                learnerText: c.where.learnerText || "",
              }
            : null,
          why: c.why
            ? {
                explanation: c.why.explanation || "",
              }
            : null,
          how: c.how
            ? {
                correctedStep: c.how.correctedStep || null,
                steps: Array.isArray(c.how.steps)
                  ? c.how.steps.map((s) => ({
                      order: Number(s.order || 0),
                      instruction: String(s.instruction || ""),
                      expression: String(s.expression || ""),
                    }))
                  : [],
                finalAnswer: c.how.finalAnswer
                  ? {
                      value: c.how.finalAnswer.value ?? null,
                      unit: c.how.finalAnswer.unit || null,
                    }
                  : null,
              }
            : null,
          remember: c.remember || null,
          preservedUnderstanding: Array.isArray(c.preservedUnderstanding)
            ? c.preservedUnderstanding.map(String)
            : [],
        }))
      : [],
  };
}

function buildAuthoritativeFeedbackDto({
  submissionId = null,
  authorityStatus = AUTHORITY_STATUS.SERVER_VERIFIED,
  evalResult = null,
  diagResult = null,
  repairPlan = null,
  understanding = null,
  minimalIntervention = null,
  multiErrorPlan = null,
  historyContext = null,
  instructionalSolution = null,
  correctiveInstruction = null,
} = {}) {
  const isCorrect = Boolean(evalResult?.isCorrect);
  const isSupported = evalResult?.evaluationState !== "unsupported_evaluation";
  const diagState = diagResult?.state || null;

  let diagStatus = "insufficient_evidence";
  if (!isSupported) {
    diagStatus = "unsupported";
  } else if (isCorrect) {
    diagStatus = "correct";
  } else if (diagState === "DIAGNOSED") {
    diagStatus = "confirmed";
  } else if (diagState === "PROBABLE") {
    diagStatus = "probable";
  }

  const uf = sanitizeUniversalFeedbackForClient(
    diagResult?.response?.universalFeedback || diagResult?.universalFeedback || null
  );

  const whatWasCorrect = Array.isArray(uf?.response?.demonstratedUnderstanding) && uf.response.demonstratedUnderstanding.length > 0
    ? uf.response.demonstratedUnderstanding
    : Array.isArray(diagResult?.response?.whatYouDidRight)
    ? diagResult.response.whatYouDidRight.map(String)
    : Array.isArray(evalResult?.sequenceAnalysis?.previousCorrectActions)
    ? evalResult.sequenceAnalysis.previousCorrectActions.map(String)
    : [];

  const whatFailed = [];
  if (evalResult?.sequenceAnalysis?.violatedRequirement) {
    whatFailed.push(String(evalResult.sequenceAnalysis.violatedRequirement));
  } else if (Array.isArray(evalResult?.requirementsViolated) && evalResult.requirementsViolated.length > 0) {
    whatFailed.push(...evalResult.requirementsViolated.map(String));
  }

  const whyItFailed = [];
  if (diagResult?.response?.whyYourThinkingBroke) {
    whyItFailed.push(String(diagResult.response.whyYourThinkingBroke));
  } else if (diagResult?.diagnosis?.explanation) {
    whyItFailed.push(String(diagResult.diagnosis.explanation));
  } else if (evalResult?.sequenceAnalysis?.explanation) {
    whyItFailed.push(String(evalResult.sequenceAnalysis.explanation));
  }

  const diagnosedSkillId =
    diagResult?.diagnosedSkillId ||
    diagResult?.skill?.id ||
    diagResult?.diagnosis?.smallestSkill ||
    null;

  const correctionSteps = Array.isArray(uf?.response?.workedExample) && uf.response.workedExample.length > 0
    ? uf.response.workedExample
    : Array.isArray(diagResult?.repair?.steps)
    ? diagResult.repair.steps.map(String)
    : Array.isArray(repairPlan?.steps)
    ? repairPlan.steps.map(String)
    : [];

  const repairSkillId =
    repairPlan?.skillId ||
    diagResult?.repair?.skillId ||
    diagnosedSkillId ||
    null;

  return {
    submissionId: submissionId || evalResult?.submissionId || null,
    authorityStatus:
      authorityStatus === AUTHORITY_STATUS.INCONCLUSIVE
        ? "inconclusive"
        : "authoritative",
    evaluationState: evalResult?.evaluationState || (isSupported ? "evaluated" : "unsupported"),
    finalAnswerStatus: evalResult?.finalAnswerStatus || (isCorrect ? "correct" : "incorrect"),
    workingStatus: evalResult?.workingStatus || "unevaluated",
    overallResult: evalResult?.overallResult || (isCorrect ? "correct" : "incorrect"),
    requirementResults: Array.isArray(evalResult?.requirementResults)
      ? evalResult.requirementResults.map((r) => ({
          requirementId: String(r.requirementId || ""),
          status: String(r.status || "uncertain"),
        }))
      : [],
    contentFormat: instructionalSolution?.contentFormat || "general",
    isCorrect,
    missingRequirements: Array.isArray(evalResult?.missingRequirements)
      ? evalResult.missingRequirements.map(String)
      : [],
    diagnosis: {
      status: diagStatus,
      diagnosedSkillId,
      skill: diagResult?.skill ? { id: diagResult.skill.id, name: diagResult.skill.name } : null,
      error: !isCorrect && isSupported
        ? {
            type: diagResult?.diagnosis?.category || null,
            location: Number.isInteger(evalResult?.firstInvalidActionIndex) && evalResult.firstInvalidActionIndex >= 0
              ? { type: "step", index: evalResult.firstInvalidActionIndex + 1 }
              : null,
            whatWasCorrect,
            whatFailed,
            whyItFailed,
          }
        : null,
    },
    feedback: {
      message:
        uf?.response?.assessmentStatement ||
        diagResult?.response?.whatYouDid ||
        (isCorrect
          ? "Your answer is correct."
          : isSupported
          ? "Review the diagnosed step and correction."
          : "This response format cannot be automatically evaluated offline."),
      explanation:
        uf?.response?.explanation ||
        whyItFailed[0] ||
        null,
      correction: correctionSteps,
      reminder:
        uf?.response?.reminder ||
        diagResult?.repair?.ruleToRemember ||
        repairPlan?.rule ||
        null,
      counterExample: uf?.response?.counterExample || null,
      demonstratedUnderstanding:
        Array.isArray(understanding?.demonstratedUnderstanding) &&
        understanding.demonstratedUnderstanding.length > 0
          ? understanding.demonstratedUnderstanding.map((d) => ({
              skillId: d.skillId,
              label: d.label,
              status: d.status,
              confidence: d.confidence,
            }))
          : whatWasCorrect,
      unprovenUnderstanding: Array.isArray(understanding?.unprovenUnderstanding)
        ? understanding.unprovenUnderstanding.map((u) => ({
            skillId: u.skillId,
            label: u.label,
            status: u.status,
            confidence: u.confidence,
          }))
        : [],
      nextAction: isCorrect ? "continue" : repairSkillId ? "repair" : "practice",
      historyContext: historyContext
        ? {
            state: historyContext.historyState,
            isRecurringPattern: Boolean(historyContext.isRecurringPattern),
            contextNote: historyContext.contextNote || null,
          }
        : null,
      instructionalSolution: instructionalSolution
        ? {
            contentFormat: instructionalSolution.contentFormat,
            completenessStatus: instructionalSolution.completenessStatus,
            approach: instructionalSolution.approach || null,
            steps: Array.isArray(instructionalSolution.steps)
              ? instructionalSolution.steps.map(String)
              : [],
            formulas: Array.isArray(instructionalSolution.formulas)
              ? instructionalSolution.formulas.map(String)
              : [],
            units: instructionalSolution.units || null,
            terminology: Array.isArray(instructionalSolution.terminology)
              ? instructionalSolution.terminology.map(String)
              : [],
            finalResult: instructionalSolution.finalResult || null,
            limitationNote: instructionalSolution.limitationNote || null,
          }
        : null,
      correctiveInstruction: sanitizeCorrectiveInstructionForClient(correctiveInstruction),
      universalFeedback: uf,
    },
    repair:
      !isCorrect && repairSkillId
        ? {
            repairSkillId,
            retestSkillId: minimalIntervention?.retestSkillId || repairSkillId,
            interventionType:
              minimalIntervention?.interventionType ||
              repairPlan?.interventionType ||
              "targeted-practice",
            demonstratedSkills: Array.isArray(minimalIntervention?.demonstratedSkills)
              ? minimalIntervention.demonstratedSkills
              : [],
            preservedUnderstanding: Array.isArray(minimalIntervention?.preservedUnderstanding)
              ? minimalIntervention.preservedUnderstanding
              : [],
            repairObjective: minimalIntervention?.repairObjective || null,
            explanationRequired:
              typeof minimalIntervention?.explanationRequired === "boolean"
                ? minimalIntervention.explanationRequired
                : true,
            fullConceptReteaching: Boolean(minimalIntervention?.fullConceptReteaching),
            retestRequired:
              typeof minimalIntervention?.retestRequired === "boolean"
                ? minimalIntervention.retestRequired
                : true,
            certainty: minimalIntervention?.certainty || null,
            repairSequence: Array.isArray(multiErrorPlan?.repairSequence)
              ? multiErrorPlan.repairSequence.map((s) => ({
                  sequence: s.sequence,
                  interventionType: s.interventionType,
                  repairSkillId: s.repairSkillId,
                  retestSkillId: s.retestSkillId,
                  repairObjective: s.repairObjective,
                  status: s.status,
                }))
              : [],
            ruleToRemember: diagResult?.repair?.ruleToRemember || repairPlan?.rule || null,
            explanation: diagResult?.repair?.explanation || repairPlan?.whatWentWrong || null,
            steps: correctionSteps,
          }
        : minimalIntervention
        ? {
            repairSkillId: minimalIntervention.repairSkillId || null,
            retestSkillId: minimalIntervention.retestSkillId || null,
            interventionType: minimalIntervention.interventionType,
            demonstratedSkills: Array.isArray(minimalIntervention.demonstratedSkills)
              ? minimalIntervention.demonstratedSkills
              : [],
            preservedUnderstanding: Array.isArray(minimalIntervention.preservedUnderstanding)
              ? minimalIntervention.preservedUnderstanding
              : [],
            repairObjective: minimalIntervention.repairObjective || null,
            explanationRequired: Boolean(minimalIntervention.explanationRequired),
            fullConceptReteaching: Boolean(minimalIntervention.fullConceptReteaching),
            retestRequired: Boolean(minimalIntervention.retestRequired),
            certainty: minimalIntervention.certainty || null,
            steps: [],
          }
        : null,
  };
}

module.exports = {
  sanitizeClientEvaluationRequest,
  sanitizeEvaluationResultForClient,
  sanitizeLearningDiagnosisForClient,
  sanitizeUniversalFeedbackForClient,
  buildAuthoritativeFeedbackDto,
};
