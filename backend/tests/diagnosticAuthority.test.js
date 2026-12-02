const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { Readable } = require("node:stream");
const app = require("../app");
const {
  runCanonicalDiagnosis,
  evaluateAuthoritativeMistake,
  evaluateAuthoritativeRepairVerification,
} = require("../services/diagnosticAuthorityService");
const { AUTHORITY_STATUS } = require("../contracts/authorityContract");

function injectRequest({ method = "POST", url = "/", headers = {}, body = null }) {
  return new Promise((resolve) => {
    const rawBody = body === null ? "" : JSON.stringify(body);
    const req = Readable.from(rawBody ? [Buffer.from(rawBody)] : []);
    req.method = method;
    req.url = url;
    req.originalUrl = url;
    req.headers = {
      ...Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v])),
      ...(rawBody
        ? {
            "content-type": "application/json",
            "content-length": String(Buffer.byteLength(rawBody)),
          }
        : {}),
    };
    req.ip = "203.0.113.10";
    req.socket = { remoteAddress: "203.0.113.10" };
    req.connection = req.socket;

    const resHeaders = {};
    let statusCode = 200;
    const chunks = [];
    const res = new EventEmitter();
    res.statusCode = 200;
    res.setHeader = (k, v) => { resHeaders[k.toLowerCase()] = v; };
    res.getHeader = (k) => resHeaders[k.toLowerCase()];
    res.removeHeader = (k) => { delete resHeaders[k.toLowerCase()]; };
    res.status = (code) => { statusCode = code; res.statusCode = code; return res; };
    res.json = (obj) => {
      resHeaders["content-type"] = "application/json";
      chunks.push(Buffer.from(JSON.stringify(obj)));
      res.end();
      return res;
    };
    res.send = (data) => {
      if (data !== undefined) chunks.push(Buffer.isBuffer(data) ? data : Buffer.from(String(data)));
      res.end();
      return res;
    };
    res.end = (data) => {
      if (data !== undefined) chunks.push(Buffer.isBuffer(data) ? data : Buffer.from(String(data)));
      const text = Buffer.concat(chunks).toString("utf8");
      let json = null;
      try { json = text ? JSON.parse(text) : null; } catch {}
      resolve({ status: statusCode, headers: resHeaders, body: json, text });
    };
    app.handle(req, res);
  });
}

function createMockSupabasePhase3({ attempts = [], mistakes = [] } = {}) {
  return {
    attempts,
    mistakes,
    auth: {
      async getUser(token) {
        if (token === "valid-student-token") {
          return { data: { user: { id: "user_p3_1", app_metadata: {} } }, error: null };
        }
        return { data: { user: null }, error: { message: "Invalid JWT" } };
      },
    },
    from(table) {
      if (table === "question_attempts") {
        const filters = {};
        return {
          select() { return this; },
          eq(col, val) { filters[col] = val; return this; },
          async maybeSingle() {
            const found = attempts.find(
              (r) =>
                (!filters.user_id || r.user_id === filters.user_id) &&
                (!filters.submission_id || r.submission_id === filters.submission_id)
            );
            return { data: found || null, error: null };
          },
        };
      }
      if (table === "user_mistakes") {
        const filters = {};
        return {
          select() { return this; },
          eq(col, val) { filters[col] = val; return this; },
          async maybeSingle() {
            const found = mistakes.find(
              (r) =>
                (!filters.user_id || r.user_id === filters.user_id) &&
                (!filters.topic_key || r.topic_key === filters.topic_key) &&
                (filters.question_index === undefined || r.question_index === filters.question_index)
            );
            return { data: found || null, error: null };
          },
          async upsert(row) {
            const idx = mistakes.findIndex(
              (r) =>
                r.user_id === row.user_id &&
                r.topic_key === row.topic_key &&
                r.question_index === row.question_index
            );
            if (idx >= 0) mistakes[idx] = { ...mistakes[idx], ...row };
            else mistakes.push({ id: mistakes.length + 1, ...row });
            return { error: null };
          },
          update(updates) {
            return {
              async eq(col, val) {
                const target = mistakes.find((r) => r[col] === val);
                if (target) Object.assign(target, updates);
                return { error: null };
              },
            };
          },
        };
      }
      return {
        select() { return this; },
        eq() { return this; },
        async maybeSingle() { return { data: null, error: null }; },
      };
    },
  };
}

