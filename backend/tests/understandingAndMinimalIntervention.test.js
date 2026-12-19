const assert = require("node:assert");
const { evaluateAuthoritativeAttempt } = require("../services/attemptAuthorityService");
const backendIntelligence = require("../intelligence");

const FORBIDDEN_API_KEYS = new Set([
  "evidence",
  "candidateFindings",
  "analysis",
  "ans",
  "evaluationCriteria",
  "misconceptionRegistry",
  "ruleWeights",
  "expectedAnswer",
]);

function assertNoForbiddenKeys(obj, path = "root", includeEvidenceIds = false) {
  if (!obj || typeof obj !== "object") return;
  if (Array.isArray(obj)) {
    obj.forEach((item, idx) => assertNoForbiddenKeys(item, `${path}[${idx}]`, includeEvidenceIds));
    return;
  }
  for (const [k, v] of Object.entries(obj)) {
    assert.ok(!FORBIDDEN_API_KEYS.has(k), `Forbidden key "${k}" leaked at ${path}.${k}`);
    if (includeEvidenceIds && k === "evidenceIds") {
      assert.fail(`Forbidden key "evidenceIds" leaked into feedbackDto at ${path}.${k}`);
    }
    assertNoForbiddenKeys(v, `${path}.${k}`, includeEvidenceIds);
  }
  if (path === "root" && obj.feedbackDto) {
    assertNoForbiddenKeys(obj.feedbackDto, "feedbackDto", true);
  }
}

