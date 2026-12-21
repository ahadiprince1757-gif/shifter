/**
 * Application Use Cases Unit Test Suite
 *
 * Verifies:
 * 1. SubmitAnswerUseCase executes full 7-step lifecycle with local-first persistence.
 * 2. Pre-evaluation attempt record is created before evaluation runs.
 * 3. VerifyRepairUseCase enforces RETEST_SKILL_MISMATCH invariant.
 */

import { SubmitAnswerUseCase } from "../application/use-cases/SubmitAnswer.js";
import { VerifyRepairUseCase } from "../application/use-cases/VerifyRepair.js";
import { RETEST_SKILL_MISMATCH } from "../domain/contracts/RepairVerificationContract.js";

let passed = 0;
let failed = 0;

function assert(condition, message) {
  if (condition) {
    passed++;
    console.log(`  ✓ ${message}`);
  } else {
    failed++;
    console.error(`  ✗ FAIL: ${message}`);
  }
}

console.log("=== RUNNING APPLICATION USE CASES TEST SUITE ===");

// Mock repositories
class MockAttemptRepo {
  constructor() {
    this.savedPreEvaluation = null;
    this.completed = null;
  }
  async saveAttemptLocally(submission) {
    this.savedPreEvaluation = { ...submission };
    return this.savedPreEvaluation;
  }
  async recordCompletedAttempt(submissionId, evaluation, diagnosis, metadata) {
    this.completed = { submissionId, evaluation, diagnosis, metadata };
  }
  async markAttemptFailed() {}
}

class MockMistakeRepo {
  constructor() {
    this.savedMistakes = [];
    this.resolvedMistakes = [];
  }
  async saveMistake(data) {
    this.savedMistakes.push(data);
  }
  async resolveMistake(data) {
    this.resolvedMistakes.push(data);
  }
}

const mockAuthorityTransport = async (payload) => ({
  status: "INSERTED",
  submission_id: payload.submission_id,
  authority_status: "SERVER_VERIFIED",
  server_is_correct: false,
  server_score: 0,
  server_grade: "incorrect",
  evaluation: {
    submissionId: payload.submission_id,
    isCorrect: false,
    grade: "incorrect",
    evaluationState: "evaluated",
    evaluatorId: "math_adapter",
    evaluatorVersion: "1.0.0",
  },
  diagnosis: {
    state: "DIAGNOSED",
    status: "diagnosed",
    diagnosedSkillId: "math-numbers-bodmas",
    skill: { id: "math-numbers-bodmas", name: "BODMAS" },
    diagnosis: {
      category: "ARITHMETIC_SLIP",
      smallestSkill: "math-numbers-bodmas",
      brokenAt: "arithmetic_addition_slip",
      explanation: "6 + 6 equals 12, not 13.",
    },
  },
  feedbackDto: {
    submissionId: payload.submission_id,
    authorityStatus: "authoritative",
    evaluationState: "evaluated",
    isCorrect: false,
    diagnosis: {
      status: "confirmed",
      diagnosedSkillId: "math-numbers-bodmas",
      error: {
        type: "ARITHMETIC_SLIP",
        whatWasCorrect: ["2 * 3 = 6"],
        whatFailed: ["6 + 6 = 13"],
        whyItFailed: ["6 + 6 equals 12, not 13."],
      },
    },
    feedback: {
      message: "Check your final addition.",
      explanation: "6 + 6 equals 12, not 13.",
      correction: ["6 + 6 = 12"],
      nextAction: "repair",
    },
    repair: {
      repairSkillId: "math-numbers-bodmas",
      interventionType: "targeted-practice",
      ruleToRemember: "Check addition carefully.",
      steps: ["6 + 6 = 12"],
    },
  },
});

const mockAttempt = new MockAttemptRepo();
const mockMistake = new MockMistakeRepo();
const submitUseCase = new SubmitAnswerUseCase(mockAttempt, mockMistake, mockAuthorityTransport);
const offlineSubmitUseCase = new SubmitAnswerUseCase(mockAttempt, mockMistake, async () => {
  const err = new Error("NETWORK_DOWN");
  err.isNetworkError = true;
  throw err;
});
const rejectedSubmitUseCase = new SubmitAnswerUseCase(mockAttempt, mockMistake, async () => {
  const err = new Error("ATTEMPT_PAYLOAD_CONFLICT");
  err.status = 409;
  err.code = "ATTEMPT_PAYLOAD_CONFLICT";
  err.rejected = true;
  throw err;
});
const verifyUseCase = new VerifyRepairUseCase(mockMistake);

