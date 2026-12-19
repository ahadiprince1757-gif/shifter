const assert = require("node:assert");
const { evaluateAuthoritativeAttempt } = require("../services/attemptAuthorityService");

async function main() {
  // 1. BODMAS Vertical Slice: 12 + 16 * 2 = 56
  const bodmasRes = await evaluateAuthoritativeAttempt({
    payload: {
      submission_id: "sub_ce_bodmas",
      question_key: "q_ce_bodmas",
      subject_id: "mathematics",
      topic_key: "math|numbers|bodmas",
      user_answer: "56",
      user_work: "12 + 16 = 28\n28 * 2 = 56",
    },
    userId: "user_ce_1",
    resolveQuestion: async () => ({
      id: "q_ce_bodmas",
      subject: "mathematics",
      topic: "bodmas",
      skillId: "math-numbers-bodmas",
      q: "Calculate 12 + 16 * 2",
      ans: "44",
    }),
  });

  const bodmasCe = bodmasRes.feedbackDto.feedback.counterExample;
  assert.ok(bodmasCe, "BODMAS counterExample should be present");
  assert.strictEqual(bodmasCe.yourCalculation, "(12 + 16) × 2 = 56");
  assert.strictEqual(bodmasCe.correctApplication, "12 + (16 × 2) = 44");
  assert.ok(!/you believe/i.test(bodmasCe.contrastStatement), "Must describe observable working, not unobserved beliefs");
  assert.ok(
    bodmasRes.feedbackDto.feedback.demonstratedUnderstanding.some((u) =>
      /56|Valid step|arithmetic/i.test(typeof u === "string" ? u : u?.label || u?.skillId || "")
    ),
    "Demonstrated arithmetic understanding should be preserved"
  );

  // 2. Rate Operation Inversion Vertical Slice: 120 km in 3 hours -> 360 km/h
  const rateRes = await evaluateAuthoritativeAttempt({
    payload: {
      submission_id: "sub_ce_rate",
      question_key: "q_ce_rate",
      subject_id: "mathematics",
      topic_key: "math|rates|speed",
      user_answer: "360 km/h",
      user_work: "120 * 3 = 360",
    },
    userId: "user_ce_1",
    resolveQuestion: async () => ({
      id: "q_ce_rate",
      subject: "mathematics",
      topic: "average speed",
      skillId: "math-rates-speed",
      q: "A car travels 120 km in 3 hours. What is its average speed?",
      ans: "40 km/h",
    }),
  });

  const rateCe = rateRes.feedbackDto.feedback.counterExample;
  assert.ok(rateCe, "Rate inversion counterExample should be present");
  assert.strictEqual(rateCe.yourCalculation, "120 × 3 = 360");
  assert.ok(rateCe.contrastStatement.includes("120") && rateCe.contrastStatement.includes("360"));

  // 3. Fraction Denominator Addition Vertical Slice: 1/2 + 1/3 = 2/5
  const fracRes = await evaluateAuthoritativeAttempt({
    payload: {
      submission_id: "sub_ce_frac",
      question_key: "q_ce_frac",
      subject_id: "mathematics",
      topic_key: "math|fractions|addition",
      user_answer: "2/5",
      user_work: "1/2 + 1/3 = 2/5",
    },
    userId: "user_ce_1",
    resolveQuestion: async () => ({
      id: "q_ce_frac",
      subject: "mathematics",
      topic: "addition",
      skillId: "math-fractions-addition",
      q: "Add 1/2 + 1/3",
      ans: "5/6",
    }),
  });

  const fracCe = fracRes.feedbackDto.feedback.counterExample;
  assert.ok(fracCe, "Fraction counterExample should be present");
  assert.ok(fracCe.yourCalculation.includes("2/5"));
  assert.ok(fracCe.correctApplication.includes("5/6"));

  // 4. Bare wrong answer without working -> NO fabricated counter-example
  const bareRes = await evaluateAuthoritativeAttempt({
    payload: {
      submission_id: "sub_ce_bare",
      question_key: "q_ce_bare",
      subject_id: "mathematics",
      topic_key: "math|numbers|addition",
      user_answer: "99",
      user_work: "",
    },
    userId: "user_ce_1",
    resolveQuestion: async () => ({
      id: "q_ce_bare",
      subject: "mathematics",
      topic: "addition",
      skillId: "math-numbers-addition",
      q: "Calculate 15 + 27",
      ans: "42",
    }),
  });
  assert.strictEqual(bareRes.feedbackDto.feedback.counterExample, null, "Must not fabricate counter-example for bare wrong answer");

  console.log("backend/tests/counterExampleVerticalSlice.test.js: ALL CHECKS PASSED");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
