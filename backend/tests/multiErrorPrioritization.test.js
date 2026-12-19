const assert = require("node:assert");
const backendIntelligence = require("../intelligence");
const { evaluateAuthoritativeAttempt } = require("../services/attemptAuthorityService");

const FORBIDDEN_API_KEYS = new Set([
  "evidence",
  "candidateFindings",
  "analysis",
  "ans",
  "evaluationCriteria",
  "misconceptionRegistry",
  "ruleWeights",
  "expectedAnswer",
  "dependencyIds",
  "evidenceReferences",
  "findingId",
  "cycleDetected",
]);

function assertNoForbiddenDtoKeys(obj, path = "feedbackDto", checkEvidenceIds = true) {
  if (!obj || typeof obj !== "object") return;
  if (Array.isArray(obj)) {
    obj.forEach((item, idx) => assertNoForbiddenDtoKeys(item, `${path}[${idx}]`, checkEvidenceIds));
    return;
  }
  for (const [k, v] of Object.entries(obj)) {
    assert.ok(!FORBIDDEN_API_KEYS.has(k), `Forbidden internal key "${k}" leaked at ${path}.${k}`);
    if (checkEvidenceIds && k === "evidenceIds") {
      assert.fail(`Forbidden key "evidenceIds" leaked at ${path}.${k}`);
    }
    assertNoForbiddenDtoKeys(v, `${path}.${k}`, checkEvidenceIds);
  }
}

