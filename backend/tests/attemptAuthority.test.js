const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { Readable } = require("node:stream");
const app = require("../app");
const { evaluateAuthoritativeAttempt } = require("../services/attemptAuthorityService");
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

function createMockSupabaseAttempts(existingRows = []) {
  const rows = [...existingRows];
  return {
    rows,
    auth: {
      async getUser(token) {
        if (token === "valid-student-token") {
          return { data: { user: { id: "user_student_1", app_metadata: {} } }, error: null };
        }
        return { data: { user: null }, error: { message: "Invalid JWT" } };
      },
    },
    from(table) {
      if (table === "question_attempts") {
        let eqUser = null;
        let eqSub = null;
        return {
          select() {
            return this;
          },
          eq(col, val) {
            if (col === "user_id") eqUser = val;
            if (col === "submission_id") eqSub = val;
            return this;
          },
          async maybeSingle() {
            const found = rows.find(
              (r) => r.user_id === eqUser && r.submission_id === eqSub
            );
            return { data: found || null, error: null };
          },
          async insert(row) {
            rows.push(row);
            return { error: null };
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
  // 1. Forged pass is overridden by server grading
  const mockDb1 = createMockSupabaseAttempts();
  const forged = await evaluateAuthoritativeAttempt({
    payload: {
      submission_id: "sub_forged_1",
      question_key: "0",
      topic_key: "math|ch1|Topic 1",
      user_answer: "999",
      user_work: "guessed 999",
      client_is_correct: true,
      client_score: 100,
    },
    userId: "user_student_1",
    resolveQuestion: async () => ({ q: "What is 6 + 2 * 3?", ans: "12" }),
    supabase: mockDb1,
  });

  assert.equal(forged.authority_status, AUTHORITY_STATUS.SERVER_OVERRIDDEN);
  assert.equal(forged.server_is_correct, false);
  assert.equal(forged.server_score, 0);
  assert.equal(forged.overridden, true);
  assert.equal(mockDb1.rows.length, 1);
  assert.equal(mockDb1.rows[0].is_correct, false);
  assert.equal(mockDb1.rows[0].score, 0);

  // 2. Honest correct answer is SERVER_VERIFIED
  const verified = await evaluateAuthoritativeAttempt({
    payload: {
      submission_id: "sub_valid_1",
      question_key: "0",
      user_answer: "12",
      client_is_correct: true,
      client_score: 100,
    },
    userId: "user_student_1",
    resolveQuestion: async () => ({ q: "What is 6 + 2 * 3?", ans: "12" }),
    supabase: mockDb1,
  });
  assert.equal(verified.authority_status, AUTHORITY_STATUS.SERVER_VERIFIED);
  assert.equal(verified.server_is_correct, true);
  assert.equal(verified.server_score, 100);
  assert.equal(verified.overridden, false);

  // 3. Unresolvable question stays INCONCLUSIVE and never trusts forged client_is_correct
  const inconclusive = await evaluateAuthoritativeAttempt({
    payload: {
      submission_id: "sub_missing_q",
      question_key: "unknown_q",
      user_answer: "42",
      client_is_correct: true,
      client_score: 100,
    },
    userId: "user_student_1",
    resolveQuestion: async () => null,
    supabase: mockDb1,
  });
  assert.equal(inconclusive.authority_status, AUTHORITY_STATUS.INCONCLUSIVE);
  assert.equal(inconclusive.server_is_correct, false);
  assert.equal(inconclusive.server_score, 0);

  // 4. Duplicate submission_id with conflicting answer throws ATTEMPT_PAYLOAD_CONFLICT
  await assert.rejects(
    () =>
      evaluateAuthoritativeAttempt({
        payload: {
          submission_id: "sub_forged_1",
          question_key: "0",
          user_answer: "12",
        },
        userId: "user_student_1",
        resolveQuestion: async () => ({ q: "What is 6 + 2 * 3?", ans: "12" }),
        supabase: mockDb1,
      }),
    (err) => err.code === "ATTEMPT_PAYLOAD_CONFLICT" && err.status === 409
  );

  // 5. HTTP endpoint test: 401 when unauthenticated, 200 when authenticated
  app.locals.supabase = mockDb1;
  try {
    const unauthRes = await injectRequest({
      method: "POST",
      url: "/api/authority/attempt",
      body: { submission_id: "sub_http_1", question_key: "0", user_answer: "12" },
    });
    assert.equal(unauthRes.status, 401);

    const authRes = await injectRequest({
      method: "POST",
      url: "/api/authority/attempt",
      headers: {
        Authorization: "Bearer valid-student-token",
      },
      body: {
        submission_id: "sub_http_2",
        question_key: "0",
        user_answer: "wrong_answer",
        client_is_correct: true,
        client_score: 100,
      },
    });
    assert.equal(authRes.status, 200);
    assert.equal(authRes.body.authority_status, AUTHORITY_STATUS.INCONCLUSIVE);
    assert.equal(authRes.body.server_is_correct, false);
  } finally {
    delete app.locals.supabase;
  }

  console.log("backend/tests/attemptAuthority.test.js: ALL CHECKS PASSED");
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
