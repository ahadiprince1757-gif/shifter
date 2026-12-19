const assert = require("node:assert");
const backendIntelligence = require("../intelligence");
const { evaluateAuthoritativeAttempt } = require("../services/attemptAuthorityService");

const FORBIDDEN_KEYS = new Set([
  "evidence",
  "candidateFindings",
  "analysis",
  "ans",
  "evaluationCriteria",
  "misconceptionRegistry",
  "ruleWeights",
  "expectedAnswer",
  "priorConfirmedCount",
  "priorSamePatternCount",
  "last_submission_id",
]);

function assertNoForbiddenKeys(obj, path = "feedbackDto") {
  if (!obj || typeof obj !== "object") return;
  if (Array.isArray(obj)) {
    obj.forEach((item, idx) => assertNoForbiddenKeys(item, `${path}[${idx}]`));
    return;
  }
  for (const [k, v] of Object.entries(obj)) {
    assert.ok(!FORBIDDEN_KEYS.has(k), `Forbidden key "${k}" leaked at ${path}.${k}`);
    assertNoForbiddenKeys(v, `${path}.${k}`);
  }
}

async function main() {
  const { analyzeLearnerHistory, HISTORY_STATES } = await backendIntelligence.loadModules();

  // 1. First occurrence
  const h1 = analyzeLearnerHistory({
    userId: "u1",
    currentSubmissionId: "sub_now",
    skillId: "phys-kinematics-speed",
    errorType: "rate_operation_inversion",
    currentCertainty: "CONFIRMED",
    historyRecords: [],
  });
  assert.strictEqual(h1.historyState, HISTORY_STATES.FIRST_OCCURRENCE);
  assert.strictEqual(h1.isRecurringPattern, false);

  // 2. Recurring confirmed error (same skill + same errorPattern)
  const h2 = analyzeLearnerHistory({
    userId: "u1",
    currentSubmissionId: "sub_now",
    skillId: "phys-kinematics-speed",
    errorType: "rate_operation_inversion",
    currentCertainty: "CONFIRMED",
    historyRecords: [
      { user_id: "u1", submission_id: "sub_1", skill_id: "phys-kinematics-speed", errorPattern: "formula_selection", certainty: "CONFIRMED", status: "active" },
    ],
  });
  assert.strictEqual(h2.historyState, HISTORY_STATES.RECURRING_CONFIRMED_ERROR);
  assert.strictEqual(h2.isRecurringPattern, true);

  // 3. Previously repaired + current correct
  const h3 = analyzeLearnerHistory({
    userId: "u1",
    currentSubmissionId: "sub_now",
    skillId: "phys-kinematics-speed",
    errorType: "rate_operation_inversion",
    isCorrect: true,
    historyRecords: [
      { user_id: "u1", submission_id: "sub_1", skill_id: "phys-kinematics-speed", errorPattern: "formula_selection", certainty: "CONFIRMED", status: "FIXED" },
    ],
  });
  assert.strictEqual(h3.historyState, HISTORY_STATES.PREVIOUSLY_REPAIRED);
  assert.strictEqual(h3.isRecurringPattern, false);

  // 4. Reappearing error after successful repair
  const h4 = analyzeLearnerHistory({
    userId: "u1",
    currentSubmissionId: "sub_now",
    skillId: "phys-kinematics-speed",
    errorType: "rate_operation_inversion",
    currentCertainty: "CONFIRMED",
    historyRecords: [
      { user_id: "u1", submission_id: "sub_1", skill_id: "phys-kinematics-speed", errorPattern: "formula_selection", certainty: "CONFIRMED", status: "FIXED" },
    ],
  });
  assert.strictEqual(h4.historyState, HISTORY_STATES.REAPPEARING_AFTER_REPAIR);
  assert.strictEqual(h4.isRecurringPattern, true);

  // 5. Different error on the same skill -> NOT confused as recurring misconception
  const h5 = analyzeLearnerHistory({
    userId: "u1",
    currentSubmissionId: "sub_now",
    skillId: "phys-kinematics-speed",
    errorType: "unit_mismatch",
    currentCertainty: "CONFIRMED",
    historyRecords: [
      { user_id: "u1", submission_id: "sub_1", skill_id: "phys-kinematics-speed", errorPattern: "formula_selection", certainty: "CONFIRMED", status: "active" },
      { user_id: "u1", submission_id: "sub_2", skill_id: "phys-kinematics-speed", errorPattern: "arithmetic_slip", certainty: "CONFIRMED", status: "active" },
    ],
  });
  assert.strictEqual(h5.historyState, HISTORY_STATES.DIFFERENT_ERROR_SAME_SKILL);
  assert.strictEqual(h5.isRecurringPattern, false);

  // 6. Probable / Inconclusive history cannot promote or become confirmed through repetition
  const h6 = analyzeLearnerHistory({
    userId: "u1",
    currentSubmissionId: "sub_now",
    skillId: "math-bodmas",
    errorType: "bodmas_order",
    currentCertainty: "CONFIRMED",
    historyRecords: [
      { user_id: "u1", submission_id: "sub_p1", skill_id: "math-bodmas", errorPattern: "bodmas_order", certainty: "PROBABLE", status: "unconfirmed" },
      { user_id: "u1", submission_id: "sub_p2", skill_id: "math-bodmas", errorPattern: "bodmas_order", certainty: "INCONCLUSIVE", status: "unconfirmed" },
    ],
  });
  assert.strictEqual(h6.historyState, HISTORY_STATES.FIRST_OCCURRENCE);
  assert.strictEqual(h6.priorConfirmedCount, 0);

  const h6b = analyzeLearnerHistory({
    userId: "u1",
    currentSubmissionId: "sub_now",
    skillId: "math-bodmas",
    errorType: "bodmas_order",
    currentCertainty: "PROBABLE",
    historyRecords: [
      { user_id: "u1", submission_id: "sub_c1", skill_id: "math-bodmas", errorPattern: "bodmas_order", certainty: "CONFIRMED", status: "active" },
    ],
  });
  assert.strictEqual(h6b.historyState, HISTORY_STATES.UNCERTAIN_HISTORY);

  // 7. User isolation & 8. Offline duplicate submission_id deduplication
  const h78 = analyzeLearnerHistory({
    userId: "u1",
    currentSubmissionId: "sub_now",
    skillId: "math-bodmas",
    errorType: "bodmas_order",
    currentCertainty: "CONFIRMED",
    historyRecords: [
      { user_id: "other_user", submission_id: "sub_other", skill_id: "math-bodmas", errorPattern: "bodmas_order", certainty: "CONFIRMED", status: "active" },
      { user_id: "u1", submission_id: "sub_dup", skill_id: "math-bodmas", errorPattern: "bodmas_order", certainty: "CONFIRMED", status: "active" },
      { user_id: "u1", submission_id: "sub_dup", skill_id: "math-bodmas", errorPattern: "bodmas_order", certainty: "CONFIRMED", status: "active" },
      { user_id: "u1", submission_id: "sub_now", skill_id: "math-bodmas", errorPattern: "bodmas_order", certainty: "CONFIRMED", status: "active" },
    ],
  });
  assert.strictEqual(h78.priorConfirmedCount, 1, "Must ignore other users, deduplicate sub_dup, and exclude sub_now");
  assert.strictEqual(h78.historyState, HISTORY_STATES.RECURRING_CONFIRMED_ERROR);

  // 9 & 10. End-to-end authoritative attempt vertical slice + DTO security
  const e2eRes = await evaluateAuthoritativeAttempt({
    payload: {
      submission_id: "sub_hist_e2e",
      question_key: "q_hist_bodmas",
      subject_id: "mathematics",
      topic_key: "math|numbers|bodmas",
      user_answer: "56",
      user_work: "12 + 16 = 28\n28 * 2 = 56",
      history_records: [
        {
          user_id: "hist_user_1",
          submission_id: "sub_hist_prev",
          skill_id: "math-numbers-bodmas",
          diagnosis_category: "procedural_error",
          diagnosis: { state: "DIAGNOSED", diagnosis: { brokenAt: "arithmetic_error" } },
          status: "active",
        },
      ],
    },
    userId: "hist_user_1",
    resolveQuestion: async () => ({
      id: "q_hist_bodmas",
      subject: "mathematics",
      topic: "bodmas",
      skillId: "math-numbers-bodmas",
      q: "Calculate 12 + 16 * 2",
      ans: "44",
    }),
  });

  assert.strictEqual(e2eRes.feedbackDto.feedback.historyContext.state, HISTORY_STATES.RECURRING_CONFIRMED_ERROR);
  assert.strictEqual(e2eRes.feedbackDto.feedback.historyContext.isRecurringPattern, true);
  assert.strictEqual(e2eRes.feedbackDto.repair.retestSkillId, "math-numbers-bodmas");
  assertNoForbiddenKeys(e2eRes.feedbackDto);

  console.log("backend/tests/learnerHistoryAdaptation.test.js: ALL CHECKS PASSED");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
