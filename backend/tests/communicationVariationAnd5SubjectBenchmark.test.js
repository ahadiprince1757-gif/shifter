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

async function runAttempt({ id, subject, topic, skillId, q, ans, answer, work = "", expectedSequence, requiredConcepts, history = [] }) {
  return evaluateAuthoritativeAttempt({
    payload: {
      submission_id: `sub_bench_${id}`,
      question_key: id,
      subject_id: subject,
      topic_key: `${subject}|bench|${topic}`,
      user_answer: answer,
      user_work: work,
      history_records: history,
    },
    userId: "bench_user_1",
    resolveQuestion: async () =>
      q
        ? { id, subject, topic, skillId, q, ans, expectedSequence, requiredConcepts }
        : null,
  });
}

async function main() {
  const { selectControlledAssessmentStatement, APPROVED_TEMPLATE_FAMILIES } =
    await backendIntelligence.loadModules();

  // 1. Vertical Slice: Confirmed formula + arithmetic error produces bounded alternatives
  const v0 = selectControlledAssessmentStatement({
    status: "DIAGNOSED",
    hasFormulaDemonstrated: true,
    isArithmeticError: true,
    variantIndex: 0,
  });
  const v1 = selectControlledAssessmentStatement({
    status: "DIAGNOSED",
    hasFormulaDemonstrated: true,
    isArithmeticError: true,
    variantIndex: 1,
  });
  const v2 = selectControlledAssessmentStatement({
    status: "DIAGNOSED",
    hasFormulaDemonstrated: true,
    isArithmeticError: true,
    variantIndex: 2,
  });
  assert.strictEqual(new Set([v0, v1, v2]).size, 3, "Must provide 3 distinct approved alternatives");
  assert.ok(APPROVED_TEMPLATE_FAMILIES.CONFIRMED_FORMULA_ARITHMETIC.includes(v0));

  // Determinism: same seed always selects same variant
  const d1 = selectControlledAssessmentStatement({
    status: "DIAGNOSED",
    hasFormulaDemonstrated: true,
    isArithmeticError: true,
    seed: "sub_det_1:arith",
  });
  const d2 = selectControlledAssessmentStatement({
    status: "DIAGNOSED",
    hasFormulaDemonstrated: true,
    isArithmeticError: true,
    seed: "sub_det_1:arith",
  });
  assert.strictEqual(d1, d2);

  // Uncertainty preservation: PROBABLE/INCONCLUSIVE never uses confirmed phrasing
  const unc = selectControlledAssessmentStatement({ status: "PROBABLE", seed: "sub_p" });
  assert.ok(/can't confirm|not enough working/i.test(unc));

  // Unsupported stays honest
  const unsupPhrase = selectControlledAssessmentStatement({ isUnsupported: true });
  assert.strictEqual(unsupPhrase, "This response format cannot be automatically evaluated.");

  // 2. Five-Subject Benchmark
  // Subject 1: Mathematics (correct + confirmed BODMAS + recurring)
  const mathOk = await runAttempt({
    id: "m_ok",
    subject: "mathematics",
    topic: "bodmas",
    skillId: "math-numbers-bodmas",
    q: "Calculate 12 + 16 * 2",
    ans: "44",
    answer: "44",
    work: "16 * 2 = 32\n12 + 32 = 44",
  });
  assert.strictEqual(mathOk.server_is_correct, true);
  assertNoForbiddenKeys(mathOk.feedbackDto);

  const mathRec = await runAttempt({
    id: "m_rec",
    subject: "mathematics",
    topic: "bodmas",
    skillId: "math-numbers-bodmas",
    q: "Calculate 12 + 16 * 2",
    ans: "44",
    answer: "56",
    work: "12 + 16 = 28\n28 * 2 = 56",
    history: [
      {
        user_id: "bench_user_1",
        submission_id: "sub_prev_m",
        skill_id: "math-numbers-bodmas",
        diagnosis: { state: "DIAGNOSED", diagnosis: { brokenAt: "arithmetic_error" } },
        status: "active",
      },
    ],
  });
  assert.strictEqual(mathRec.feedbackDto.isCorrect, false);
  assert.strictEqual(mathRec.feedbackDto.feedback.historyContext.state, "recurring_confirmed_error");
  assert.strictEqual(mathRec.feedbackDto.repair.retestSkillId, "math-numbers-bodmas");
  assertNoForbiddenKeys(mathRec.feedbackDto);

  // Subject 2: Chemistry (correct + missing unit/wrong molar mass)
  const chemOk = await runAttempt({
    id: "c_ok",
    subject: "chemistry",
    topic: "molar-mass",
    skillId: "chem-molar-mass",
    q: "Calculate molar mass of CO2 (C=12, O=16)",
    ans: "44 g/mol",
    answer: "44 g/mol",
  });
  assert.strictEqual(chemOk.server_is_correct, true);
  assertNoForbiddenKeys(chemOk.feedbackDto);

  const chemErr = await runAttempt({
    id: "c_err",
    subject: "chemistry",
    topic: "molar-mass",
    skillId: "chem-molar-mass",
    q: "Calculate molar mass of CO2 (C=12, O=16)",
    ans: "44 g/mol",
    answer: "45",
    work: "12 + 16 * 2 = 45",
  });
  assert.strictEqual(chemErr.feedbackDto.isCorrect, false);
  assert.strictEqual(chemErr.feedbackDto.repair.retestSkillId, "chem-molar-mass");
  assertNoForbiddenKeys(chemErr.feedbackDto);

  // Subject 3: Physics (minimal unit_alignment + different error same skill)
  const physUnit = await runAttempt({
    id: "p_unit",
    subject: "physics",
    topic: "kinematics",
    skillId: "phys-kinematics-speed",
    q: "Calculate speed of 120 km in 3 hours",
    ans: "40 km/h",
    answer: "40 km",
    work: "Speed = 120 / 3\nSpeed = 40 km",
    history: [
      {
        user_id: "bench_user_1",
        submission_id: "sub_prev_p",
        skill_id: "phys-kinematics-speed",
        errorPattern: "formula_selection",
        certainty: "CONFIRMED",
        status: "active",
      },
    ],
  });
  assert.strictEqual(physUnit.feedbackDto.repair.interventionType, "unit_alignment");
  assert.strictEqual(physUnit.feedbackDto.feedback.historyContext.state, "different_error_same_skill");
  assert.strictEqual(physUnit.feedbackDto.repair.retestSkillId, "phys-kinematics-speed");
  assertNoForbiddenKeys(physUnit.feedbackDto);

  // Subject 4: English (correct + missing capitalization/punctuation)
  const engOk = await runAttempt({
    id: "e_ok",
    subject: "english",
    topic: "grammar",
    skillId: "eng-tense-past",
    q: "Rewrite in past tense",
    ans: "She went home.",
    answer: "She went home.",
  });
  assert.strictEqual(engOk.server_is_correct, true);
  assertNoForbiddenKeys(engOk.feedbackDto);

  const engErr = await runAttempt({
    id: "e_err",
    subject: "english",
    topic: "grammar",
    skillId: "eng-tense-past",
    q: "Rewrite in past tense",
    ans: "She went home.",
    answer: "She go home.",
  });
  assert.strictEqual(engErr.feedbackDto.isCorrect, false);
  assertNoForbiddenKeys(engErr.feedbackDto);

  // Subject 5: Biology (sequence error + partial concepts)
  const bioSeqErr = await runAttempt({
    id: "b_seq",
    subject: "biology",
    topic: "cell-division",
    skillId: "bio-mitosis-sequence",
    q: "Order mitosis",
    expectedSequence: ["Prophase", "Metaphase", "Anaphase", "Telophase"],
    answer: "Prophase -> Anaphase -> Metaphase -> Telophase",
  });
  assert.strictEqual(bioSeqErr.feedbackDto.isCorrect, false);
  assert.strictEqual(bioSeqErr.feedbackDto.repair.retestSkillId, "bio-mitosis-sequence");
  assertNoForbiddenKeys(bioSeqErr.feedbackDto);

  // Inconclusive bare wrong answer & Unsupported question
  const bareInc = await runAttempt({
    id: "bare_inc",
    subject: "mathematics",
    topic: "addition",
    skillId: "math-add",
    q: "Calculate 15 + 27",
    ans: "42",
    answer: "99",
    work: "",
  });
  assert.strictEqual(bareInc.feedbackDto.diagnosis.status, "insufficient_evidence");
  assertNoForbiddenKeys(bareInc.feedbackDto);

  const unsup = await runAttempt({
    id: "unsup_q",
    subject: "english",
    topic: "essay",
    skillId: "eng-essay",
    q: null,
    ans: null,
    answer: "My essay",
  });
  assert.strictEqual(unsup.feedbackDto.diagnosis.status, "unsupported");
  assertNoForbiddenKeys(unsup.feedbackDto);

  console.log("backend/tests/communicationVariationAnd5SubjectBenchmark.test.js: ALL BENCHMARK CHECKS PASSED");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