async function main() {
  const { prioritizeAndSequenceRepairs, multiErrorEngine } = await backendIntelligence.loadModules();
  const { FINDING_CERTAINTY, PRIORITY_CATEGORIES } = multiErrorEngine;

  // 1. Single confirmed error -> normal repair behaviour
  const s1 = prioritizeAndSequenceRepairs({
    findings: [
      { findingId: "f1", errorType: "arithmetic_slip", skillId: "math-bodmas", certainty: "CONFIRMED", evidenceLocation: "step_2" },
    ],
    question: { skillId: "math-bodmas" },
  });
  assert.strictEqual(s1.repairSequence.length, 1);
  assert.strictEqual(s1.primaryIntervention.interventionType, "arithmetic_correction");
  assert.strictEqual(s1.retestSkillId, "math-bodmas");

  // 2. Two duplicate findings -> one repair, both preserved in group
  const s2 = prioritizeAndSequenceRepairs({
    findings: [
      { findingId: "f1", errorType: "arithmetic_slip", skillId: "math-bodmas", certainty: "CONFIRMED", evidenceLocation: "step_2", evidenceReferences: ["ev1"] },
      { findingId: "f2", errorType: "step_sequence", skillId: "math-bodmas", certainty: "CONFIRMED", evidenceLocation: "step_2", evidenceReferences: ["ev2"] },
    ],
    question: { skillId: "math-bodmas" },
  });
  assert.strictEqual(s2.groups.length, 1);
  assert.deepStrictEqual(s2.groups[0].memberFindingIds, ["f1", "f2"]);
  assert.strictEqual(s2.repairSequence.length, 1);

  // 3. Two independent confirmed errors (Chemistry: balancing + chemical symbol) -> both retained & sequenced
  const s3 = prioritizeAndSequenceRepairs({
    findings: [
      { findingId: "f1", errorType: "equation_balancing", skillId: "chem-balancing", certainty: "CONFIRMED", evidenceLocation: "coefficients" },
      { findingId: "f2", errorType: "chemical_symbol", skillId: "chem-balancing", certainty: "CONFIRMED", evidenceLocation: "reactant_1" },
    ],
    question: { skillId: "chem-balancing" },
  });
  assert.strictEqual(s3.findings.length, 2);
  assert.strictEqual(s3.repairSequence.length, 2);
  assert.strictEqual(s3.repairSequence[0].status, "selected");
  assert.strictEqual(s3.repairSequence[1].status, "pending");

  // 4 & 5. Dependent errors + correct intermediate calculation after wrong formula -> no fabricated arithmetic error
  const s4 = prioritizeAndSequenceRepairs({
    findings: [
      { findingId: "f_formula", errorType: "formula_selection", skillId: "phys-speed", certainty: "CONFIRMED", evidenceLocation: "step_1", isFoundational: true },
      { findingId: "f_down", errorType: "result_divergence", skillId: "phys-speed", certainty: "CONFIRMED", evidenceLocation: "step_3", dependencyIds: ["f_formula"], isDownstreamConsequence: true },
    ],
    question: { skillId: "phys-speed" },
  });
  assert.strictEqual(s4.primaryIntervention.findingId, "f_formula");
  assert.strictEqual(s4.primaryIntervention.interventionType, "formula_selection");
  assert.strictEqual(s4.deferredFindings.length, 1);
  assert.strictEqual(s4.repairSequence.length, 1);

  // 6. Three errors with two related findings -> related grouped, independent preserved
  const s6 = prioritizeAndSequenceRepairs({
    findings: [
      { findingId: "f1", errorType: "arithmetic_slip", skillId: "phys-speed", certainty: "CONFIRMED", evidenceLocation: "step_2" },
      { findingId: "f2", errorType: "calculation_slip", skillId: "phys-speed", certainty: "CONFIRMED", evidenceLocation: "step_2" },
      { findingId: "f3", errorType: "unit_mismatch", skillId: "phys-speed", certainty: "CONFIRMED", evidenceLocation: "final_unit" },
    ],
    question: { skillId: "phys-speed" },
  });
  assert.strictEqual(s6.groups.length, 2);
  assert.strictEqual(s6.repairSequence.length, 2);

  // 7. Confirmed and probable findings -> certainty preserved, confirmed wins primary
  const s7 = prioritizeAndSequenceRepairs({
    findings: [
      { findingId: "f_prob", errorType: "formula_selection", skillId: "math-alg", certainty: "PROBABLE", evidenceLocation: "step_1" },
      { findingId: "f_conf", errorType: "sign_error", skillId: "math-alg", certainty: "CONFIRMED", evidenceLocation: "step_2" },
    ],
    question: { skillId: "math-alg" },
  });
  assert.strictEqual(s7.primaryIntervention.findingId, "f_conf");
  assert.strictEqual(s7.unresolvedFindings.length, 1);
  assert.strictEqual(s7.unresolvedFindings[0].certainty, FINDING_CERTAINTY.PROBABLE);

  // 8. Two probable findings -> no fabricated confirmed primary diagnosis
  const s8 = prioritizeAndSequenceRepairs({
    findings: [
      { findingId: "f_p1", errorType: "arithmetic_slip", skillId: "math-alg", certainty: "PROBABLE", evidenceLocation: "step_1" },
      { findingId: "f_p2", errorType: "sign_error", skillId: "math-alg", certainty: "PROBABLE", evidenceLocation: "step_2" },
    ],
    question: { skillId: "math-alg" },
  });
  assert.strictEqual(s8.repairSequence.length, 0);
  assert.strictEqual(s8.primaryIntervention.interventionType, "request_additional_evidence");

  // 9. Unsupported finding -> no invented repair
  const s9 = prioritizeAndSequenceRepairs({
    findings: [
      { findingId: "f_unsup", errorType: "unsupported_evaluation", skillId: "eng-essay", certainty: "UNSUPPORTED", evidenceLocation: "whole_response" },
    ],
    question: { skillId: "eng-essay" },
  });
  assert.strictEqual(s9.primaryIntervention.interventionType, "unsupported_no_repair");
  assert.strictEqual(s9.primaryIntervention.retestRequired, false);

  // 10. Conflicting certainty on same location -> not forced-merged
  const s10 = prioritizeAndSequenceRepairs({
    findings: [
      { findingId: "f_c", errorType: "sign_error", skillId: "math-alg", certainty: "CONFIRMED", evidenceLocation: "step_2" },
      { findingId: "f_p", errorType: "sign_error", skillId: "math-alg", certainty: "PROBABLE", evidenceLocation: "step_2" },
    ],
    question: { skillId: "math-alg" },
  });
  assert.strictEqual(s10.groups.length, 2);

  // 11. Correct demonstrated steps + later error -> understanding preserved
  const s11 = await evaluateAuthoritativeAttempt({
    payload: {
      submission_id: "sub_me_11",
      question_key: "q_me_11",
      subject_id: "physics",
      topic_key: "physics|kinematics|speed",
      user_answer: "1200",
      user_work: "Formula: speed = distance / time\nSubstitution: speed = 120 / 10\nCalculation: speed = 1200",
    },
    userId: "me_user_1",
    resolveQuestion: async () => ({
      id: "q_me_11",
      subject: "physics",
      topic: "speed",
      skillId: "phys-kinematics-speed",
      q: "Calculate speed of 120 m in 10 s",
      ans: "12 m/s",
    }),
  });
  assert.ok(s11.feedbackDto.feedback.demonstratedUnderstanding.some((d) => d.skillId === "formula_selection"));
  assert.ok(s11.feedbackDto.repair.repairSequence.length >= 1);
  assertNoForbiddenDtoKeys(s11.feedbackDto);

  // 12. Multiple prerequisite relationships via OfflineSkillGraph
  const s12 = prioritizeAndSequenceRepairs({
    findings: [
      { findingId: "f_main", errorType: "procedural_error", skillId: "math-fractions-addition", certainty: "CONFIRMED", evidenceLocation: "step_2" },
      { findingId: "f_pre", errorType: "procedural_error", skillId: "math-fractions-common-denominator", certainty: "CONFIRMED", evidenceLocation: "step_1" },
    ],
    question: { skillId: "math-fractions-addition" },
  });
  assert.strictEqual(s12.primaryIntervention.findingId, "f_pre");
  assert.strictEqual(s12.retestSkillId, "math-fractions-addition");

  // 13. Dependency cycle -> safe cycle handling, no infinite traversal
  const s13 = prioritizeAndSequenceRepairs({
    findings: [
      { findingId: "fa", errorType: "procedural_error", skillId: "s1", certainty: "CONFIRMED", evidenceLocation: "s1", dependencyIds: ["fb"] },
      { findingId: "fb", errorType: "unit_mismatch", skillId: "s1", certainty: "CONFIRMED", evidenceLocation: "s2", dependencyIds: ["fa"] },
    ],
    question: { skillId: "s1" },
  });
  assert.strictEqual(s13.cycleDetected, true);
  assert.strictEqual(s13.repairSequence.length, 2);

  // 14. Repeated identical input -> deterministic output
  const s14a = prioritizeAndSequenceRepairs({
    findings: [
      { findingId: "f1", errorType: "arithmetic_slip", skillId: "math-bodmas", certainty: "CONFIRMED", evidenceLocation: "step_2" },
      { findingId: "f2", errorType: "unit_mismatch", skillId: "math-bodmas", certainty: "CONFIRMED", evidenceLocation: "final_unit" },
    ],
    question: { skillId: "math-bodmas" },
  });
  const s14b = prioritizeAndSequenceRepairs({
    findings: [
      { findingId: "f1", errorType: "arithmetic_slip", skillId: "math-bodmas", certainty: "CONFIRMED", evidenceLocation: "step_2" },
      { findingId: "f2", errorType: "unit_mismatch", skillId: "math-bodmas", certainty: "CONFIRMED", evidenceLocation: "final_unit" },
    ],
    question: { skillId: "math-bodmas" },
  });
  assert.deepStrictEqual(s14a, s14b);

  // 15. Same skill, different independent errors -> not merged
  assert.strictEqual(s3.groups.length, 2);

  // 16. Original diagnosed skill preserved as retestSkillId across all sequences
  assert.ok(s12.repairSequence.every((step) => step.retestSkillId === "math-fractions-addition"));

  // 17. Five-subject coverage (Biology & English multi-finding)
  const s17Bio = prioritizeAndSequenceRepairs({
    findings: [
      { findingId: "fb1", errorType: "process_sequence", skillId: "bio-mitosis", certainty: "CONFIRMED", evidenceLocation: "step_2" },
      { findingId: "fb2", errorType: "missing_terminology", skillId: "bio-mitosis", certainty: "CONFIRMED", evidenceLocation: "explanation" },
    ],
    question: { skillId: "bio-mitosis" },
  });
  const s17Eng = prioritizeAndSequenceRepairs({
    findings: [
      { findingId: "fe1", errorType: "grammar_tense", skillId: "eng-past", certainty: "CONFIRMED", evidenceLocation: "verb_1" },
      { findingId: "fe2", errorType: "punctuation", skillId: "eng-past", certainty: "CONFIRMED", evidenceLocation: "end_mark" },
    ],
    question: { skillId: "eng-past" },
  });
  assert.strictEqual(s17Bio.repairSequence.length, 2);
  assert.strictEqual(s17Eng.repairSequence.length, 2);

  // 18. Pre-arbitration DiagnosticEngine.candidateFindings reaches multiErrorEngine intact & is stripped from DTO
  const diagWithMultiCandidates = await backendIntelligence.diagnoseSubmission({
    submission: {
      submissionId: "sub_cand_multi",
      answer: "7",
      work: "2x + 3 = 11\n2x = 11 + 3\nx = 7",
      subjectId: "mathematics",
      topicId: "linear-equations",
    },
    question: {
      id: "q_cand_multi",
      subject: "mathematics",
      topic: "linear-equations",
      skillId: "math-algebra-linear",
      q: "Solve 2x + 3 = 11",
      ans: "4",
    },
  });
  assert.ok(
    Array.isArray(diagWithMultiCandidates.candidateFindings) &&
      diagWithMultiCandidates.candidateFindings.length >= 1,
    "DiagnosticEngine must preserve candidateFindings for multiErrorEngine"
  );
  const seqFromDiag = prioritizeAndSequenceRepairs({
    diagnosis: diagWithMultiCandidates,
    question: { skillId: "math-algebra-linear" },
  });
  assert.strictEqual(
    seqFromDiag.findings.length,
    diagWithMultiCandidates.candidateFindings.length,
    "multiErrorEngine must receive the complete candidateFindings collection"
  );
  const sanitizedDiag = backendIntelligence.sanitizeLearningDiagnosisForClient(diagWithMultiCandidates);
  assertNoForbiddenDtoKeys(sanitizedDiag, "sanitizedDiag", false);

  // 19. Unproven downstream flag without a confirmed root dependency is NOT deferred
  const unprovenDownstream = prioritizeAndSequenceRepairs({
    findings: [
      { findingId: "f_prob_root", errorType: "formula_selection", skillId: "phys-speed", certainty: "PROBABLE", evidenceLocation: "step_1" },
      { findingId: "f_conf_step", errorType: "arithmetic_slip", skillId: "phys-speed", certainty: "CONFIRMED", evidenceLocation: "step_2", dependencyIds: ["f_prob_root"], isDownstreamConsequence: true },
    ],
    question: { skillId: "phys-speed" },
  });
  assert.strictEqual(unprovenDownstream.deferredFindings.length, 0, "Must not defer confirmed error behind probable root");
  assert.strictEqual(unprovenDownstream.primaryIntervention.findingId, "f_conf_step");
  assert.ok(s4.deferredFindings.every((d) => d.status !== "selected" && d.status !== "repaired"));

  console.log("backend/tests/multiErrorPrioritization.test.js: ALL 19 SCENARIOS PASSED");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