async function runTests() {
  // 1. Canonical DiagnosticEngine parity: backend runs the exact same ESM engine
  const bodmasDiag = await runCanonicalDiagnosis({
    submission: { answer: "13", work: "6+2*3\n6+6\n=13" },
    question: {
      q: "Solve: 6 + 2 * 3",
      ans: "12",
      subject: "math",
      topic: "Order of Operations",
      skillId: "math-numbers-bodmas",
    },
  });
  assert.equal(bodmasDiag.state, "DIAGNOSED");
  assert.equal(bodmasDiag.skill.id, "math-numbers-bodmas");
  assert.ok(Array.isArray(bodmasDiag.diagnosis.evidenceIds) && bodmasDiag.diagnosis.evidenceIds.length > 0);

  // 2. Forged client skill_id is overridden by server canonical diagnosis
  const mockDb = createMockSupabasePhase3({
    attempts: [
      {
        user_id: "user_p3_1",
        submission_id: "sub_bodmas_fail",
        user_answer: "13",
        user_work: "6+2*3\n6+6\n=13",
        is_correct: false,
      },
      {
        user_id: "user_p3_1",
        submission_id: "sub_retest_fail",
        user_answer: "99",
        is_correct: false,
        skill_id: "math-numbers-bodmas",
      },
      {
        user_id: "user_p3_1",
        submission_id: "sub_retest_wrong_skill",
        user_answer: "10",
        is_correct: true,
        skill_id: "physics-kinematics-velocity",
      },
      {
        user_id: "user_p3_1",
        submission_id: "sub_retest_pass",
        user_answer: "10",
        is_correct: true,
        skill_id: "math-numbers-bodmas",
      },
    ],
  });

  const mistakeRes = await evaluateAuthoritativeMistake({
    payload: {
      topic_key: "math|numbers|order of operations",
      question_index: 0,
      subject_id: "math",
      chapter_key: "numbers",
      topic_title: "Order of Operations",
      question_text: "Solve: 6 + 2 * 3",
      correct_answer: "12",
      question_skill_id: "math-numbers-bodmas",
      submission_id: "sub_bodmas_fail",
      skill_id: "arbitrary-forged-skill",
    },
    userId: "user_p3_1",
    resolveQuestion: async () => null,
    supabase: mockDb,
  });

  assert.equal(mistakeRes.authority_status, AUTHORITY_STATUS.SERVER_OVERRIDDEN);
  assert.equal(mistakeRes.server_skill_id, "math-numbers-bodmas");
  assert.equal(mistakeRes.overridden, true);
  assert.equal(mockDb.mistakes.length, 1);
  assert.equal(mockDb.mistakes[0].skill_id, "math-numbers-bodmas");

  // 3. Insufficient evidence stays INCONCLUSIVE (never fabricates a mistake)
  const inconclusiveRes = await evaluateAuthoritativeMistake({
    payload: {
      topic_key: "math|numbers|order of operations",
      question_index: 1,
      question_text: "Solve: 6 + 2 * 3",
      correct_answer: "12",
      submission_id: "sub_blank",
      user_answer: "",
      user_work: "",
    },
    userId: "user_p3_1",
    resolveQuestion: async () => null,
    supabase: mockDb,
  });
  assert.equal(inconclusiveRes.authority_status, AUTHORITY_STATUS.INCONCLUSIVE);
  assert.equal(inconclusiveRes.status, "INCONCLUSIVE");

  // 4. Repair verification forgery tests:
  // 4a. Missing retest_submission_id rejected
  await assert.rejects(
    () =>
      evaluateAuthoritativeRepairVerification({
        payload: {
          topic_key: "math|numbers|order of operations",
          question_index: 0,
          transition_mode: "confirmed",
          verified_skill_id: "math-numbers-bodmas",
          verification_result: { isPassed: true },
        },
        userId: "user_p3_1",
        supabase: mockDb,
      }),
    (err) => err.code === "REPAIR_UNVERIFIED_RETEST" && err.status === 422
  );

  // 4b. Failing retest attempt rejected even if client claims isPassed: true
  await assert.rejects(
    () =>
      evaluateAuthoritativeRepairVerification({
        payload: {
          topic_key: "math|numbers|order of operations",
          question_index: 0,
          transition_mode: "confirmed",
          verified_skill_id: "math-numbers-bodmas",
          retest_submission_id: "sub_retest_fail",
          verification_result: { isPassed: true },
        },
        userId: "user_p3_1",
        supabase: mockDb,
      }),
    (err) => err.code === "REPAIR_UNVERIFIED_RETEST" && err.status === 422
  );

  // 4c. Passing retest for a DIFFERENT skill rejected with RETEST_SKILL_MISMATCH
  await assert.rejects(
    () =>
      evaluateAuthoritativeRepairVerification({
        payload: {
          topic_key: "math|numbers|order of operations",
          question_index: 0,
          transition_mode: "confirmed",
          verified_skill_id: "math-numbers-bodmas",
          retest_submission_id: "sub_retest_wrong_skill",
        },
        userId: "user_p3_1",
        supabase: mockDb,
      }),
    (err) => err.code === "RETEST_SKILL_MISMATCH" && err.status === 422
  );

  // 4d. Passing retest for the EXACT diagnosed skill succeeds via HTTP endpoint
  app.locals.supabase = mockDb;
  try {
    const httpRes = await injectRequest({
      method: "POST",
      url: "/api/authority/verify-repair",
      headers: { Authorization: "Bearer valid-student-token" },
      body: {
        topic_key: "math|numbers|order of operations",
        question_index: 0,
        transition_mode: "confirmed",
        verified_skill_id: "math-numbers-bodmas",
        retest_submission_id: "sub_retest_pass",
      },
    });
    assert.equal(httpRes.status, 200);
    assert.equal(httpRes.body.status, "TRANSITIONED");
    assert.equal(httpRes.body.authority_status, AUTHORITY_STATUS.SERVER_VERIFIED);
    assert.equal(httpRes.body.mistake_status, "resolved");
    assert.equal(mockDb.mistakes[0].status, "resolved");
    assert.equal(mockDb.mistakes[0].last_verification_submission_id, "sub_retest_pass");
  } finally {
    delete app.locals.supabase;
  }

  console.log("backend/tests/diagnosticAuthority.test.js: ALL CHECKS PASSED");
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
