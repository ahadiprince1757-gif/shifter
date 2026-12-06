/**
 * Phase 2 — Authoritative Account Deletion Lifecycle Test Suite
 *
 * Covers:
 * - Authentication & ownership boundaries
 * - Deletion state machine & invalid transition guards
 * - Concurrent deletion claim protection
 * - DB + backend write-freeze & sync-resurrection rejection
 * - Complete 13-table + auth.users deletion (including learning_events_backup)
 * - Verification-before-completion & failure injection / checkpointed retry
 * - Bounded audit retention & expiry cleanup
 * - External deletion API (enumeration protection, single-use token, replay)
 */

const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { Readable } = require("node:stream");
const app = require("../app");
const {
  DELETION_STATES,
  assertValidTransition,
  hashUserId,
  signStatusToken,
  verifyStatusToken,
} = require("../services/deletionStateMachine");
const {
  USER_DATA_DELETION_TARGETS,
  executeAccountDeletion,
  isAccountDeletionLocked,
  purgeExpiredDeletionRecords,
  renewWorkerLease,
} = require("../services/accountDeletionService");

function injectRequest({ method = "DELETE", url = "/api/account", headers = {}, body = null }) {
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
    req.ip = "203.0.113.77";
    req.socket = { remoteAddress: "203.0.113.77" };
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

function createMockSupabase() {
  const authUsers = new Map([
    ["user_A", { id: "user_A", email: "usera@example.com" }],
    ["user_B", { id: "user_B", email: "userb@example.com" }],
    ["user_C", { id: "user_C", email: "userc@example.com" }],
  ]);

  const tables = {
    profiles: [
      { id: "user_A", email: "usera@example.com", full_name: "Student A" },
      { id: "user_B", email: "userb@example.com", full_name: "Student B" },
      { id: "user_C", email: "userc@example.com", full_name: "Student C" },
    ],
    user_notes: [
      { id: 1, user_id: "user_A", topic_key: "math|num|1", note_text: "Note A" },
      { id: 2, user_id: "user_B", topic_key: "math|num|1", note_text: "Note B" },
    ],
    enrollments: [
      { id: 1, user_id: "user_A", subject_id: "math" },
      { id: 2, user_id: "user_B", subject_id: "physics" },
    ],
    question_attempts: [
      { id: 1, user_id: "user_A", submission_id: "sub_A1", is_correct: false, score: 0 },
      { id: 2, user_id: "user_B", submission_id: "sub_B1", is_correct: true, score: 100 },
    ],
    user_mistakes: [
      { id: 1, user_id: "user_A", topic_key: "math|num|1", status: "active" },
      { id: 2, user_id: "user_B", topic_key: "physics|motion|1", status: "resolved" },
    ],
    progress: [
      { id: 1, user_id: "user_A", topic_key: "math|num|1", mastered: false },
      { id: 2, user_id: "user_B", topic_key: "physics|motion|1", mastered: true },
    ],
    achievements: [
      { id: 1, user_id: "user_A", achievement_name: "First Step" },
      { id: 2, user_id: "user_B", achievement_name: "Topic Master" },
    ],
    spaced_reviews: [
      { id: 1, user_id: "user_A", topic_key: "math|num|1", interval_days: 3 },
      { id: 2, user_id: "user_B", topic_key: "physics|motion|1", interval_days: 7 },
    ],
    learning_events: [
      { id: 1, user_id: "user_A", event_type: "lesson_opened" },
      { id: 2, user_id: "user_B", event_type: "lesson_opened" },
    ],
    learning_events_backup: [
      { id: 1, user_id: "user_A", event_type: "backup_event" },
      { id: 2, user_id: "user_B", event_type: "backup_event" },
    ],
    intelligence_decisions: [
      { id: 1, user_id: "user_A", decision_type: "remediate" },
      { id: 2, user_id: "user_B", decision_type: "advance" },
    ],
    audit_logs: [
      { id: 1, user_id: "user_A", action: "INSERT" },
      { id: 2, user_id: "user_B", action: "INSERT" },
    ],
    telemetry_health_logs: [
      { id: 1, user_id: "user_A", batch_size: 1 },
      { id: 2, user_id: "user_B", batch_size: 1 },
    ],
    account_deletion_requests: [],
    account_write_locks: [],
    deleted_accounts_audit: [],
    external_deletion_tokens: [],
  };

  let failDeleteOnTable = null;
  let leaveOrphanOnTable = null;

  function applyFilters(rows, filters) {
    return rows.filter((r) =>
      filters.every((f) => {
        if (f.type === "eq") return r[f.col] === f.val;
        if (f.type === "in") return f.vals.includes(r[f.col]);
        if (f.type === "lt") return r[f.col] < f.val;
        return true;
      })
    );
  }

  return {
    authUsers,
    tables,
    setFailDeleteOnTable(tbl) { failDeleteOnTable = tbl; },
    setLeaveOrphanOnTable(tbl) { leaveOrphanOnTable = tbl; },
    auth: {
      async getUser(token) {
        if (token === "token_A" && authUsers.has("user_A")) {
          return { data: { user: authUsers.get("user_A") }, error: null };
        }
        if (token === "token_B" && authUsers.has("user_B")) {
          return { data: { user: authUsers.get("user_B") }, error: null };
        }
        if (token === "token_C" && authUsers.has("user_C")) {
          return { data: { user: authUsers.get("user_C") }, error: null };
        }
        return { data: { user: null }, error: { message: "Invalid or expired JWT" } };
      },
      admin: {
        async getUserById(uid) {
          const user = authUsers.get(uid) || null;
          if (!user) return { data: { user: null }, error: { status: 404, message: "User not found" } };
          return { data: { user }, error: null };
        },
        async deleteUser(uid) {
          authUsers.delete(uid);
          return { data: { user: null }, error: null };
        },
        async listUsers() {
          return { data: { users: Array.from(authUsers.values()) }, error: null };
        },
      },
    },
    from(table) {
      if (!tables[table]) tables[table] = [];
      const rows = tables[table];

      const makeFilterBuilder = (mode, payload = null) => {
        const filters = [];
        let limitVal = null;
        const builder = {
          eq(col, val) { filters.push({ type: "eq", col, val }); return builder; },
          in(col, vals) { filters.push({ type: "in", col, vals }); return builder; },
          lt(col, val) { filters.push({ type: "lt", col, val }); return builder; },
          gt(col, val) { filters.push({ type: "gt", col, val }); return builder; },
          is(col, val) { filters.push({ type: "is", col, val }); return builder; },
          limit(n) { limitVal = n; return builder; },
          select() { return builder; },
          then(resolve, reject) {
            Promise.resolve().then(() => {
              if (mode === "delete" && failDeleteOnTable === table) {
                const err = new Error("Simulated transient network failure");
                err.code = "ECONNRESET";
                return resolve({ data: null, error: err });
              }
              const matched = rows.filter((r) =>
                filters.every((f) => {
                  if (f.type === "eq") return r[f.col] === f.val;
                  if (f.type === "in") return f.vals.includes(r[f.col]);
                  if (f.type === "lt") return r[f.col] < f.val;
                  if (f.type === "gt") return r[f.col] > f.val;
                  if (f.type === "is") return r[f.col] === f.val;
                  return true;
                })
              );
              if (mode === "select") {
                const sliced = limitVal != null ? matched.slice(0, limitVal) : matched;
                return resolve({ data: sliced.map((r) => ({ ...r })), error: null });
              }
              if (mode === "update") {
                for (const r of matched) Object.assign(r, payload);
                return resolve({ data: matched.map((r) => ({ ...r })), error: null });
              }
              if (mode === "delete") {
                if (leaveOrphanOnTable === table) {
                  return resolve({ data: [], error: null });
                }
                for (let i = rows.length - 1; i >= 0; i--) {
                  if (matched.includes(rows[i])) rows.splice(i, 1);
                }
                return resolve({ data: matched, error: null });
              }
              return resolve({ data: [], error: null });
            }).catch(reject);
          },
        };
        return builder;
      };

      return {
        select() { return makeFilterBuilder("select"); },
        update(patch) { return makeFilterBuilder("update", patch); },
        delete() { return makeFilterBuilder("delete"); },
        async insert(row) {
          rows.push({ id: rows.length + 1, ...row });
          return { data: [row], error: null };
        },
        async upsert(row, { onConflict } = {}) {
          if (onConflict) {
            const idx = rows.findIndex((r) => r[onConflict] === row[onConflict]);
            if (idx >= 0) {
              Object.assign(rows[idx], row);
              return { data: [rows[idx]], error: null };
            }
          }
          rows.push({ ...row });
          return { data: [row], error: null };
        },
      };
    },
  };
}

async function runTests() {
  const mockDb = createMockSupabase();
  app.locals.supabase = mockDb;
  const sentEmails = [];
  app.locals.externalDeletionMailer = async (msg) => { sentEmails.push(msg); };

  try {
    // 1. State machine transition validation
    assert.equal(assertValidTransition(null, DELETION_STATES.REQUESTED), DELETION_STATES.REQUESTED);
    assert.equal(assertValidTransition(DELETION_STATES.REQUESTED, DELETION_STATES.VALIDATING), DELETION_STATES.VALIDATING);
    assert.throws(() => assertValidTransition(DELETION_STATES.COMPLETED, DELETION_STATES.DELETING));
    assert.throws(() => assertValidTransition(DELETION_STATES.REQUESTED, DELETION_STATES.COMPLETED));

    // 2. Unauthenticated / expired / malformed tokens rejected (401)
    for (const headers of [
      {},
      { Authorization: "Bearer expired_token" },
      { Authorization: "MalformedHeader" },
    ]) {
      const res = await injectRequest({ method: "DELETE", url: "/api/account", headers });
      assert.equal(res.status, 401);
    }

    // 3. Concurrency lock: active claim blocks duplicate concurrent request (409)
    const userCHash = hashUserId("user_C");
    mockDb.tables.account_deletion_requests.push({
      request_id: "req_concurrent_C",
      user_id_hash: userCHash,
      status: DELETION_STATES.DELETING,
      claimed_at: new Date().toISOString(),
      lease_expires_at: new Date(Date.now() + 120_000).toISOString(),
      claim_owner: "other-worker",
      completed_steps: [],
      expires_at: new Date(Date.now() + 86_400_000).toISOString(),
    });
    mockDb.tables.account_write_locks.push({
      user_id: "user_C",
      request_id: "req_concurrent_C",
      locked_at: new Date().toISOString(),
    });

    const concurrentRes = await injectRequest({
      method: "DELETE",
      url: "/api/account",
      headers: { Authorization: "Bearer token_C" },
    });
    assert.equal(concurrentRes.status, 409);
    assert.equal(concurrentRes.body.code, "DELETION_IN_PROGRESS");

    // 4. Write-freeze enforcement across backend write routes during active deletion
    const frozenNoteRes = await injectRequest({
      method: "POST",
      url: "/api/notes",
      headers: { Authorization: "Bearer token_C" },
      body: { sid: "math", cid: "num", topicTitle: "Integers", noteText: "New note" },
    });
    assert.equal(frozenNoteRes.status, 403);
    assert.equal(frozenNoteRes.body.code, "ACCOUNT_DELETION_FROZEN");

    const frozenEventsRes = await injectRequest({
      method: "POST",
      url: "/api/learning-events",
      headers: { Authorization: "Bearer token_C" },
      body: { events: [{ type: "lesson_opened", subjectId: "math" }] },
    });
    assert.equal(frozenEventsRes.status, 403);
    assert.equal(frozenEventsRes.body.code, "ACCOUNT_DELETION_FROZEN");

    const frozenAuthAttemptRes = await injectRequest({
      method: "POST",
      url: "/api/authority/attempt",
      headers: { Authorization: "Bearer token_C" },
      body: { submission_id: "sub_C1", question_id: "q1", answer: "4" },
    });
    assert.equal(frozenAuthAttemptRes.status, 403);
    assert.equal(frozenAuthAttemptRes.body.code, "ACCOUNT_DELETION_FROZEN");

    // 5. Failure injection & checkpointed retry (mid-deletion DB failure -> FAILED_RETRYABLE -> retry succeeds)
    mockDb.setFailDeleteOnTable("spaced_reviews");
    const failedRes = await injectRequest({
      method: "DELETE",
      url: "/api/account?userId=user_B",
      headers: { Authorization: "Bearer token_A" },
      body: { userId: "user_B" },
    });
    assert.equal(failedRes.status, 500);
    assert.equal(failedRes.body.deletionStatus, DELETION_STATES.FAILED_RETRYABLE);
    // Write-freeze remains active after retryable failure
    const frozenAfterFail = await injectRequest({
      method: "POST",
      url: "/api/mistakes",
      headers: { Authorization: "Bearer token_A" },
      body: { sid: "math", cid: "num", topicTitle: "Integers", questionIndex: 0 },
    });
    assert.equal(frozenAfterFail.status, 403);

    // Clear injected failure and retry user_A deletion -> succeeds & verifies
    mockDb.setFailDeleteOnTable(null);
    const successRes = await injectRequest({
      method: "DELETE",
      url: "/api/account?userId=user_B",
      headers: { Authorization: "Bearer token_A" },
      body: { userId: "user_B" },
    });
    assert.equal(successRes.status, 200);
    assert.equal(successRes.body.deleted, true);
    assert.equal(successRes.body.verified, true);
    assert.equal(successRes.body.status, DELETION_STATES.COMPLETED);

    // 6. Verify ALL 13 user-associated tables + auth.users have 0 rows for user_A, and user_B is intact
    assert.equal(mockDb.authUsers.has("user_A"), false);
    assert.equal(mockDb.authUsers.has("user_B"), true);
    for (const { table, column } of USER_DATA_DELETION_TARGETS) {
      assert.equal(
        mockDb.tables[table].some((r) => r[column] === "user_A"),
        false,
        `Expected 0 rows for user_A in ${table}`
      );
      if (table !== "audit_logs" && table !== "telemetry_health_logs") {
        assert.equal(
          mockDb.tables[table].some((r) => r[column] === "user_B"),
          true,
          `Expected user_B intact in ${table}`
        );
      }
    }

    // 7. Old token_A rejected after deletion (401) & idempotent replay via service returns alreadyCompleted
    const postDeleteRes = await injectRequest({
      method: "DELETE",
      url: "/api/account",
      headers: { Authorization: "Bearer token_A" },
    });
    assert.equal(postDeleteRes.status, 401);

    const replayResult = await executeAccountDeletion({ supabase: mockDb, userId: "user_A" });
    assert.equal(replayResult.alreadyCompleted, true);
    assert.equal(replayResult.status, DELETION_STATES.COMPLETED);

    // 8. Verification engine refuses COMPLETED if an orphan remains in learning_events_backup
    mockDb.setLeaveOrphanOnTable("learning_events_backup");
    // Un-claim user_C stale lock to run user_C through verification failure
    mockDb.tables.account_deletion_requests[0].status = DELETION_STATES.FAILED_RETRYABLE;
    mockDb.tables.account_deletion_requests[0].claimed_at = null;
    mockDb.tables.account_deletion_requests[0].lease_expires_at = null;
    mockDb.tables.account_deletion_requests[0].claim_owner = null;
    mockDb.tables.learning_events_backup.push({ id: 99, user_id: "user_C", event_type: "orphan" });
    await assert.rejects(
      () => executeAccountDeletion({ supabase: mockDb, userId: "user_C" }),
      (err) => err.code === "VERIFICATION_INCOMPLETE" && err.deletionStatus === DELETION_STATES.FAILED_RETRYABLE
    );
    mockDb.setLeaveOrphanOnTable(null);

    // 9. External deletion API: neutral response (no enumeration), hashed single-use token, replay rejected
    const unknownExtRes = await injectRequest({
      method: "POST",
      url: "/api/account/external-delete-request",
      body: { email: "nobody@example.com" },
    });
    const knownExtRes = await injectRequest({
      method: "POST",
      url: "/api/account/external-delete-request",
      body: { email: "userb@example.com" },
    });
    assert.equal(unknownExtRes.status, 202);
    assert.equal(knownExtRes.status, 202);
    assert.deepEqual(unknownExtRes.body, knownExtRes.body);
    assert.equal(sentEmails.length, 1);

    const rawToken = sentEmails[0].token;
    assert.equal(
      mockDb.tables.external_deletion_tokens.some((t) => t.token_hash === rawToken),
      false,
      "Raw token must never be stored in DB"
    );

    const confirmRes = await injectRequest({
      method: "POST",
      url: "/api/account/external-delete-confirm",
      body: { token: rawToken },
    });
    assert.equal(confirmRes.status, 200);
    assert.equal(confirmRes.body.deleted, true);
    assert.equal(confirmRes.body.verified, true);
    assert.equal(mockDb.authUsers.has("user_B"), false);

    // Replay of single-use external token rejected
    const replayExtRes = await injectRequest({
      method: "POST",
      url: "/api/account/external-delete-confirm",
      body: { token: rawToken },
    });
    assert.equal(replayExtRes.status, 400);
    assert.equal(replayExtRes.body.code, "INVALID_VERIFICATION_TOKEN");

    // 10. Expiry cleanup purges only expired COMPLETED/FAILED_FINAL records
    mockDb.tables.account_deletion_requests.push({
      request_id: "expired_done",
      user_id_hash: "expired_hash",
      status: DELETION_STATES.COMPLETED,
      expires_at: new Date(Date.now() - 1000).toISOString(),
    });
    await purgeExpiredDeletionRecords(mockDb);
    assert.equal(
      mockDb.tables.account_deletion_requests.some((r) => r.request_id === "expired_done"),
      false
    );
    assert.equal(
      mockDb.tables.account_deletion_requests.some((r) => r.status === DELETION_STATES.FAILED_RETRYABLE),
      true,
      "Active/retryable request must not be purged"
    );

    // 11. Completed write-lock tombstone survives expiry purge of account_deletion_requests
    assert.equal(
      mockDb.tables.account_write_locks.some((l) => l.user_id === "user_A" && l.is_completed === true),
      true,
      "Completed tombstone for user_A must survive expiry purge"
    );

    // 12. External status endpoint rejects missing/invalid statusToken (401) and accepts valid statusToken (200)
    const unauthStatus = await injectRequest({
      method: "GET",
      url: `/api/account/external-delete-status?requestId=${confirmRes.body.requestId}`,
    });
    assert.equal(unauthStatus.status, 401);
    assert.equal(unauthStatus.body.code, "INVALID_STATUS_TOKEN");

    const authStatus = await injectRequest({
      method: "GET",
      url: `/api/account/external-delete-status?requestId=${confirmRes.body.requestId}&statusToken=${confirmRes.body.statusToken}`,
    });
    assert.equal(authStatus.status, 200);
    assert.equal(authStatus.body.status, DELETION_STATES.COMPLETED);

    // 13. Concurrent external token confirmation: only 1 of 2 parallel requests can succeed
    mockDb.authUsers.set("user_D", { id: "user_D", email: "userd@example.com" });
    mockDb.tables.profiles.push({ id: "user_D", email: "userd@example.com" });
    await injectRequest({
      method: "POST",
      url: "/api/account/external-delete-request",
      body: { email: "userd@example.com" },
    });
    const tokenD = sentEmails[1].token;
    const [race1, race2] = await Promise.all([
      injectRequest({ method: "POST", url: "/api/account/external-delete-confirm", body: { token: tokenD } }),
      injectRequest({ method: "POST", url: "/api/account/external-delete-confirm", body: { token: tokenD } }),
    ]);
    const statuses = [race1.status, race2.status].sort();
    assert.deepEqual(statuses, [200, 400], "Exactly one concurrent token confirmation may succeed");

    // 14. Worker lease renewal & stale-lease rejection
    const leaseReq = {
      request_id: "req_lease_test",
      user_id_hash: hashUserId("user_lease"),
      status: DELETION_STATES.DELETING,
      claim_owner: "worker_1",
      lease_expires_at: new Date(Date.now() + 60_000).toISOString(),
    };
    mockDb.tables.account_deletion_requests.push(leaseReq);
    assert.equal(await renewWorkerLease(mockDb, leaseReq, "worker_1"), true);
    // Simulate Worker 2 taking over after lease expiry
    leaseReq.claim_owner = "worker_2";
    await assert.rejects(
      () => renewWorkerLease(mockDb, leaseReq, "worker_1"),
      (err) => err.code === "WORKER_LEASE_LOST"
    );

    // 15. External initiation fails closed (503) when mailer is disabled
    delete app.locals.externalDeletionMailer;
    const disabledExtRes = await injectRequest({
      method: "POST",
      url: "/api/account/external-delete-request",
      body: { email: "anyone@example.com" },
    });
    assert.equal(disabledExtRes.status, 503);

    // 16. Status token binding, expiry, and cross-purpose rejection
    app.locals.rateLimiters?.externalDeleteLimiter?.reset?.();
    const reqAToken = signStatusToken("req_A", 60);
    assert.equal(verifyStatusToken(reqAToken, "req_A"), true);
    assert.equal(verifyStatusToken(reqAToken, "req_B"), false, "Token for req_A must not authorize req_B");
    assert.equal(verifyStatusToken("malformed.token", "req_A"), false);
    const expiredStatusToken = signStatusToken("req_A", -10);
    assert.equal(verifyStatusToken(expiredStatusToken, "req_A"), false, "Expired status token must fail");
    assert.equal(verifyStatusToken(rawToken, confirmRes.body.requestId), false, "Confirm token cannot act as status token");
    const statusAsConfirm = await injectRequest({
      method: "POST",
      url: "/api/account/external-delete-confirm",
      body: { token: reqAToken },
    });
    assert.equal(statusAsConfirm.status, 400);

    // 17. Same-email re-registration gets fresh UUID and is NOT frozen by deleted user_A's tombstone
    const lockOld = await isAccountDeletionLocked(mockDb, "user_A");
    const lockNew = await isAccountDeletionLocked(mockDb, "user_A_recreated");
    assert.equal(lockOld.locked, true);
    assert.equal(lockNew.locked, false);
  } finally {
    delete app.locals.supabase;
    delete app.locals.externalDeletionMailer;
  }

  console.log("backend/tests/accountDeletion.test.js: ALL PHASE 2 & 2A CHECKS PASSED");
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
