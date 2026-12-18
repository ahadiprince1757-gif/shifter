const assert = require("node:assert");
const { evaluateAuthoritativeMistake } = require("../services/diagnosticAuthorityService");

async function main() {
  // Verify /api/authority/mistake service response strips internal evidence bundle
  const res = await evaluateAuthoritativeMistake({
    payload: {
      submission_id: "sub_api_sec_1",
      topic_key: "math|fractions|addition",
      question_index: 0,
      subject_id: "mathematics",
      chapter_key: "fractions",
      topic_title: "addition",
      user_answer: "2/5",
      user_work: "1/2 + 1/3 = 2/5",
      client_skill_id: "wrong-forged-skill",
    },
    userId: "user_1",
    resolveQuestion: async () => ({
      id: "q_frac_api",
      subject: "mathematics",
      topic: "addition",
      skillId: "math-fractions-addition",
      q: "Add 1/2 + 1/3",
      ans: "5/6",
    }),
  });

  assert.strictEqual(res.status, "INSERTED");
  assert.strictEqual(res.server_skill_id, "math-fractions-addition");
  assert.strictEqual(res.overridden, true);
  assert.ok(res.server_diagnosis, "Sanitized server_diagnosis should be returned");
  assert.strictEqual(res.server_diagnosis.evidence, undefined, "Raw EvidenceBundle must not be exposed over API");
  assert.ok(res.server_diagnosis.response?.universalFeedback, "Learner-facing feedback must be preserved");

  console.log("backend/tests/protectedApiSecurity.test.js: ALL CHECKS PASSED");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
