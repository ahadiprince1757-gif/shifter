/**
 * Controlled Backend Intelligence Engine Interface (Phase 1)
 *
 * Single authoritative entry point for Node backend services:
 *   evaluateSubmission(request)
 *   buildEvidence(request)
 *   diagnoseSubmission(request)
 *   generateFeedback(diagnosis)
 *   createRepairPlan(diagnosis)
 *   verifyIndependentRetest(request)
 *
 * Note: During Phase 1, modules are loaded through this controlled boundary;
 * Phases 3–4 progressively relocate the proprietary core directly into `backend/intelligence/`.
 */

const path = require("node:path");
const { pathToFileURL } = require("node:url");
const {
  sanitizeClientEvaluationRequest,
  sanitizeEvaluationResultForClient,
  sanitizeLearningDiagnosisForClient,
} = require("../contracts/safeDtoSanitizer");

let _modulesPromise = null;

async function loadModules() {
  if (!_modulesPromise) {
    const base = path.resolve(__dirname, "esm");
    const toUrl = (rel) => pathToFileURL(path.join(base, rel)).href;

    _modulesPromise = Promise.all([
      import(toUrl("domain/diagnostics/engine/DiagnosticEngine.js")),
      import(toUrl("domain/evaluation/index.js")),
      import(toUrl("diagnostics/evidence/universalEvidenceExtractor.js")),
      import(toUrl("diagnostics/response/responseSynthesizer.js")),
      import(toUrl("diagnostics/response/understandingPreservation.js")),
      import(toUrl("diagnostics/response/minimalInterventionPlanner.js")),
      import(toUrl("diagnostics/response/multiErrorEngine.js")),
      import(toUrl("diagnostics/response/learnerHistoryContext.js")),
      import(toUrl("diagnostics/response/communicationTemplates.js")),
      import(toUrl("diagnostics/response/instructionalSolutionBuilder.js")),
      import(toUrl("diagnostics/response/correctiveInstructionEngine.js")),
      import(toUrl("utils/repairInterventionSelector.js")),
      import(toUrl("domain/contracts/RepairVerificationContract.js")),
    ]).then(([diagMod, evalMod, evMod, respMod, undMod, minIntMod, multiMod, histMod, commMod, solMod, corrMod, repairMod, verMod]) => ({
      DiagnosticEngine: diagMod.DiagnosticEngine,
      canonicalEngine: new diagMod.DiagnosticEngine(),
      universalEvaluationCoordinator: evalMod.universalEvaluationCoordinator,
      buildEvidenceBundle: evMod.buildEvidenceBundle,
      synthesizeHumanResponse: respMod.synthesizeHumanResponse,
      buildUnderstandingProfile: undMod.buildUnderstandingProfile,
      planMinimalIntervention: minIntMod.planMinimalIntervention,
      prioritizeAndSequenceRepairs: multiMod.prioritizeAndSequenceRepairs,
      multiErrorEngine: multiMod,
      analyzeLearnerHistory: histMod.analyzeLearnerHistory,
      HISTORY_STATES: histMod.HISTORY_STATES,
      selectControlledAssessmentStatement: commMod.selectControlledAssessmentStatement,
      selectControlledVariant: commMod.selectControlledVariant,
      APPROVED_TEMPLATE_FAMILIES: commMod.APPROVED_TEMPLATE_FAMILIES,
      buildInstructionalSolution: solMod.buildInstructionalSolution,
      CONTENT_FORMATS: solMod.CONTENT_FORMATS,
      buildCorrectiveInstruction: corrMod.buildCorrectiveInstruction,
      validateCorrectionEvidence: corrMod.validateCorrectionEvidence,
      createRepairPlan: repairMod.createRepairPlan,
      createRepairVerification: verMod.createRepairVerification,
    }));
  }
  return _modulesPromise;
}

async function evaluateSubmission(request = {}) {
  const { universalEvaluationCoordinator } = await loadModules();
  return universalEvaluationCoordinator.evaluate(request);
}

async function buildEvidence({ submission = {}, question = {}, evaluation = null } = {}) {
  const { buildEvidenceBundle } = await loadModules();
  return buildEvidenceBundle(submission, question, evaluation);
}

async function diagnoseSubmission({ submission = {}, question = {}, evaluation = null } = {}) {
  const { canonicalEngine } = await loadModules();
  const resolvedEval =
    evaluation || (await evaluateSubmission({ submission, question }));
  return canonicalEngine.diagnose({
    submission,
    question,
    evaluation: resolvedEval,
  });
}

