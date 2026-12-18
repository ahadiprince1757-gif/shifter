const assert = require("node:assert");
const { evaluateAuthoritativeAttempt } = require("../services/attemptAuthorityService");
const { AUTHORITY_STATUS } = require("../contracts/authorityContract");

async function main() {
  // 1. Physics unit equivalence: server verifies "36 km/h" == "10 m/s" via backend/intelligence
  const physRes = await evaluateAuthoritativeAttempt({
    payload: {
      submission_id: "sub_eval_phys_1",
      question_key: "q_phys_1",
      subject_id: "physics",
      user_answer: "36 km/h",
      client_is_correct: false, // Client falsely marked wrong -> server overrides!
      client_score: 0,
      evaluatorVersion: "0.0.1-downgrade", // Must be ignored
    },
    userId: "user_1",
    resolveQuestion: async () => ({
      id: "q_phys_1",
      subject: "physics",
      q: "Calculate speed of 36 km in 1 hour in m/s",
      ans: "10 m/s",
    }),
  });

  assert.strictEqual(physRes.server_is_correct, true);
  assert.strictEqual(physRes.server_score, 100);
  assert.strictEqual(physRes.authority_status, AUTHORITY_STATUS.SERVER_OVERRIDDEN);
  assert.strictEqual(physRes.evaluator_version, "1.0.0");
  assert.strictEqual(physRes.evaluation.analysis, undefined);

  // 2. Chemistry step localization: 12 + (2 * 16) -> 12 + 32 -> 45
  const chemRes = await evaluateAuthoritativeAttempt({
    payload: {
      submission_id: "sub_eval_chem_1",
      question_key: "q_chem_1",
      subject_id: "chemistry",
      user_answer: "45 g/mol",
      user_work: "12 + (2 * 16)\n12 + 32\n45",
      client_is_correct: true, // Forged client pass -> overridden!
      client_score: 100,
    },
    userId: "user_1",
    resolveQuestion: async () => ({
      id: "q_chem_1",
      subject: "chemistry",
      q: "Molar mass of CO2",
      ans: "44 g/mol",
    }),
  });

  assert.strictEqual(chemRes.server_is_correct, false);
  assert.strictEqual(chemRes.authority_status, AUTHORITY_STATUS.SERVER_OVERRIDDEN);
  assert.strictEqual(chemRes.evaluation.firstInvalidActionIndex, 2);
  assert.strictEqual(chemRes.evaluation.sequenceAnalysis.sequencePosition, 3);

  console.log("backend/tests/evaluationMigration.test.js: ALL CHECKS PASSED");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
