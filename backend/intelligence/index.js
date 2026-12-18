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
      import(toUrl("utils/repairInterventionSelector.js")),
      import(toUrl("domain/contracts/RepairVerificationContract.js")),
    ]).then(([diagMod, evalMod, evMod, respMod, repairMod, verMod]) => ({
      DiagnosticEngine: diagMod.DiagnosticEngine,
      canonicalEngine: new diagMod.DiagnosticEngine(),
      universalEvaluationCoordinator: evalMod.universalEvaluationCoordinator,
      buildEvidenceBundle: evMod.buildEvidenceBundle,
      synthesizeHumanResponse: respMod.synthesizeHumanResponse,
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

module.exports = {
  loadModules,
  evaluateSubmission,
  buildEvidence,
  diagnoseSubmission,
  generateFeedback,
  createRepairPlan,
  verifyIndependentRetest,
  sanitizeClientEvaluationRequest,
  sanitizeEvaluationResultForClient,
  sanitizeLearningDiagnosisForClient,
};
