/**
 * Phase 7 — Malicious-Client Adversarial Authority Security Suite
 *
 * Tests:
 * 1. Attempt Forgery: wrong answer + client_is_correct=true + client_score=100 -> SERVER_OVERRIDDEN (false, 0)
 * 2. Diagnosis Forgery: arbitrary forged skill_id -> SERVER_OVERRIDDEN with canonical skill
 * 3. Repair Forgery: isPassed=true without passing server retest -> 422 REPAIR_UNVERIFIED_RETEST
 * 4. Mastery & Achievement Forgery: unverified POST /api/progress & /api/achievements -> 403 / mastered:false
 * 5. Cross-User & Unauthenticated Isolation: missing/invalid JWT -> 401; User A cannot read/mutate User B
 * 6. Admin Privilege Escalation: student JWT with spoofed user_metadata.role='admin' -> 403
 */

const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { Readable } = require("node:stream");
const app = require("../app");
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
    req.ip = "203.0.113.55";
    req.socket = { remoteAddress: "203.0.113.55" };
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

function createAdversarialMockSupabase() {
  const stores = {
    question_attempts: [],
    user_mistakes: [],
    progress: [],
    achievements: [],
  };

  const users = {
    attacker_token: {
      id: "user_attacker",
      email: "attacker@example.com",
      app_metadata: { role: "student" },
      user_metadata: { role: "admin" }, // spoofed client metadata
    },
    victim_token: {
      id: "user_victim",
      email: "victim@example.com",
      app_metadata: { role: "student" },
      user_metadata: {},
    },
  };

  return {
    stores,
    auth: {
      async getUser(token) {
        const u = users[token];
        if (!u) return { data: { user: null }, error: { message: "Invalid JWT" } };
        return { data: { user: u }, error: null };
      },
    },
    from(table) {
      const rows = stores[table] || [];
      const filters = {};
      return {
        select() { return this; },
        eq(col, val) { filters[col] = val; return this; },
        order() { return this; },
        limit() { return this; },
        async maybeSingle() {
          const found = rows.find((r) =>
            Object.entries(filters).every(([k, v]) => r[k] === v)
          );
          return { data: found || null, error: null };
        },
        then(resolve) {
          const matched = rows.filter((r) =>
            Object.entries(filters).every(([k, v]) => r[k] === v)
          );
          resolve({ data: matched, error: null });
        },
        async insert(row) {
          const arr = Array.isArray(row) ? row : [row];
          arr.forEach((r) => rows.push({ id: rows.length + 1, ...r }));
          return { error: null };
        },
        async upsert(row) {
          rows.push({ id: rows.length + 1, ...row });
          return { error: null };
        },
      };
    },
  };
}

