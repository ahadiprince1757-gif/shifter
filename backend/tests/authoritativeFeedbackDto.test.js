const assert = require("node:assert");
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
]);

function assertNoForbiddenKeys(obj, path = "root") {
  if (!obj || typeof obj !== "object") return;
  if (Array.isArray(obj)) {
    obj.forEach((item, idx) => assertNoForbiddenKeys(item, `${path}[${idx}]`));
    return;
  }
  for (const [k, v] of Object.entries(obj)) {
    assert.ok(!FORBIDDEN_KEYS.has(k), `Forbidden internal key "${k}" leaked at ${path}.${k}`);
    assertNoForbiddenKeys(v, `${path}.${k}`);
  }
}

async function main() {
  const mathQ = {
    id: "q_frac_dto",
    subject: "mathematics",
    topic: "addition",
    skillId: "math-fractions-addition",
    q: "Add 1/2 + 1/3",
    ans: "5/6",
    sol: ["Find common denominator 6", "3/6 + 2/6 = 5/6"],
  };

  // 1. Correct answer -> structured success feedback
  const correctRes = await evaluateAuthoritativeAttempt({
    payload: {
      submission_id: "sub_dto_ok",
      question_key: "q_frac_dto",
      subject_id: "mathematics",
      topic_key: "math|fractions|addition",
      user_answer: "5/6",
      user_work: "3/6 + 2/6 = 5/6",
    },
    userId: "user_dto_1",
    resolveQuestion: async () => mathQ,
  });
  assert.strictEqual(correctRes.feedbackDto.isCorrect, true);
  assert.strictEqual(correctRes.feedbackDto.authorityStatus, "authoritative");
  assert.strictEqual(correctRes.feedbackDto.diagnosis.status, "correct");
  assert.ok(correctRes.feedbackDto.feedback.message);
  assertNoForbiddenKeys(correctRes, "correctRes");

  // 2. Incorrect answer with working -> structured diagnosis + repair
  const incorrectRes = await evaluateAuthoritativeAttempt({
    payload: {
      submission_id: "sub_dto_err",
      question_key: "q_frac_dto",
      subject_id: "mathematics",
      topic_key: "math|fractions|addition",
      user_answer: "2/5",
      user_work: "1/2 + 1/3 = 2/5",
    },
    userId: "user_dto_1",
    resolveQuestion: async () => mathQ,
  });
  assert.strictEqual(incorrectRes.feedbackDto.isCorrect, false);
  assert.strictEqual(incorrectRes.feedbackDto.authorityStatus, "authoritative");
  assert.ok(incorrectRes.feedbackDto.feedback.message);
  assert.strictEqual(incorrectRes.feedbackDto.diagnosis.diagnosedSkillId, "math-fractions-addition");
  assertNoForbiddenKeys(incorrectRes, "incorrectRes");

  // 3. Insufficient evidence (blank working on wrong answer) -> not fabricated as confirmed if inconclusive
  const sparseRes = await evaluateAuthoritativeAttempt({
    payload: {
      submission_id: "sub_dto_sparse",
      question_key: "q_frac_dto",
      subject_id: "mathematics",
      topic_key: "math|fractions|addition",
      user_answer: "7",
      user_work: "",
    },
    userId: "user_dto_1",
    resolveQuestion: async () => mathQ,
  });
  assert.strictEqual(sparseRes.feedbackDto.isCorrect, false);
  assert.notStrictEqual(sparseRes.feedbackDto.diagnosis.status, "correct");
  assertNoForbiddenKeys(sparseRes, "sparseRes");

  // 4. Unsupported / unresolvable question -> honest unsupported status
  const unsupportedRes = await evaluateAuthoritativeAttempt({
    payload: {
      submission_id: "sub_dto_unsup",
      question_key: "q_missing",
      subject_id: "mathematics",
      user_answer: "42",
    },
    userId: "user_dto_1",
    resolveQuestion: async () => null,
  });
  assert.strictEqual(unsupportedRes.feedbackDto.authorityStatus, "inconclusive");
  assert.strictEqual(unsupportedRes.feedbackDto.diagnosis.status, "unsupported");
  assertNoForbiddenKeys(unsupportedRes, "unsupportedRes");

  // 5. Malicious client-supplied authority/criteria fields cannot enter response
  const maliciousRes = await evaluateAuthoritativeAttempt({
    payload: {
      submission_id: "sub_dto_mal",
      question_key: "q_frac_dto",
      subject_id: "mathematics",
      user_answer: "2/5",
      client_is_correct: true,
      client_score: 100,
      authority_status: "SERVER_VERIFIED",
      ans: "2/5",
      evaluationCriteria: { bypass: true },
      candidateFindings: [{ fake: true }],
    },
    userId: "user_dto_1",
    resolveQuestion: async () => mathQ,
  });
  assert.strictEqual(maliciousRes.server_is_correct, false);
  assert.strictEqual(maliciousRes.overridden, true);
  assert.strictEqual(maliciousRes.feedbackDto.isCorrect, false);
  assertNoForbiddenKeys(maliciousRes, "maliciousRes");

  console.log("backend/tests/authoritativeFeedbackDto.test.js: ALL CHECKS PASSED");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
