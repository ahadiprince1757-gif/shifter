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

async function runCase({ id, subject, topic, skillId, q, ans, steps, why, formula, expectedSequence, requiredConcepts, acceptedAnswers, subjective, answer, work = "", history = [] }) {
  return evaluateAuthoritativeAttempt({
    payload: {
      submission_id: `sub_global_${id}`,
      question_key: id,
      subject_id: subject,
      topic_key: `${subject}|global|${topic}`,
      user_answer: answer,
      user_work: work,
      history_records: history,
    },
    userId: "global_bench_user",
    resolveQuestion: async () =>
      q
        ? { id, subject, topic, skillId, q, ans, steps, why, formula, expectedSequence, requiredConcepts, acceptedAnswers, subjective }
        : null,
  });
}

async function main() {
  // 1. Mathematics: calculation format, complete solution, counter-example + preserved understanding
  const mathRes = await runCase({
    id: "g_math_1",
    subject: "mathematics",
    topic: "bodmas",
    skillId: "math-numbers-bodmas",
    q: "Calculate 12 + 16 * 2",
    ans: "44",
    steps: ["16 * 2 = 32", "12 + 32 = 44"],
    why: "Multiplication is performed before addition.",
    answer: "56",
    work: "12 + 16 = 28\n28 * 2 = 56",
  });
  assert.strictEqual(mathRes.feedbackDto.contentFormat, "calculation");
  assert.strictEqual(mathRes.feedbackDto.feedback.instructionalSolution.completenessStatus, "complete");
  assert.strictEqual(mathRes.feedbackDto.feedback.counterExample.yourCalculation, "(12 + 16) × 2 = 56");
  assertNoForbiddenKeys(mathRes.feedbackDto);

  // 2. Chemistry: chemical_formula format + partial vs unavailable solution honesty
  const chemRes = await runCase({
    id: "g_chem_1",
    subject: "chemistry",
    topic: "molar-mass",
    skillId: "chem-molar-mass",
    q: "Calculate molar mass of CO2 (C=12, O=16)",
    ans: "44 g/mol",
    steps: ["C = 12", "O2 = 16 * 2 = 32", "Total = 44 g/mol"],
    answer: "44",
  });
  assert.strictEqual(chemRes.feedbackDto.contentFormat, "chemical_formula");
  assert.strictEqual(chemRes.feedbackDto.isCorrect, false);
  assert.ok(chemRes.feedbackDto.missingRequirements.includes("required_unit"));
  assert.strictEqual(chemRes.feedbackDto.repair.interventionType, "unit_alignment");
  assertNoForbiddenKeys(chemRes.feedbackDto);

  // 3. Physics: formula format + preserved formula/substitution/unit on arithmetic slip
  const physRes = await runCase({
    id: "g_phys_1",
    subject: "physics",
    topic: "kinematics",
    skillId: "phys-kinematics-speed",
    q: "Calculate speed of 120 m in 10 s",
    ans: "12 m/s",
    formula: "speed = distance / time",
    steps: ["speed = 120 / 10", "speed = 12 m/s"],
    answer: "1200 m/s",
    work: "Formula: speed = distance / time\nSubstitution: speed = 120 / 10\nCalculation: speed = 1200 m/s",
  });
  assert.strictEqual(physRes.feedbackDto.contentFormat, "formula");
  assert.ok(physRes.feedbackDto.feedback.demonstratedUnderstanding.some((d) => d.skillId === "formula_selection"));
  assert.strictEqual(physRes.feedbackDto.feedback.instructionalSolution.units, "m/s");
  assertNoForbiddenKeys(physRes.feedbackDto);

  // 4. English: grammar format + valid alternative accepted + subjective unsupported honest
  const engAlt = await runCase({
    id: "g_eng_alt",
    subject: "english",
    topic: "grammar",
    skillId: "eng-tense-past",
    q: "Rewrite in past tense: She goes home.",
    ans: "She went home.",
    acceptedAnswers: ["She walked home.", "She went back home."],
    answer: "She walked home.",
  });
  assert.strictEqual(engAlt.feedbackDto.contentFormat, "grammar");
  assert.strictEqual(engAlt.feedbackDto.isCorrect, true);
  assertNoForbiddenKeys(engAlt.feedbackDto);

  const engSubj = await runCase({
    id: "g_eng_subj",
    subject: "english",
    topic: "essay",
    skillId: "eng-essay",
    q: "Write a short paragraph about honesty.",
    subjective: true,
    answer: "Honesty builds trust.",
  });
  assert.strictEqual(engSubj.feedbackDto.isCorrect, false);
  assert.notStrictEqual(engSubj.feedbackDto.diagnosis.status, "confirmed");
  assertNoForbiddenKeys(engSubj.feedbackDto);

  // 5. Biology: biological_process sequence format + partial concept coverage
  const bioSeq = await runCase({
    id: "g_bio_seq",
    subject: "biology",
    topic: "cell-division",
    skillId: "bio-mitosis-sequence",
    q: "Order mitosis",
    expectedSequence: ["Prophase", "Metaphase", "Anaphase", "Telophase"],
    answer: "Prophase -> Metaphase -> Anaphase -> Telophase",
  });
  assert.strictEqual(bioSeq.feedbackDto.contentFormat, "biological_process");
  assert.strictEqual(bioSeq.feedbackDto.isCorrect, true);
  assert.strictEqual(bioSeq.feedbackDto.feedback.instructionalSolution.steps.length, 4);
  assertNoForbiddenKeys(bioSeq.feedbackDto);

  // 6. Unavailable solution content -> never fabricated
  const noSolRes = await runCase({
    id: "g_nosol",
    subject: "general",
    topic: "unknown",
    skillId: "gen-1",
    q: null,
    answer: "test",
  });
  assert.strictEqual(noSolRes.feedbackDto.feedback.instructionalSolution.completenessStatus, "unavailable");
  assert.ok(noSolRes.feedbackDto.feedback.instructionalSolution.limitationNote);
  assertNoForbiddenKeys(noSolRes.feedbackDto);

  console.log("backend/tests/globalFeedbackBenchmark.test.js: ALL GLOBAL BENCHMARK CHECKS PASSED");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
