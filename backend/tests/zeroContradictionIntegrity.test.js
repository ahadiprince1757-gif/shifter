const assert = require("node:assert");
const { evaluateAuthoritativeAttempt } = require("../services/attemptAuthorityService");
const { validateZeroContradiction } = require("../intelligence/zeroContradictionGate");

async function runCase({ id, subject, topic, skillId, q, ans, steps, expectedSequence, acceptedAnswers, subjective, answer, work = "" }) {
  return evaluateAuthoritativeAttempt({
    payload: {
      submission_id: `sub_zc_${id}`,
      question_key: id,
      subject_id: subject,
      topic_key: `${subject}|zc|${topic}`,
      user_answer: answer,
      user_work: work,
    },
    userId: "zc_user_1",
    resolveQuestion: async () =>
      q
        ? { id, subject, topic, skillId, q, ans, steps, expectedSequence, acceptedAnswers, subjective }
        : null,
  });
}

async function main() {
  // 1. Exact CO2 molar mass with valid working -> zero contradiction, correct!
  const co2Exact = await runCase({
    id: "co2_exact",
    subject: "chemistry",
    topic: "molar-mass",
    skillId: "chem-molar-mass",
    q: "Calculate the molar mass of CO₂. Use C = 12 and O = 16.",
    ans: "44",
    answer: "44",
    work: "12+16*2\n12+32\n44",
  });
  assert.strictEqual(co2Exact.server_is_correct, true);
  assert.strictEqual(co2Exact.feedbackDto.finalAnswerStatus, "correct");
  assert.strictEqual(co2Exact.feedbackDto.workingStatus, "valid");
  assert.strictEqual(co2Exact.feedbackDto.overallResult, "correct");
  assert.strictEqual(co2Exact.feedbackDto.diagnosis.status, "correct");
  assert.strictEqual(co2Exact.feedbackDto.repair?.retestRequired, false);
  assert.strictEqual(co2Exact.feedbackDto.repair?.interventionType, "affirmation_no_repair");

  // 2. CO2 with missing unit when ans='44 g/mol' -> numeric finalAnswerStatus='correct', workingStatus='valid', only required_unit violated/missing
  const co2MissingUnit = await runCase({
    id: "co2_unit",
    subject: "chemistry",
    topic: "molar-mass",
    skillId: "chem-molar-mass",
    q: "Calculate the molar mass of CO₂. Use C = 12 and O = 16.",
    ans: "44 g/mol",
    answer: "44",
    work: "12+16*2\n12+32\n44",
  });
  assert.strictEqual(co2MissingUnit.server_is_correct, false);
  assert.strictEqual(co2MissingUnit.feedbackDto.finalAnswerStatus, "correct");
  assert.strictEqual(co2MissingUnit.feedbackDto.workingStatus, "valid");
  assert.strictEqual(co2MissingUnit.feedbackDto.overallResult, "partially_correct");
  assert.ok(co2MissingUnit.feedbackDto.missingRequirements.includes("required_unit"));
  assert.strictEqual(co2MissingUnit.feedbackDto.repair.interventionType, "unit_alignment");

  // 3. CO2 with equivalent unit '44 g/mol' vs '44 g mol⁻¹' -> accepted
  const co2UnitEquiv = await runCase({
    id: "co2_equiv",
    subject: "chemistry",
    topic: "molar-mass",
    skillId: "chem-molar-mass",
    q: "Calculate the molar mass of CO₂. Use C = 12 and O = 16.",
    ans: "44 g mol⁻¹",
    answer: "44 g/mol",
    work: "12+16*2\n12+32\n44",
  });
  assert.strictEqual(co2UnitEquiv.server_is_correct, true);
  assert.strictEqual(co2UnitEquiv.feedbackDto.diagnosis.status, "correct");
  assert.strictEqual(co2UnitEquiv.feedbackDto.repair?.retestRequired, false);
  assert.strictEqual(co2UnitEquiv.feedbackDto.repair?.interventionType, "affirmation_no_repair");

  // 4. Correct answer WITHOUT working -> finalAnswerStatus='correct', workingStatus='absent', unprovenUnderstanding
  const noWorkCorrect = await runCase({
    id: "math_nowork",
    subject: "mathematics",
    topic: "bodmas",
    skillId: "math-numbers-bodmas",
    q: "Calculate 12 + 16 * 2",
    ans: "44",
    steps: ["16 * 2 = 32", "12 + 32 = 44"],
    answer: "44",
    work: "",
  });
  assert.strictEqual(noWorkCorrect.server_is_correct, true);
  assert.strictEqual(noWorkCorrect.feedbackDto.finalAnswerStatus, "correct");
  assert.strictEqual(noWorkCorrect.feedbackDto.workingStatus, "absent");
  assert.ok(noWorkCorrect.feedbackDto.feedback.unprovenUnderstanding.some((u) => u.skillId === "intermediate_reasoning"));

  // 5. Zero-Contradiction Gate blocks contradictory states
  const blockedCorrectErr = validateZeroContradiction({
    submissionId: "s1",
    evalResult: { isCorrect: true, workingStatus: "valid" },
    feedbackDto: {
      submissionId: "s1",
      isCorrect: true,
      diagnosis: { status: "confirmed" },
      repair: { retestRequired: true, repairSkillId: "k1", retestSkillId: "k1" },
      feedback: { message: "bad" },
    },
  });
  assert.strictEqual(blockedCorrectErr.valid, false);
  assert.ok(blockedCorrectErr.violations.includes("CORRECT_ANSWER_MARKED_CONFIRMED_ERROR"));
  assert.strictEqual(blockedCorrectErr.feedbackDto.integrityBlocked, true);
  assert.strictEqual(blockedCorrectErr.feedbackDto.repair, null);

  const blockedNoEvidence = validateZeroContradiction({
    submissionId: "s2",
    evalResult: { isCorrect: false, workingStatus: "absent", requirementsViolated: [], missingRequirements: [] },
    diagResult: { diagnosis: {} },
    feedbackDto: {
      submissionId: "s2",
      isCorrect: false,
      diagnosis: { status: "confirmed" },
      feedback: { message: "invented" },
    },
  });
  assert.strictEqual(blockedNoEvidence.valid, false);
  assert.ok(blockedNoEvidence.violations.includes("CONFIRMED_DIAGNOSIS_WITHOUT_EVIDENCE"));

  const blockedSkillMismatch = validateZeroContradiction({
    submissionId: "s3",
    evalResult: { isCorrect: false, workingStatus: "invalid", requirementsViolated: ["final_answer"] },
    diagResult: { diagnosis: { brokenAt: "slip" } },
    feedbackDto: {
      submissionId: "s3",
      isCorrect: false,
      diagnosis: { status: "confirmed" },
      repair: { retestRequired: true, repairSkillId: "skill_a", retestSkillId: "skill_b" },
      feedback: { message: "mismatch" },
    },
  });
  assert.strictEqual(blockedSkillMismatch.valid, false);
  assert.ok(blockedSkillMismatch.violations.includes("REPAIR_RETEST_SKILL_MISMATCH"));

  // 6. Five-subject non-contradiction check (Physics, English, Biology)
  const physOk = await runCase({
    id: "phys_ok",
    subject: "physics",
    topic: "kinematics",
    skillId: "phys-speed",
    q: "Calculate speed of 120 m in 10 s",
    ans: "12 m/s",
    answer: "12 m/s",
    work: "120 / 10 = 12",
  });
  assert.strictEqual(physOk.feedbackDto.isCorrect, true);
  assert.strictEqual(physOk.feedbackDto.repair?.retestRequired, false);
  assert.strictEqual(physOk.feedbackDto.repair?.interventionType, "affirmation_no_repair");

  const engOk = await runCase({
    id: "eng_ok",
    subject: "english",
    topic: "grammar",
    skillId: "eng-past",
    q: "Rewrite in past tense",
    ans: "She went home.",
    answer: "She went home.",
  });
  assert.strictEqual(engOk.feedbackDto.isCorrect, true);
  assert.strictEqual(engOk.feedbackDto.repair?.retestRequired, false);
  assert.strictEqual(engOk.feedbackDto.repair?.interventionType, "affirmation_no_repair");

  const bioOk = await runCase({
    id: "bio_ok",
    subject: "biology",
    topic: "cell-division",
    skillId: "bio-mitosis",
    q: "Order mitosis",
    expectedSequence: ["Prophase", "Metaphase", "Anaphase", "Telophase"],
    answer: "Prophase -> Metaphase -> Anaphase -> Telophase",
  });
  assert.strictEqual(bioOk.feedbackDto.isCorrect, true);
  assert.strictEqual(bioOk.feedbackDto.repair?.retestRequired, false);
  assert.strictEqual(bioOk.feedbackDto.repair?.interventionType, "affirmation_no_repair");

  console.log("backend/tests/zeroContradictionIntegrity.test.js: ALL INTEGRITY CHECKS PASSED");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
