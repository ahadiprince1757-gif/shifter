const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { Readable } = require("node:stream");
const app = require("../app");
const { computeMasteryFromEvidence } = require("../services/masteryService");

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

function createMockSupabasePhase4({ attempts = [], mistakes = [], progress = [], achievements = [] } = {}) {
  return {
    attempts,
    mistakes,
    progress,
    achievements,
    auth: {
      async getUser(token) {
        if (token === "valid-student-token") {
          return { data: { user: { id: "user_p4_1", app_metadata: {} } }, error: null };
        }
        return { data: { user: null }, error: { message: "Invalid JWT" } };
      },
    },
    from(table) {
      const storeMap = {
        question_attempts: attempts,
        user_mistakes: mistakes,
        progress,
        achievements,
      };
      const rows = storeMap[table] || [];
      const filters = {};
      return {
        select() { return this; },
        eq(col, val) {
          filters[col] = val;
          return this;
        },
        then(resolve) {
          const matched = rows.filter((r) =>
            Object.entries(filters).every(([k, v]) => r[k] === v)
          );
          resolve({ data: matched, error: null });
        },
        async upsert(row) {
          const idx = rows.findIndex(
            (r) =>
              r.user_id === row.user_id &&
              ((row.topic_key && r.topic_key === row.topic_key) ||
                (row.topic_id != null && r.topic_id === row.topic_id))
          );
          if (idx >= 0) rows[idx] = { ...rows[idx], ...row };
          else rows.push({ id: rows.length + 1, ...row });
          return { error: null };
        },
        async insert(row) {
          rows.push({ id: rows.length + 1, ...row });
          return { error: null };
        },
      };
    },
  };
}

async function runTests() {
  // 1. Pure mastery derivation rules
  assert.equal(computeMasteryFromEvidence({ attempts: [], mistakes: [] }).mastered, false);
  assert.equal(
    computeMasteryFromEvidence({
      attempts: [{ is_correct: true, score: 100 }],
      mistakes: [],
    }).mastered,
    false
  );
  assert.equal(
    computeMasteryFromEvidence({
      attempts: [
        { is_correct: true, score: 100 },
        { is_correct: true, score: 100 },
      ],
      mistakes: [{ status: "active" }],
    }).mastered,
    false
  );
  const derivedPass = computeMasteryFromEvidence({
    attempts: [
      { is_correct: true, score: 100 },
      { is_correct: true, score: 100 },
    ],
    mistakes: [{ status: "resolved" }],
  });
  assert.equal(derivedPass.mastered, true);
  assert.equal(derivedPass.mastery_score, 100);

  // 2. Forged achievement claim rejected when evidence is empty
  const emptyDb = createMockSupabasePhase4();
  app.locals.supabase = emptyDb;
  try {
    const forgedAch = await injectRequest({
      method: "POST",
      url: "/api/achievements",
      headers: { Authorization: "Bearer valid-student-token" },
      body: { achievementName: "Topic Master" },
    });
    assert.equal(forgedAch.status, 403);
    assert.equal(forgedAch.body.code, "ACHIEVEMENT_NOT_EARNED");
    assert.equal(emptyDb.achievements.length, 0);

    // 3. Reconcile mastery with 0 verified attempts yields mastered: false
    const emptyMastery = await injectRequest({
      method: "POST",
      url: "/api/authority/reconcile-mastery",
      headers: { Authorization: "Bearer valid-student-token" },
      body: { topic_key: "math|numbers|bodmas", mastered: true, score: 100 },
    });
    assert.equal(emptyMastery.status, 200);
    assert.equal(emptyMastery.body.progress.mastered, false);
    assert.equal(emptyMastery.body.progress.score, 0);

    // 4. Legitimate verified attempts + resolved mistake derives mastered: true & mints achievements
    emptyDb.attempts.push(
      { id: 1, user_id: "user_p4_1", topic_key: "math|numbers|bodmas", is_correct: true, score: 100 },
      { id: 2, user_id: "user_p4_1", topic_key: "math|numbers|bodmas", is_correct: true, score: 100 }
    );
    emptyDb.mistakes.push({
      id: 1,
      user_id: "user_p4_1",
      topic_key: "math|numbers|bodmas",
      status: "resolved",
    });

    const verifiedMastery = await injectRequest({
      method: "POST",
      url: "/api/authority/reconcile-mastery",
      headers: { Authorization: "Bearer valid-student-token" },
      body: { topic_key: "math|numbers|bodmas" },
    });
    assert.equal(verifiedMastery.status, 200);
    assert.equal(verifiedMastery.body.progress.mastered, true);
    assert.equal(verifiedMastery.body.progress.mastery_score, 100);
    assert.ok(verifiedMastery.body.achievements.earned.includes("First Step"));
    assert.ok(verifiedMastery.body.achievements.earned.includes("Bug Squasher"));
    assert.ok(verifiedMastery.body.achievements.earned.includes("Topic Master"));
    assert.equal(emptyDb.achievements.length, 3);
  } finally {
    delete app.locals.supabase;
  }

  console.log("backend/tests/masteryAchievementAuthority.test.js: ALL CHECKS PASSED");
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
