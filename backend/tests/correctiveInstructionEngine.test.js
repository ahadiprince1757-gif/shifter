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
  "priorConfirmedCount",
  "priorSamePatternCount",
  "last_submission_id",
  "dependencyIds",
  "evidenceReferences",
  "findingId",
  "cycleDetected",
  "principleId",
]);

function assertNoForbiddenKeys(obj, path = "feedbackDto") {
  if (!obj || typeof obj !== "object") return;
  if (Array.isArray(obj)) {
    obj.forEach((item, idx) => assertNoForbiddenKeys(item, `${path}[${idx}]`));
    return;
  }
  for (const [k, v] of Object.entries(obj)) {
    assert.ok(!FORBIDDEN_KEYS.has(k), `Forbidden key "${k}" leaked at ${path}.${k}`);
    if (k === "evidenceIds") assert.fail(`Forbidden key "evidenceIds" leaked at ${path}.${k}`);
    assertNoForbiddenKeys(v, `${path}.${k}`);
  }
}

async function runAttempt({ id, subject, topic, skillId, q, ans, steps, expectedSequence, requiredConcepts, answer, work = "" }) {
  return evaluateAuthoritativeAttempt({
    payload: {
      submission_id: `sub_ci_${id}`,
      question_key: id,
      subject_id: subject,
      topic_key: `${subject}|ci|${topic}`,
      user_answer: answer,
      user_work: work,
    },
    userId: "ci_user_1",
    resolveQuestion: async () =>
      q
        ? { id, subject, topic, skillId, q, ans, steps, expectedSequence, requiredConcepts }
        : null,
  });
}

