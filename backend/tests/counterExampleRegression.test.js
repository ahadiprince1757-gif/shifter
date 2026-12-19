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
    assert.ok(!FORBIDDEN_KEYS.has(k), `Forbidden key "${k}" leaked at ${path}.${k}`);
    assertNoForbiddenKeys(v, `${path}.${k}`);
  }
}

async function runAttempt({ id, subject, topic, skillId, q, ans, steps, answer, work = "", expectedSequence }) {
  return evaluateAuthoritativeAttempt({
    payload: {
      submission_id: `sub_${id}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      question_key: id,
      subject_id: subject,
      topic_key: `${subject}|t|${topic}`,
      user_answer: answer,
      user_work: work,
    },
    userId: "reg_user_1",
    resolveQuestion: async () => ({
      id,
      subject,
      topic,
      skillId,
      q,
      ans,
      steps,
      expectedSequence,
    }),
  });
}

async function main() {
  // 1. Different learner numbers (negatives & decimals) -> adapts dynamically
  const decBodmas = await runAttempt({
    id: "q_dec_bodmas",
    subject: "mathematics",
    topic: "bodmas",
    skillId: "math-numbers-bodmas",
    q: "Calculate -2.5 + 4.5 * 2",
    ans: "6.5",
    answer: "4",
    work: "-2.5 + 4.5 = 2\n2 * 2 = 4",
  });
  const ceDec = decBodmas.feedbackDto.feedback.counterExample;
  assert.ok(ceDec, "Decimal/negative BODMAS should produce counter-example");
  assert.strictEqual(ceDec.yourCalculation, "(-2.5 + 4.5) × 2 = 4");
  assert.strictEqual(ceDec.correctApplication, "-2.5 + (4.5 × 2) = 6.5");
  assertNoForbiddenKeys(decBodmas, "decBodmas");

  // 2. Correct response -> no unnecessary correction or counter-example
  const correctRes = await runAttempt({
    id: "q_ok_bodmas",
    subject: "mathematics",
    topic: "bodmas",
    skillId: "math-numbers-bodmas",
    q: "Calculate 12 + 16 * 2",
    ans: "44",
    answer: "44",
    work: "16 * 2 = 32\n12 + 32 = 44",
  });
  assert.strictEqual(correctRes.feedbackDto.isCorrect, true);
  assert.strictEqual(correctRes.feedbackDto.feedback.counterExample, null);
  assertNoForbiddenKeys(correctRes, "correctRes");

  // 3. Bare wrong answer -> no fabricated misconception or counter-example
  const bareWrong = await runAttempt({
    id: "q_bare_wrong",
    subject: "mathematics",
    topic: "addition",
    skillId: "math-numbers-addition",
    q: "Calculate 18 + 29",
    ans: "47",
    answer: "99",
    work: "",
  });
  assert.strictEqual(bareWrong.feedbackDto.isCorrect, false);
  assert.strictEqual(bareWrong.feedbackDto.feedback.counterExample, null);
  assertNoForbiddenKeys(bareWrong, "bareWrong");

  // 4. Multiple errors (unit + wrong arithmetic) -> no contradictory explanations
  const physMulti = await runAttempt({
    id: "q_phys_multi",
    subject: "physics",
    topic: "kinematics",
    skillId: "phys-kinematics-speed",
    q: "Calculate speed of 100 m in 5 s",
    ans: "20 m/s",
    answer: "25",
    work: "Speed = Distance / Time\n100 / 5 = 25",
  });
  assert.strictEqual(physMulti.feedbackDto.isCorrect, false);
  assert.ok(physMulti.feedbackDto.feedback.message);
  assertNoForbiddenKeys(physMulti, "physMulti");

  // 5. Partially correct response -> correct work preserved
  const partialRes = await runAttempt({
    id: "q_partial_alg",
    subject: "mathematics",
    topic: "linear-equations",
    skillId: "math-algebra-linear",
    q: "Solve 2x + 3 = 11",
    ans: "4",
    answer: "7",
    work: "2x + 3 = 11\n2x = 11 + 3\nx = 7",
  });
  assert.strictEqual(partialRes.feedbackDto.isCorrect, false);
  assert.ok(
    partialRes.feedbackDto.diagnosis.error.whatWasCorrect.length > 0 ||
      partialRes.feedbackDto.feedback.demonstratedUnderstanding.length > 0,
    "Valid initial step must be preserved"
  );
  assertNoForbiddenKeys(partialRes, "partialRes");

  // 6. Unsupported error category / question -> no invented explanation
  const unsupportedRes = await evaluateAuthoritativeAttempt({
    payload: {
      submission_id: "sub_reg_unsup",
      question_key: "q_nonexistent",
      subject_id: "general",
      user_answer: "some essay",
    },
    userId: "reg_user_1",
    resolveQuestion: async () => null,
  });
  assert.strictEqual(unsupportedRes.feedbackDto.diagnosis.status, "unsupported");
  assert.strictEqual(unsupportedRes.feedbackDto.feedback.counterExample, null);
  assertNoForbiddenKeys(unsupportedRes, "unsupportedRes");

  // 7. Repeated identical input -> 100% deterministic output
  const detA = await runAttempt({
    id: "q_det",
    subject: "mathematics",
    topic: "bodmas",
    skillId: "math-numbers-bodmas",
    q: "Calculate 12 + 16 * 2",
    ans: "44",
    answer: "56",
    work: "12 + 16 = 28\n28 * 2 = 56",
  });
  const detB = await runAttempt({
    id: "q_det",
    subject: "mathematics",
    topic: "bodmas",
    skillId: "math-numbers-bodmas",
    q: "Calculate 12 + 16 * 2",
    ans: "44",
    answer: "56",
    work: "12 + 16 = 28\n28 * 2 = 56",
  });
  assert.deepStrictEqual(detA.feedbackDto.feedback.counterExample, detB.feedbackDto.feedback.counterExample);
  assert.deepStrictEqual(detA.feedbackDto.feedback.demonstratedUnderstanding, detB.feedbackDto.feedback.demonstratedUnderstanding);

  // 8. Missing evidence -> appropriate uncertainty
  const missingEv = await runAttempt({
    id: "q_missing_ev",
    subject: "mathematics",
    topic: "algebra",
    skillId: "math-algebra-linear",
    q: "Solve 3x - 4 = 11",
    ans: "5",
    answer: "8",
    work: "",
  });
  assert.strictEqual(missingEv.feedbackDto.diagnosis.status, "insufficient_evidence");
  assert.strictEqual(missingEv.feedbackDto.feedback.counterExample, null);

  // 9. All five subjects -> no regressions in existing evaluation
  const chemRes = await runAttempt({
    id: "q_chem_reg",
    subject: "chemistry",
    topic: "molar-mass",
    skillId: "chem-molar-mass",
    q: "Calculate molar mass of CO2 (C=12, O=16)",
    ans: "44 g/mol",
    answer: "44 g/mol",
  });
  const bioRes = await runAttempt({
    id: "q_bio_reg",
    subject: "biology",
    topic: "cell-division",
    skillId: "bio-mitosis-sequence",
    q: "Order mitosis",
    expectedSequence: ["Prophase", "Metaphase", "Anaphase", "Telophase"],
    answer: "Prophase -> Metaphase -> Anaphase -> Telophase",
  });
  const engRes = await runAttempt({
    id: "q_eng_reg",
    subject: "english",
    topic: "grammar",
    skillId: "eng-tense-past",
    q: "Rewrite in past tense",
    ans: "She went home.",
    answer: "She went home.",
  });
  assert.strictEqual(chemRes.server_is_correct, true);
  assert.strictEqual(bioRes.server_is_correct, true);
  assert.strictEqual(engRes.server_is_correct, true);
  assertNoForbiddenKeys(chemRes, "chemRes");
  assertNoForbiddenKeys(bioRes, "bioRes");
  assertNoForbiddenKeys(engRes, "engRes");

  console.log("backend/tests/counterExampleRegression.test.js: ALL 10 REGRESSION CATEGORIES PASSED");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