async function generateFeedback(diagnosis = {}) {
  const { synthesizeHumanResponse } = await loadModules();
  return synthesizeHumanResponse({
    state: diagnosis.state,
    evidence: diagnosis.evidence,
    diagnosis: diagnosis.diagnosis,
    repair: diagnosis.repair,
    question: diagnosis.question || {},
    skill: diagnosis.skill,
    expectedAnswer: diagnosis.expectedAnswer || "",
    evaluation: diagnosis.evaluation || null,
  });
}

async function createRepairPlan({ question = {}, diagnosis = {}, studentAnswer = "", subject, chapter, topic } = {}) {
  const { createRepairPlan: buildPlan } = await loadModules();
  return buildPlan({
    question,
    feedback: { teacherDiagnosis: diagnosis, diagnosis },
    studentAnswer,
    subject,
    chapter,
    topic,
  });
}

async function verifyIndependentRetest({
  repairPlan,
  retestQuestion,
  originalDiagnosis = null,
  studentAnswer = "",
  userWork = "",
  retestSubmissionId = null,
  evidenceContext = null,
} = {}) {
  const { createRepairVerification } = await loadModules();
  const evalResult = await evaluateSubmission({
    submission: {
      submissionId: retestSubmissionId,
      answer: studentAnswer,
      work: userWork,
      subjectId: retestQuestion?.subject || retestQuestion?.subjectId || "general",
    },
    question: retestQuestion,
  });
  return {
    evaluation: evalResult,
    verification: createRepairVerification({
      repairPlan,
      retestQuestion,
      originalDiagnosis,
      isPassed: Boolean(evalResult?.isCorrect),
      studentAnswer,
      retestSubmissionId,
      evidenceContext,
    }),
  };
}

async function buildUnderstandingAndMinimalIntervention({
  diagnosis = null,
  evaluation = null,
  evidence = null,
  repairPlan = null,
  question = {},
  studentAnswer = "",
  userWork = "",
  userId = null,
  submissionId = null,
  historyRecords = [],
} = {}) {
  const {
    buildUnderstandingProfile,
    planMinimalIntervention,
    prioritizeAndSequenceRepairs,
    analyzeLearnerHistory,
    buildInstructionalSolution,
    buildCorrectiveInstruction,
  } = await loadModules();
  const understanding = buildUnderstandingProfile({
    diagnosis,
    evaluation,
    evidence,
    question,
    studentAnswer,
    userWork,
  });
  const minimalIntervention = planMinimalIntervention({
    diagnosis,
    evaluation,
    understanding,
    repairPlan,
    question,
  });
  const multiErrorPlan = prioritizeAndSequenceRepairs({
    diagnosis,
    evaluation,
    evidence,
    understanding,
    repairPlan,
    question,
  });
  const historyContext = analyzeLearnerHistory({
    userId,
    currentSubmissionId: submissionId,
    skillId:
      diagnosis?.skill?.id ||
      diagnosis?.diagnosedSkillId ||
      question?.skillId ||
      null,
    errorType:
      multiErrorPlan?.primaryIntervention?.errorType ||
      diagnosis?.diagnosis?.brokenAt ||
      diagnosis?.diagnosis?.category ||
      null,
    currentCertainty:
      diagnosis?.state === "DIAGNOSED"
        ? "CONFIRMED"
        : diagnosis?.state === "PROBABLE"
        ? "PROBABLE"
        : "INCONCLUSIVE",
    isCorrect: Boolean(evaluation?.isCorrect),
    historyRecords,
  });
  const instructionalSolution = buildInstructionalSolution({
    subject: question?.subject || diagnosis?.subject || "",
    question,
    evaluation,
    diagnosis,
    repairPlan,
  });
  const correctiveInstruction = buildCorrectiveInstruction({
    question,
    submission: { answer: studentAnswer, work: userWork },
    evaluation,
    diagnosis,
    understandingProfile: understanding,
    prioritizedFindings: multiErrorPlan,
    solutionKnowledge: instructionalSolution,
  });
  return {
    understanding,
    minimalIntervention,
    multiErrorPlan,
    historyContext,
    instructionalSolution,
    correctiveInstruction,
  };
}

module.exports = {
  loadModules,
  evaluateSubmission,
  buildEvidence,
  diagnoseSubmission,
  generateFeedback,
  createRepairPlan,
  verifyIndependentRetest,
  buildUnderstandingAndMinimalIntervention,
  sanitizeClientEvaluationRequest,
  sanitizeEvaluationResultForClient,
  sanitizeLearningDiagnosisForClient,
};