async function runAttempt({ id, subject, topic, skillId, q, ans, steps, answer, work = "", expectedSequence }) {
  return evaluateAuthoritativeAttempt({
    payload: {
      submission_id: `sub_mi_${id}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      question_key: id,
      subject_id: subject,
      topic_key: `${subject}|t|${topic}`,
      user_answer: answer,
      user_work: work,
    },
    userId: "mi_user_1",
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
  const { buildUnderstandingProfile, planMinimalIntervention } =
    await backendIntelligence.loadModules();

  // 1. Correct formula + substitution, wrong arithmetic -> preserve formula & substitution
  const physFormulaRes = await runAttempt({
    id: "q_phys_formula",
    subject: "physics",
    topic: "kinematics",
    skillId: "phys-kinematics-speed",
    q: "Calculate the speed of an object travelling 120 metres in 10 seconds.",
    ans: "12 m/s",
    answer: "1200 m/s",
    work: "Formula: speed = distance / time\nSubstitution: speed = 120 / 10\nCalculation: speed = 1200 m/s",
  });
  const physSkills = physFormulaRes.feedbackDto.feedback.demonstratedUnderstanding.map((d) => d.skillId);
  assert.ok(physSkills.includes("formula_selection"), "Formula selection must be preserved");
  assert.ok(physSkills.includes("value_substitution"), "Value substitution must be preserved");
  assert.ok(physSkills.includes("unit_selection"), "Unit selection must be preserved");
  assert.strictEqual(physFormulaRes.feedbackDto.repair.fullConceptReteaching, false);
  assert.strictEqual(physFormulaRes.feedbackDto.repair.retestSkillId, "phys-kinematics-speed");
  assertNoForbiddenKeys(physFormulaRes, "physFormulaRes");

  // 2. Correct calculation, wrong unit -> unit_alignment intervention
  const unitOnlyRes = await runAttempt({
    id: "q_unit_only",
    subject: "physics",
    topic: "kinematics",
    skillId: "phys-kinematics-speed",
    q: "Calculate speed of 120 km in 3 hours",
    ans: "40 km/h",
    answer: "40 km",
    work: "Speed = 120 / 3\nSpeed = 40 km",
  });
  assert.strictEqual(unitOnlyRes.feedbackDto.repair.interventionType, "unit_alignment");
  assert.strictEqual(unitOnlyRes.feedbackDto.repair.fullConceptReteaching, false);
  assert.strictEqual(unitOnlyRes.feedbackDto.repair.retestRequired, true);
  assert.ok(
    unitOnlyRes.feedbackDto.feedback.demonstratedUnderstanding.some((d) => d.skillId === "numerical_calculation"),
    "Numerical calculation must be preserved on unit-only error"
  );
  assertNoForbiddenKeys(unitOnlyRes, "unitOnlyRes");

  // 3. Correct first steps, wrong final procedure -> preserve valid steps
  const validStepsRes = await runAttempt({
    id: "q_valid_steps",
    subject: "mathematics",
    topic: "linear-equations",
    skillId: "math-algebra-linear",
    q: "Solve 2x + 3 = 11",
    ans: "4",
    answer: "7",
    work: "2x + 3 = 11\n2x = 11 + 3\nx = 7",
  });
  assert.ok(validStepsRes.feedbackDto.feedback.demonstratedUnderstanding.length > 0);
  assert.strictEqual(validStepsRes.feedbackDto.repair.fullConceptReteaching, false);
  assertNoForbiddenKeys(validStepsRes, "validStepsRes");

  // 4. Correct final answer, invalid reasoning -> do NOT claim reasoning understanding
  const invalidReasonProfile = buildUnderstandingProfile({
    diagnosis: { state: "DIAGNOSED", diagnosedSkillId: "math-fractions-addition", diagnosis: { brokenAt: "added_denominators", explanation: "Invalid step" } },
    evaluation: { isCorrect: true, isWorkCorrect: false },
    evidence: { working: "1/2 + 1/3 = 2/5" },
    question: { id: "q_inv", skillId: "math-fractions-addition", steps: ["step1", "step2"] },
    studentAnswer: "5/6",
    userWork: "1/2 + 1/3 = 2/5",
  });
  assert.ok(invalidReasonProfile.failedUnderstanding.length > 0, "Invalid working must be in failedUnderstanding");
  assert.ok(
    !invalidReasonProfile.demonstratedUnderstanding.some((d) => d.skillId === "calculation_execution"),
    "Must not claim calculation execution mastery when working is invalid"
  );

  // 5. Correct final answer without working -> marks intermediate_reasoning as unproven
  const noWorkProfile = buildUnderstandingProfile({
    diagnosis: { state: "CORRECT" },
    evaluation: { isCorrect: true },
    evidence: { working: "" },
    question: { id: "q_nowork", skillId: "math-algebra", steps: ["s1", "s2"] },
    studentAnswer: "4",
    userWork: "",
  });
  assert.ok(noWorkProfile.unprovenUnderstanding.some((u) => u.skillId === "intermediate_reasoning"));

  // 6. Bare incorrect answer & insufficient evidence -> request_additional_evidence, no invented skills
  const bareRes = await runAttempt({
    id: "q_bare_mi",
    subject: "mathematics",
    topic: "addition",
    skillId: "math-numbers-addition",
    q: "Calculate 15 + 27",
    ans: "42",
    answer: "99",
    work: "",
  });
  assert.strictEqual(bareRes.feedbackDto.feedback.demonstratedUnderstanding.length, 0);
  assert.strictEqual(bareRes.feedbackDto.repair.interventionType, "request_additional_evidence");
  assert.strictEqual(bareRes.feedbackDto.repair.certainty, "insufficient_evidence");
  assertNoForbiddenKeys(bareRes, "bareRes");

  // 7. Prerequisite repair preserves Diagnosed Skill === Retest Skill
  const prereqPlan = planMinimalIntervention({
    diagnosis: { state: "DIAGNOSED", skill: { id: "math-algebra-linear" }, diagnosis: { category: "procedural_error" } },
    evaluation: { isCorrect: false, missingRequirements: [] },
    understanding: { demonstratedUnderstanding: [] },
    repairPlan: { diagnosedSkillId: "math-algebra-linear", prerequisiteSkillId: "math-integers-signs" },
    question: { skillId: "math-algebra-linear" },
  });
  assert.strictEqual(prereqPlan.interventionType, "prerequisite_repair");
  assert.strictEqual(prereqPlan.prerequisiteSkillId, "math-integers-signs");
  assert.strictEqual(prereqPlan.retestSkillId, "math-algebra-linear");

  // 8. Conceptual error -> conceptual_explanation
  const conceptPlan = planMinimalIntervention({
    diagnosis: { state: "DIAGNOSED", skill: { id: "math-fractions-addition" }, diagnosis: { category: "misconception", brokenAt: "concept_gap" } },
    evaluation: { isCorrect: false, missingRequirements: [] },
    understanding: { demonstratedUnderstanding: [] },
    question: { skillId: "math-fractions-addition" },
  });
  assert.strictEqual(conceptPlan.interventionType, "conceptual_explanation");
  assert.strictEqual(conceptPlan.fullConceptReteaching, true);
  assert.strictEqual(conceptPlan.retestRequired, true);

  // 9. Repeated identical input -> deterministic intervention
  const det1 = await runAttempt({
    id: "q_det_mi",
    subject: "physics",
    topic: "kinematics",
    skillId: "phys-kinematics-speed",
    q: "Calculate speed of 120 km in 3 hours",
    ans: "40 km/h",
    answer: "40 km",
    work: "Speed = 120 / 3\nSpeed = 40 km",
  });
  const det2 = await runAttempt({
    id: "q_det_mi",
    subject: "physics",
    topic: "kinematics",
    skillId: "phys-kinematics-speed",
    q: "Calculate speed of 120 km in 3 hours",
    ans: "40 km/h",
    answer: "40 km",
    work: "Speed = 120 / 3\nSpeed = 40 km",
  });
  assert.deepStrictEqual(det1.feedbackDto.repair, det2.feedbackDto.repair);
  assert.deepStrictEqual(
    det1.feedbackDto.feedback.demonstratedUnderstanding,
    det2.feedbackDto.feedback.demonstratedUnderstanding
  );

  // 10. Five-subject non-regression (Chemistry, Biology, English)
  const chemOk = await runAttempt({
    id: "q_chem_mi",
    subject: "chemistry",
    topic: "molar-mass",
    skillId: "chem-molar-mass",
    q: "Calculate molar mass of CO2 (C=12, O=16)",
    ans: "44 g/mol",
    answer: "44 g/mol",
  });
  const bioOk = await runAttempt({
    id: "q_bio_mi",
    subject: "biology",
    topic: "cell-division",
    skillId: "bio-mitosis-sequence",
    q: "Order mitosis",
    expectedSequence: ["Prophase", "Metaphase", "Anaphase", "Telophase"],
    answer: "Prophase -> Metaphase -> Anaphase -> Telophase",
  });
  const engOk = await runAttempt({
    id: "q_eng_mi",
    subject: "english",
    topic: "grammar",
    skillId: "eng-tense-past",
    q: "Rewrite in past tense",
    ans: "She went home.",
    answer: "She went home.",
  });
  assert.strictEqual(chemOk.server_is_correct, true);
  assert.strictEqual(bioOk.server_is_correct, true);
  assert.strictEqual(engOk.server_is_correct, true);

  console.log("backend/tests/understandingAndMinimalIntervention.test.js: ALL CHECKS PASSED");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