async function main() {
  // Example A: Correct CO2 calculation -> status === "not_required", zero error corrections
  const exA = await runAttempt({
    id: "ex_a_co2",
    subject: "chemistry",
    topic: "molar-mass",
    skillId: "chem-molar-mass",
    q: "Calculate the molar mass of CO₂. Use C = 12 and O = 16.",
    ans: "44",
    answer: "44",
    work: "12 + 16 * 2\n12 + 32\n44",
  });
  assert.strictEqual(exA.server_is_correct, true);
  assert.strictEqual(exA.feedbackDto.feedback.correctiveInstruction.status, "not_required");
  assert.strictEqual(exA.feedbackDto.feedback.correctiveInstruction.corrections.length, 0);
  assertNoForbiddenKeys(exA.feedbackDto);

  // Example B: Incomplete Na2CO3 calculation -> WHERE, WHY, HOW (106 g mol^-1)
  const exB = await runAttempt({
    id: "ex_b_na2co3",
    subject: "chemistry",
    topic: "molar-mass",
    skillId: "chem-molar-mass",
    q: "Calculate the molar mass of Na2CO3. Use Na = 23, C = 12 and O = 16.",
    ans: "106 g mol^-1",
    answer: "44",
    work: "12 + 16 * 2\n12 + 32\n44",
  });
  const ciB = exB.feedbackDto.feedback.correctiveInstruction;
  assert.strictEqual(ciB.status, "available");
  assert.ok(ciB.corrections.length >= 1);
  assert.ok(/sodium|omitted/i.test(ciB.corrections[0].why.explanation));
  assert.strictEqual(ciB.corrections[0].how.finalAnswer.value, 106);
  assert.strictEqual(ciB.corrections[0].how.steps.length, 4);
  assertNoForbiddenKeys(exB.feedbackDto);

  // Example C: Mathematics 2x + 5 = 13 -> 2x = 13 + 5 -> x = 9
  const exC = await runAttempt({
    id: "ex_c_math",
    subject: "mathematics",
    topic: "linear-equations",
    skillId: "math-algebra-linear",
    q: "Solve 2x + 5 = 13.",
    ans: "4",
    answer: "9",
    work: "2x = 13 + 5\n2x = 18\nx = 9",
  });
  const ciC = exC.feedbackDto.feedback.correctiveInstruction;
  assert.strictEqual(ciC.status, "available");
  assert.ok(/Subtracting 5/i.test(ciC.corrections[0].why.explanation));
  assert.strictEqual(ciC.corrections[0].how.finalAnswer.value, 4);
  assertNoForbiddenKeys(exC.feedbackDto);

  // Example D: Physics 100 m in 20 s -> 100 * 20 = 2000
  const exD = await runAttempt({
    id: "ex_d_phys",
    subject: "physics",
    topic: "kinematics",
    skillId: "phys-kinematics-speed",
    q: "A body travels 100 metres in 20 seconds. Calculate speed.",
    ans: "5 m/s",
    answer: "2000",
    work: "100 * 20 = 2000",
  });
  const ciD = exD.feedbackDto.feedback.correctiveInstruction;
  assert.strictEqual(ciD.status, "available");
  assert.ok(/divided by time/i.test(ciD.corrections[0].why.explanation));
  assert.strictEqual(ciD.corrections[0].how.finalAnswer.value, 5);
  assert.strictEqual(ciD.corrections[0].how.finalAnswer.unit, "m/s");
  assertNoForbiddenKeys(exD.feedbackDto);

  // Example E: English subject-verb agreement ("The students was reading.")
  const exE = await runAttempt({
    id: "ex_e_eng",
    subject: "english",
    topic: "grammar",
    skillId: "eng-sva",
    q: "Correct the sentence: The students was reading.",
    ans: "The students were reading.",
    answer: "The students was reading.",
    work: "The students was reading.",
  });
  assert.strictEqual(exE.server_is_correct, false);
  assertNoForbiddenKeys(exE.feedbackDto);

  // Example F: Biology sequence error
  const exF = await runAttempt({
    id: "ex_f_bio",
    subject: "biology",
    topic: "cell-division",
    skillId: "bio-mitosis",
    q: "Order mitosis",
    expectedSequence: ["Prophase", "Metaphase", "Anaphase", "Telophase"],
    answer: "Prophase -> Anaphase -> Metaphase -> Telophase",
  });
  const ciF = exF.feedbackDto.feedback.correctiveInstruction;
  assert.strictEqual(ciF.status, "available");
  assert.strictEqual(ciF.corrections[0].where.locationType, "sequence_step");
  assert.strictEqual(ciF.corrections[0].how.steps.length, 4);
  assertNoForbiddenKeys(exF.feedbackDto);

  // Example G: Partially correct response -> preserves valid steps, corrects broken step, completes method
  const exG = await runAttempt({
    id: "ex_g_partial",
    subject: "physics",
    topic: "kinematics",
    skillId: "phys-kinematics-speed",
    q: "A body travels 120 metres in 10 seconds. Calculate speed.",
    ans: "12 m/s",
    answer: "1200 m/s",
    work: "Formula: speed = distance / time\nSubstitution: speed = 120 / 10\nCalculation: speed = 1200 m/s",
  });
  const ciG = exG.feedbackDto.feedback.correctiveInstruction;
  assert.strictEqual(ciG.status, "available");
  assert.ok(ciG.corrections[0].preservedUnderstanding.length > 0, "Valid steps/formula must be preserved");
  assert.strictEqual(ciG.corrections[0].how.finalAnswer.value, 12);
  assertNoForbiddenKeys(exG.feedbackDto);

  // Example H: Insufficient evidence / bare wrong answer -> insufficient_evidence, no fabricated correction
  const exH = await runAttempt({
    id: "ex_h_bare",
    subject: "mathematics",
    topic: "addition",
    skillId: "math-add",
    q: "Calculate 15 + 27",
    ans: "42",
    answer: "99",
    work: "",
  });
  assert.strictEqual(exH.feedbackDto.feedback.correctiveInstruction.status, "insufficient_evidence");
  assert.strictEqual(exH.feedbackDto.feedback.correctiveInstruction.corrections.length, 0);
  assertNoForbiddenKeys(exH.feedbackDto);

  // Determinism check
  const exB2 = await runAttempt({
    id: "ex_b_na2co3",
    subject: "chemistry",
    topic: "molar-mass",
    skillId: "chem-molar-mass",
    q: "Calculate the molar mass of Na2CO3. Use Na = 23, C = 12 and O = 16.",
    ans: "106 g mol^-1",
    answer: "44",
    work: "12 + 16 * 2\n12 + 32\n44",
  });
  assert.deepStrictEqual(
    exB.feedbackDto.feedback.correctiveInstruction,
    exB2.feedbackDto.feedback.correctiveInstruction
  );

  console.log("backend/tests/correctiveInstructionEngine.test.js: ALL CHECKS PASSED");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