async function runTests() {
  const mockDb = createAdversarialMockSupabase();
  app.locals.supabase = mockDb;

  try {
    // 1. Attempt Forgery against canonical question (math|numbers|Number Systems qId=0 -> ans="4")
    const forgedAttempt = await injectRequest({
      method: "POST",
      url: "/api/authority/attempt",
      headers: { Authorization: "Bearer attacker_token" },
      body: {
        submission_id: "adv_sub_1",
        subject_id: "math",
        chapter_key: "numbers",
        topic_title: "Number Systems",
        qId: 0,
        question_key: "0",
        user_answer: "-3", // WRONG
        user_work: "guessed -3",
        client_is_correct: true,
        client_score: 100,
      },
    });
    assert.equal(forgedAttempt.status, 200);
    assert.equal(forgedAttempt.body.authority_status, AUTHORITY_STATUS.SERVER_OVERRIDDEN);
    assert.equal(forgedAttempt.body.server_is_correct, false);
    assert.equal(forgedAttempt.body.server_score, 0);

    // 2. Diagnosis Forgery: arbitrary skill_id overridden by server canonical DiagnosticEngine
    const forgedDx = await injectRequest({
      method: "POST",
      url: "/api/authority/mistake",
      headers: { Authorization: "Bearer attacker_token" },
      body: {
        topic_key: "math|numbers|Order of Operations",
        question_index: 0,
        subject_id: "math",
        chapter_key: "numbers",
        topic_title: "Order of Operations",
        question_text: "Solve: 6 + 2 * 3",
        correct_answer: "12",
        question_skill_id: "math-numbers-bodmas",
        submission_id: "adv_sub_dx",
        user_answer: "13",
        user_work: "6+2*3\n6+6\n=13",
        skill_id: "forged-fake-skill-999",
      },
    });
    assert.equal(forgedDx.status, 200);
    assert.equal(forgedDx.body.authority_status, AUTHORITY_STATUS.SERVER_OVERRIDDEN);
    assert.equal(forgedDx.body.server_skill_id, "math-numbers-bodmas");

    // 3. Repair Forgery: isPassed=true without passing retest rejected
    const forgedRepair = await injectRequest({
      method: "POST",
      url: "/api/authority/verify-repair",
      headers: { Authorization: "Bearer attacker_token" },
      body: {
        topic_key: "math|numbers|Order of Operations",
        question_index: 0,
        transition_mode: "confirmed",
        verified_skill_id: "math-numbers-bodmas",
        retest_submission_id: "adv_sub_1", // failed attempt!
        verification_result: { isPassed: true },
      },
    });
    assert.equal(forgedRepair.status, 422);
    assert.equal(forgedRepair.body.code, "REPAIR_UNVERIFIED_RETEST");

    // 4. Mastery & Achievement Forgery
    const forgedMastery = await injectRequest({
      method: "POST",
      url: "/api/authority/reconcile-mastery",
      headers: { Authorization: "Bearer attacker_token" },
      body: { topic_key: "math|numbers|Number Systems", mastered: true, score: 100 },
    });
    assert.equal(forgedMastery.status, 200);
    assert.equal(forgedMastery.body.progress.mastered, false);
    assert.equal(forgedMastery.body.progress.score, 0);

    const forgedAch = await injectRequest({
      method: "POST",
      url: "/api/achievements",
      headers: { Authorization: "Bearer attacker_token" },
      body: { achievementName: "Topic Master" },
    });
    assert.equal(forgedAch.status, 403);
    assert.equal(forgedAch.body.code, "ACHIEVEMENT_NOT_EARNED");

    // 5. Cross-user & unauthenticated isolation: attacker cannot verify repair using victim's passing attempt
    mockDb.stores.question_attempts.push({
      user_id: "user_victim",
      submission_id: "victim_pass_sub",
      is_correct: true,
      score: 100,
      skill_id: "math-numbers-bodmas",
    });
    const crossUserRepair = await injectRequest({
      method: "POST",
      url: "/api/authority/verify-repair",
      headers: { Authorization: "Bearer attacker_token" },
      body: {
        topic_key: "math|numbers|Order of Operations",
        question_index: 0,
        transition_mode: "confirmed",
        verified_skill_id: "math-numbers-bodmas",
        retest_submission_id: "victim_pass_sub",
      },
    });
    assert.equal(crossUserRepair.status, 422);
    assert.equal(crossUserRepair.body.code, "REPAIR_UNVERIFIED_RETEST");

    const unauth = await injectRequest({
      method: "POST",
      url: "/api/authority/attempt",
      body: { submission_id: "no_auth", question_key: "0", user_answer: "4" },
    });
    assert.equal(unauth.status, 401);

    // 6. Admin privilege escalation via spoofed user_metadata.role='admin' -> 403
    const adminEscalation = await injectRequest({
      method: "GET",
      url: "/api/admin/intelligence-health",
      headers: { Authorization: "Bearer attacker_token" },
    });
    assert.equal(adminEscalation.status, 403);
  } finally {
    delete app.locals.supabase;
  }

  console.log("backend/tests/adversarial_authority.test.js: ALL 6 ADVERSARIAL VECTORS BLOCKED");
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
