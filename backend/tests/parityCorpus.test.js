const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const {
  buildCanonicalTopicId,
  computeQuestionVersion,
  stampTopicQuestions,
  detectTopicKeyCollisions,
  verifyFrontendBackendContentParity,
} = require("../../scripts/sync_content.cjs");
const { gradeCanonicalQuestion } = require("../services/attemptAuthorityService");
const { runCanonicalDiagnosis } = require("../services/diagnosticAuthorityService");
const { getCanonicalFrontendTopic } = require("../services/canonicalContentService");

async function runTests() {
  // 1. Canonical IDs & collision detector
  const id1 = buildCanonicalTopicId("math", "numbers", "Order of Operations");
  const id2 = buildCanonicalTopicId("math", "numbers", "order of operations");
  assert.equal(id1, id2);
  assert.ok(id1.startsWith("tixar_topic_"));

  const stamped = stampTopicQuestions(
    {
      id: "math|numbers|Order of Operations",
      chapter_id: "numbers",
      topic: "Order of Operations",
      qs: [{ q: "Solve: 6 + 2 * 3", ans: "12" }],
    },
    "math"
  );
  assert.ok(stamped.canonicalTopicId);
  assert.ok(stamped.qs[0].questionId.endsWith("_q0"));
  assert.equal(stamped.qs[0].questionVersion, computeQuestionVersion(stamped.qs[0]));

  const collisions = detectTopicKeyCollisions([
    { id: "math|ch1|A", curriculum_id: "math", chapter_id: "ch1", topic: "Topic A" },
    { id: "math|ch1|a ", curriculum_id: "math", chapter_id: "ch1", topic: "topic a" },
  ]);
  assert.equal(collisions.length, 1);

  // 2. Canonical Content Service Parity across all 6 subjects
  const sampleTopics = [
    ["math", "numbers", "Number Systems"],
    ["physics", "motion", "Distance and Displacement"],
    ["chemistry", "introduction", "Meaning of Chemistry"],
    ["biology", "cells", "Cell Biology"],
    ["english", "functional_writing", "Informal Letters"],
    ["computer", "basics", "Meaning of a Computer"],
  ];
  for (const [sid, cid, title] of sampleTopics) {
    const t = await getCanonicalFrontendTopic(sid, cid, title);
    assert.ok(t, `Expected canonical topic for ${sid}|${cid}|${title}`);
    const qs = t.data?.qs || t.qs || [];
    assert.ok(qs.length > 0, `Expected questions for ${sid}|${cid}|${title}`);
  }

  // Also run legacy backend/data vs frontend/src/data drift report (non-fatal telemetry)
  const parityReport = await verifyFrontendBackendContentParity();
  console.log("Legacy Content Drift Audit:", JSON.stringify(parityReport.subjects));
  assert.ok(parityReport.totalTopicsChecked > 2000, "Expected >2000 canonical frontend topics");

  // 3. Grading Parity Corpus (Frontend grader.js === Backend gradeCanonicalQuestion)
  const graderMod = await import(
    pathToFileURL(path.resolve(__dirname, "../../frontend/src/utils/grader.js")).href
  );
  const engineMod = await import(
    pathToFileURL(path.resolve(__dirname, "../../frontend/src/domain/diagnostics/engine/DiagnosticEngine.js")).href
  );
  const feEngine = new engineMod.DiagnosticEngine();

  const gradingCorpus = [
    { q: { q: "Solve: 6 + 2 * 3", ans: "12" }, ans: "12", expected: true },
    { q: { q: "Solve: 6 + 2 * 3", ans: "12" }, ans: "13", expected: false },
    { q: { q: "Find area of rectangle length 5 cm and width 4 cm", ans: "20" }, ans: "20", expected: true },
    { q: { q: "What is the capital of France?", ans: "Paris" }, ans: "paris", expected: true },
    { q: { q: "What is the capital of France?", ans: "Paris" }, ans: "London", expected: false },
  ];

  for (const item of gradingCorpus) {
    const feRes = graderMod.evaluateAnswer(item.ans, item.q, "");
    const beRes = gradeCanonicalQuestion(item.q, item.ans);
    assert.equal(feRes.isCorrect, item.expected);
    assert.equal(beRes.isCorrect, item.expected);
    assert.equal(feRes.isCorrect, beRes.isCorrect);
  }

  // 4. Diagnostic Parity Corpus (Frontend DiagnosticEngine === Backend runCanonicalDiagnosis)
  const diagCases = [
    {
      submission: { answer: "13", work: "6+2*3\n6+6\n=13" },
      question: { q: "Solve: 6 + 2 * 3", ans: "12", subject: "math", topic: "Order of Operations", skillId: "math-numbers-bodmas" },
    },
    {
      submission: { answer: "99", work: "" },
      question: { q: "Solve: 6 + 2 * 3", ans: "12", subject: "math", topic: "Order of Operations", skillId: "math-numbers-bodmas" },
    },
  ];

  for (const dc of diagCases) {
    const evalRes = graderMod.evaluateAnswer(dc.submission.answer, dc.question, dc.submission.work);
    const feDiag = feEngine.diagnose({ submission: dc.submission, question: dc.question, evaluation: evalRes });
    const beDiag = await runCanonicalDiagnosis({ submission: dc.submission, question: dc.question, evaluation: evalRes });
    assert.equal(beDiag.state, feDiag.state);
    assert.equal(beDiag.skill.id, feDiag.skill.id);
    assert.equal(beDiag.diagnosis.category, feDiag.diagnosis.category);
    assert.deepEqual(beDiag.diagnosis.evidenceIds, feDiag.diagnosis.evidenceIds);
  }

  console.log("backend/tests/parityCorpus.test.js: ALL CHECKS PASSED");
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