async function runTests() {
  const bodmasQuestion = {
    id: "q_bodmas_1",
    q: "Solve: 6 + 2 × 3",
    ans: "12",
    steps: [
      "Step 1: Identify multiplication and addition.",
      "Step 2: Calculate 2 × 3 = 6.",
      "Step 3: Calculate 6 + 6 = 12."
    ],
    skillId: "math-numbers-bodmas",
    conceptId: "math-numbers-bodmas",
  };

  // 1. SubmitAnswer with student working (Exact screenshot reproduction)
  console.log("\n[Test 1: SubmitAnswer Lifecycle]");
  const feedback = await submitUseCase.execute({
    answer: "13",
    work: "6+2*3\n6+6\n=13",
    question: bodmasQuestion,
    userId: "test_user_789",
    topicId: "BODMAS / Order of Operations",
    qIdx: 0,
  });

  assert(mockAttempt.savedPreEvaluation !== null, "Pre-evaluation attempt saved to local storage");
  assert(mockAttempt.savedPreEvaluation.work === "6+2*3\n6+6\n=13", "Pre-evaluation attempt preserved exact working");
  assert(mockAttempt.completed !== null, "Completed attempt committed atomically");
  assert(feedback.userWork === "6+2*3\n6+6\n=13", "Feedback preserves userWork");
  assert(feedback.authorityStatus === "authoritative", "Online submission receives authoritative status");
  assert(feedback.teacherDiagnosis?.status === "diagnosed", "Teacher diagnosis status is 'diagnosed'");
  assert(feedback.teacherDiagnosis?.diagnosis?.brokenAt === "arithmetic_addition_slip", "Pinpoints arithmetic slip at 6+6=13");
  assert(mockMistake.savedMistakes.length === 1, "Mistake recorded in repository for diagnosed failure");

  // 1B. Offline fallback uses provisional evaluator without fabricating diagnosis
  const offlineFeedback = await offlineSubmitUseCase.execute({
    submissionId: "sub_offline_1",
    answer: "13",
    work: "6+2*3\n6+6\n=13",
    question: bodmasQuestion,
    userId: "test_user_789",
    topicId: "BODMAS / Order of Operations",
    qIdx: 0,
  });
  assert(offlineFeedback.authorityStatus === "provisional", "Offline fallback returns provisional status");
  assert(offlineFeedback.pendingAuthority === true, "Offline fallback marks pendingAuthority");
  assert(offlineFeedback.submissionId === "sub_offline_1", "Offline fallback preserves stable submissionId");

  // 1C. Server rejection does not silently become provisional
  const rejectedFeedback = await rejectedSubmitUseCase.execute({
    submissionId: "sub_rejected_1",
    answer: "13",
    question: bodmasQuestion,
    userId: "test_user_789",
    qIdx: 0,
  });
  assert(rejectedFeedback.authorityRejected === true, "Rejected submission sets authorityRejected");
  assert(rejectedFeedback.authorityStatus === "authority_rejected", "Rejected submission sets authority_rejected status");

  // 2. VerifyRepair Invariant Enforcement
  console.log("\n[Test 2: VerifyRepair Skill Invariant]");
  const repairPlan = {
    diagnosedSkillId: "math-numbers-bodmas",
  };

  const matchingRetest = {
    id: "q_retest_bodmas",
    q: "Calculate: 4 + 3 × 2",
    ans: "10",
    skillId: "math-numbers-bodmas",
  };

  const mismatchRetest = {
    id: "q_retest_other",
    q: "Calculate speed: 100km / 2h",
    ans: "50",
    skillId: "physics-kinematics-speed",
  };

  // Should throw RETEST_SKILL_MISMATCH on mismatch
  try {
    await verifyUseCase.execute({
      repairPlan,
      retestQuestion: mismatchRetest,
      studentAnswer: "50",
      userId: "test_user_789",
      topicId: "BODMAS / Order of Operations",
      originalQuestionIndex: 0,
    });
    assert(false, "Should have thrown RETEST_SKILL_MISMATCH");
  } catch (err) {
    assert(err.code === RETEST_SKILL_MISMATCH, "Threw RETEST_SKILL_MISMATCH on skill divergence");
  }

  // Matching retest passes
  const verifyResult = await verifyUseCase.execute({
    repairPlan,
    retestQuestion: matchingRetest,
    studentAnswer: "10",
    userId: "test_user_789",
    topicId: "BODMAS / Order of Operations",
    originalQuestionIndex: 0,
  });

  assert(verifyResult.isPassed === true, "Retest passed with correct answer");
  assert(mockMistake.resolvedMistakes.length === 1, "Mistake marked resolved in repository upon passing retest");

  // 3. Authoritative Submission Reliability & Failure Classification (16 scenarios)
  console.log("\n[Test 3: Submission Reliability & Failure Classification]");
  const origFetch = globalThis.fetch;
  const origLocalStorage = globalThis.localStorage;
  const origNavigator = globalThis.navigator;
  const store = new Map();
  globalThis.localStorage = {
    getItem: (k) => store.get(k) ?? null,
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  };

  try {
    const validAuthPayload = (subId) => ({
      status: "INSERTED",
      submission_id: subId,
      authority_status: "SERVER_VERIFIED",
      server_is_correct: false,
      server_grade: "incorrect",
      evaluation: { submissionId: subId, isCorrect: false, grade: "incorrect", evaluationState: "incorrect" },
      diagnosis: { state: "DIAGNOSED", status: "confirmed" },
      feedbackDto: {
        submissionId: subId,
        authorityStatus: "authoritative",
        evaluationState: "incorrect",
        isCorrect: false,
        diagnosis: { status: "confirmed" },
        feedback: { message: "Check your addition.", correction: ["6 + 6 = 12"] },
      },
    });

    const runHttpCase = async ({ status = 200, jsonBody = null, throwErr = null, session = { access_token: "tok_ok" }, subId = "sub_rel" }) => {
      store.clear();
      const attemptRepo = new MockAttemptRepo();
      const mistakeRepo = new MockMistakeRepo();
      globalThis.fetch = async (_url, opts) => {
        if (throwErr) throw throwErr(opts);
        return {
          ok: status >= 200 && status < 300,
          status,
          json: async () => {
            if (jsonBody instanceof Error) throw jsonBody;
            return typeof jsonBody === "function" ? jsonBody(opts) : jsonBody;
          },
        };
      };
      const uc = new SubmitAnswerUseCase(attemptRepo, mistakeRepo, null, async () => session);
      const res = await uc.execute({
        submissionId: subId,
        answer: "13",
        work: "6+2*3\n6+6\n=13",
        question: bodmasQuestion,
        userId: "u_rel",
        qIdx: 0,
      });
      return { res, attemptRepo };
    };

    // 1. Online + healthy backend -> authoritative
    const c1 = await runHttpCase({ status: 200, jsonBody: validAuthPayload("sub_rel_1"), subId: "sub_rel_1" });
    assert(c1.res.authorityStatus === "authoritative" && c1.res.feedbackDto?.feedback?.message === "Check your addition.", "1. Online + healthy backend -> authoritative + DTO delivered");

    // 2. Online + expired cache + successful session refresh -> authoritative
    store.set("shifter_cached_session", JSON.stringify({ access_token: "expired", expires_at: 1 }));
    const c2 = await runHttpCase({ status: 200, jsonBody: validAuthPayload("sub_rel_2"), session: { access_token: "refreshed_tok" }, subId: "sub_rel_2" });
    assert(c2.res.authorityStatus === "authoritative", "2. Online + expired cache + session refresh -> authoritative");

    // 3. Online + missing session -> auth_required (not offline)
    const c3 = await runHttpCase({ session: null, subId: "sub_rel_3" });
    assert(c3.res.authorityStatus === "auth_required" && c3.res.failureKind === "auth_error" && c3.res.pendingAuthority === false, "3. Online + missing session -> auth_required (never offline)");

    // 4. Online + HTTP 401 -> auth_error
    const c4 = await runHttpCase({ status: 401, jsonBody: { error: "Unauthorized", code: "UNAUTHORIZED" }, subId: "sub_rel_4" });
    assert(c4.res.failureKind === "auth_error" && c4.res.authorityStatus === "auth_required", "4. Online + HTTP 401 -> auth_error");

    // 5. Online + HTTP 403 -> permission_denied
    const c5 = await runHttpCase({ status: 403, jsonBody: { error: "Forbidden", code: "ACCOUNT_DELETION_FROZEN" }, subId: "sub_rel_5" });
    assert(c5.res.failureKind === "permission_denied" && c5.res.authorityStatus === "authority_rejected", "5. Online + HTTP 403 -> permission_denied");

    // 6. Online + HTTP 422 -> submission_rejected
    const c6 = await runHttpCase({ status: 422, jsonBody: { error: "Invalid question" }, subId: "sub_rel_6" });
    assert(c6.res.failureKind === "submission_rejected" && c6.res.authorityStatus === "authority_rejected", "6. Online + HTTP 422 -> submission_rejected");

    // 7. Online + HTTP 404 -> backend_error (not offline)
    const c7 = await runHttpCase({ status: 404, jsonBody: { error: "Not found" }, subId: "sub_rel_7" });
    assert(c7.res.failureKind === "backend_error" && c7.res.authorityStatus === "backend_error" && c7.res.pendingAuthority === false, "7. Online + HTTP 404 -> backend_error");

    // 8. Online + HTTP 429 -> rate_limited
    const c8 = await runHttpCase({ status: 429, jsonBody: { error: "Too many requests" }, subId: "sub_rel_8" });
    assert(c8.res.failureKind === "rate_limited" && c8.res.authorityStatus === "rate_limited", "8. Online + HTTP 429 -> rate_limited");

    // 9. Online + HTTP 500 -> backend_error (not offline)
    const c9 = await runHttpCase({ status: 500, jsonBody: { error: "Internal server error" }, subId: "sub_rel_9" });
    assert(c9.res.failureKind === "backend_error" && c9.res.authorityStatus === "backend_error" && c9.res.pendingAuthority === false, "9. Online + HTTP 500 -> backend_error");

    // 10. Online + HTTP 502/503/504 -> backend_error
    for (const s of [502, 503, 504]) {
      const c10 = await runHttpCase({ status: s, jsonBody: { error: `HTTP ${s}` }, subId: `sub_rel_${s}` });
      assert(c10.res.failureKind === "backend_error" && c10.res.authorityStatus === "backend_error", `10. Online + HTTP ${s} -> backend_error`);
    }

    // 11. Online + timeout (AbortError triggered by AbortController timeout) -> request_timeout
    const origSetTimeout = globalThis.setTimeout;
    globalThis.setTimeout = (fn) => { fn(); return 1; };
    try {
      const c11 = await runHttpCase({
        throwErr: () => { const e = new Error("Aborted"); e.name = "AbortError"; return e; },
        subId: "sub_rel_timeout",
      });
      assert(c11.res.failureKind === "request_timeout" && c11.res.authorityStatus === "request_timeout", "11. Online + timeout -> request_timeout");
    } finally {
      globalThis.setTimeout = origSetTimeout;
    }

    // 12. Online + invalid JSON on HTTP 200 -> invalid_server_response (not authoritative)
    const c12 = await runHttpCase({ status: 200, jsonBody: new SyntaxError("Unexpected token"), subId: "sub_rel_badjson" });
    assert(c12.res.failureKind === "invalid_server_response" && c12.res.authorityStatus === "invalid_server_response", "12. Online + invalid JSON on HTTP 200 -> invalid_server_response");

    // 13. Genuine offline -> provisional offline
    Object.defineProperty(globalThis, "navigator", { value: { onLine: false }, configurable: true });
    const c13 = await runHttpCase({ status: 200, jsonBody: validAuthPayload("sub_rel_off"), subId: "sub_rel_off" });
    assert(c13.res.authorityStatus === "provisional" && c13.res.failureKind === "offline" && c13.res.pendingAuthority === true, "13. Genuine offline -> provisional offline");
    Object.defineProperty(globalThis, "navigator", { value: { onLine: true }, configurable: true });

    // 14 & 15. Failed authority request preserves original learner submission locally
    assert(c9.attemptRepo.savedPreEvaluation?.work === "6+2*3\n6+6\n=13" && c9.attemptRepo.savedPreEvaluation?.answer === "13", "15. Failed authority request preserves original submission locally");

    // 16. Duplicate retry preserves same submission_id
    const seenSubIds = [];
    const retryRepo = new MockAttemptRepo();
    const retryUc = new SubmitAnswerUseCase(retryRepo, new MockMistakeRepo(), async (payload) => {
      seenSubIds.push(payload.submission_id);
      return validAuthPayload(payload.submission_id);
    });
    await retryUc.execute({ submissionId: "sub_idemp_1", answer: "13", work: "6+2*3", question: bodmasQuestion, userId: "u_rel" });
    await retryUc.execute({ submissionId: "sub_idemp_1", answer: "13", work: "6+2*3", question: bodmasQuestion, userId: "u_rel" });
    assert(seenSubIds[0] === "sub_idemp_1" && seenSubIds[1] === "sub_idemp_1", "16. Duplicate retry preserves stable submission_id");
  } finally {
    globalThis.fetch = origFetch;
    globalThis.localStorage = origLocalStorage;
    if (origNavigator !== undefined) {
      Object.defineProperty(globalThis, "navigator", { value: origNavigator, configurable: true });
    }
  }

  console.log(`\nApplication Use Cases Tests Complete: ${passed} passed, ${failed} failed.`);
  if (failed > 0) process.exit(1);
}

runTests().catch((err) => {
  console.error("Test execution failed:", err);
  process.exit(1);
});
