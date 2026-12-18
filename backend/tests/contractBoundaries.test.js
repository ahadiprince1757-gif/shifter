const assert = require("node:assert");
const {
  sanitizeClientEvaluationRequest,
  sanitizeEvaluationResultForClient,
  sanitizeLearningDiagnosisForClient,
  diagnoseSubmission,
} = require("../intelligence");
const { AUTHORITY_STATUS } = require("../contracts/authorityContract");

async function main() {
  // 1. Client cannot inject expectedAnswer, criteria, or SERVER_VERIFIED status
  const req = sanitizeClientEvaluationRequest({
    submissionId: "sub_cb_1",
    questionId: "q_1",
    subjectId: "chemistry",
    answer: "45 g/mol",
    work: "12 + (2 * 16)\n12 + 32\n45",
    ans: "45 g/mol",
    evaluationCriteria: [{ criterionId: "forged" }],
    authority_status: AUTHORITY_STATUS.SERVER_VERIFIED,
  });

  assert.strictEqual(req.ans, undefined, "Client expected answer must be stripped");
  assert.strictEqual(req.evaluationCriteria, undefined, "Client criteria must be stripped");

  // 2. Sanitized EvaluationResult keeps learner-facing location & requirements without internal analysis
  const safeEval = sanitizeEvaluationResultForClient({
    evaluationId: "eval_1",
    submissionId: "sub_cb_1",
    isCorrect: false,
    grade: "incorrect",
    firstInvalidActionIndex: 2,
    requirementsViolated: ["invalid_arithmetic_step"],
    analysis: { internalRuleWeight: 300 },
  });
  assert.strictEqual(safeEval.firstInvalidActionIndex, 2);
  assert.strictEqual(safeEval.analysis, undefined, "Internal analysis must be stripped");

  // 3. Sanitized LearningDiagnosis keeps skill/feedback/probe and strips internal evidence/strategy traces
  const diag = await diagnoseSubmission({
    submission: { submissionId: "sub_cb_1", studentAnswer: "45 g/mol", userWork: "12 + (2 * 16)\n12 + 32\n45" },
    question: { id: "q_co2", subject: "chemistry", topic: "molar-mass", skillId: "chem-molar-mass", q: "Molar mass CO2", ans: "44 g/mol" },
  });

  const safeDiag = sanitizeLearningDiagnosisForClient(diag, AUTHORITY_STATUS.SERVER_OVERRIDDEN);
  assert.strictEqual(safeDiag.diagnosedSkillId, "chem-molar-mass");
  assert.strictEqual(safeDiag.authority_status, AUTHORITY_STATUS.SERVER_OVERRIDDEN);
  assert.strictEqual(safeDiag.evidence, undefined, "Raw internal evidence bundle must be stripped");
  assert.ok(safeDiag.response.universalFeedback, "Learner-facing universalFeedback must be preserved");

  console.log("backend/tests/contractBoundaries.test.js: ALL CHECKS PASSED");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
