const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const {
  evaluateSubmission,
  diagnoseSubmission,
  sanitizeLearningDiagnosisForClient,
} = require("../intelligence");

async function main() {
  // 1. Verify backend/intelligence/index.js has zero frontend/src imports
  const indexSrc = fs.readFileSync(path.resolve(__dirname, "../intelligence/index.js"), "utf8");
  assert.strictEqual(indexSrc.includes("frontend/src"), false, "Backend intelligence must not import frontend/src");

  // 2. Five-subject diagnosis directly from backend/intelligence
  const cases = [
    {
      name: "Mathematics fraction addition misconception",
      submission: { submissionId: "sub_be_math", studentAnswer: "2/5", userWork: "1/2 + 1/3 = 2/5" },
      question: { id: "q_m", subject: "mathematics", topic: "fractions", skillId: "math-fractions-addition", q: "Add 1/2 + 1/3", ans: "5/6" },
      expectedState: "DIAGNOSED",
    },
    {
      name: "Chemistry CO2 step error",
      submission: { submissionId: "sub_be_chem", studentAnswer: "45 g/mol", userWork: "12 + (2 * 16)\n12 + 32\n45" },
      question: { id: "q_c", subject: "chemistry", topic: "molar-mass", skillId: "chem-molar-mass", q: "Molar mass CO2", ans: "44 g/mol" },
      expectedState: "DIAGNOSED",
    },
    {
      name: "Physics missing unit",
      submission: { submissionId: "sub_be_phys", studentAnswer: "10", userWork: "" },
      question: { id: "q_p", subject: "physics", topic: "kinematics", skillId: "phys-kinematics-speed", q: "Speed of 36 km in 1 h in m/s", ans: "10 m/s" },
      expectedState: "DIAGNOSED",
    },
    {
      name: "English missing capitalization & punctuation",
      submission: { submissionId: "sub_be_eng", studentAnswer: "she went home", userWork: "" },
      question: {
        id: "q_e",
        subject: "english",
        topic: "mechanics",
        skillId: "eng-mechanics",
        q: "Rewrite in past tense",
        ans: "She went home.",
        requireCapitalization: true,
        requireEndPunctuation: true,
      },
      expectedState: "DIAGNOSED",
    },
    {
      name: "Biology mitosis sequence error",
      submission: { submissionId: "sub_be_bio", studentAnswer: "Prophase -> Anaphase -> Metaphase -> Telophase", userWork: "" },
      question: {
        id: "q_b",
        subject: "biology",
        topic: "mitosis",
        skillId: "bio-mitosis-sequence",
        q: "Order mitosis",
        expectedSequence: ["Prophase", "Metaphase", "Anaphase", "Telophase"],
      },
      expectedState: "DIAGNOSED",
    },
    {
      name: "Insufficient evidence stays INCONCLUSIVE",
      submission: { submissionId: "sub_be_inc", studentAnswer: "99", userWork: "" },
      question: { id: "q_i", subject: "mathematics", topic: "arithmetic", skillId: "math-add", q: "Calculate 15 + 27", ans: "42" },
      expectedState: "INCONCLUSIVE",
    },
  ];

  for (const c of cases) {
    const evalRes = await evaluateSubmission({ submission: c.submission, question: c.question });
    const diag = await diagnoseSubmission({ submission: c.submission, question: c.question, evaluation: evalRes });
    assert.strictEqual(diag.state, c.expectedState, `Failed state for ${c.name}: got ${diag.state}`);
    const safeDto = sanitizeLearningDiagnosisForClient(diag);
    assert.ok(safeDto.response?.universalFeedback?.response?.assessmentStatement, `Missing feedback for ${c.name}`);
  }

  console.log("backend/tests/diagnosticCoreMigration.test.js: ALL 6 CASES PASSED");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
