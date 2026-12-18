const assert = require("node:assert");
const {
  buildDownloadableTopicBundle,
  resolveAuthoritativeQuestion,
} = require("../services/curriculumProtectionService");
const { evaluateAuthoritativeAttempt } = require("../services/attemptAuthorityService");

async function main() {
  // 1. Downloadable bundle retains notes & question stems while stripping protected intelligence
  const rawTopic = {
    id: "chem|atom|molar-mass",
    curriculum_id: "chemistry",
    chapter_id: "atom",
    topic: "Molar Mass",
    notes: ["Add atomic masses of all atoms in the formula."],
    qs: [
      {
        id: "q_co2",
        q: "Calculate the relative molecular mass of CO2 (C=12, O=16)",
        ans: "44 g/mol",
        evaluationCriteria: [{ criterionId: "molar_mass_sum" }],
        misconceptionSignatures: ["CO2_ADD_12_16"],
        probe: { question: "How many O atoms in CO2?" },
        skillId: "chem-molar-mass",
        subtopicId: "relative-molecular-mass",
      },
    ],
  };

  const bundle = buildDownloadableTopicBundle(rawTopic, "2026.2");
  assert.strictEqual(bundle.notes.length, 1);
  assert.strictEqual(bundle.qs[0].q, "Calculate the relative molecular mass of CO2 (C=12, O=16)");
  assert.strictEqual(bundle.qs[0].skillId, "chem-molar-mass");
  assert.strictEqual(bundle.qs[0].ans, undefined);
  assert.strictEqual(bundle.qs[0].evaluationCriteria, undefined);
  assert.strictEqual(bundle.qs[0].misconceptionSignatures, undefined);
  assert.strictEqual(bundle.qs[0].probe, undefined);

  // 2. Client cannot inject ans/evaluationCriteria, and version mismatch is detected
  let seenBody = null;
  const resolved = await resolveAuthoritativeQuestion({
    parsed: { sid: "chemistry" },
    body: {
      ans: "999",
      evaluationCriteria: [{ criterionId: "forged" }],
      curriculum_version: "2025.1",
    },
    resolveQuestion: async (_parsed, cleanBody) => {
      seenBody = cleanBody;
      return { id: "q_co2", subject: "chemistry", q: "Molar mass CO2", ans: "44 g/mol", curriculumVersion: "2026.2" };
    },
  });

  assert.strictEqual(seenBody.ans, undefined);
  assert.strictEqual(seenBody.evaluationCriteria, undefined);
  assert.strictEqual(resolved.curriculum_version, "2026.2");
  assert.strictEqual(resolved.version_mismatch, true);

  // 3. Authoritative attempt reports curriculum_version and version_mismatch cleanly
  const attemptRes = await evaluateAuthoritativeAttempt({
    payload: {
      submission_id: "sub_ver_1",
      question_key: "q_co2",
      subject_id: "chemistry",
      user_answer: "44 g/mol",
      curriculum_version: "2025.1",
    },
    userId: "user_1",
    resolveQuestion: async () => ({
      id: "q_co2",
      subject: "chemistry",
      q: "Molar mass CO2",
      ans: "44 g/mol",
      curriculumVersion: "2026.2",
    }),
  });

  assert.strictEqual(attemptRes.server_is_correct, true);
  assert.strictEqual(attemptRes.curriculum_version, "2026.2");
  assert.strictEqual(attemptRes.version_mismatch, true);

  console.log("backend/tests/curriculumProtection.test.js: ALL CHECKS PASSED");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
