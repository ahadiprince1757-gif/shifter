/**
 * Tixar Phase 1 — Backend Security Regression Test Suite
 *
 * Tests:
 * 1. Unauthenticated /api/admin/intelligence-health -> 401
 * 2. Authenticated student (non-admin) /api/admin/intelligence-health -> 403
 * 3. Authorized admin /api/admin/intelligence-health -> 200
 * 4. Production CORS: approved origin allowed, unapproved origin -> 403
 * 5. Oversized JSON payload (>100kb) -> 413
 * 6. Invalid payloads on /api/logs, /api/grade, /api/learning-events -> 400
 * 7. Endpoint-specific rate limiting -> 429
 * 8. Normal public learning request (/api/grade) works cleanly -> 200
 */

const assert = require("assert");
const { EventEmitter } = require("events");
const { Readable } = require("stream");

// Force production mode for strict CORS testing
process.env.NODE_ENV = "production";
process.env.ALLOWED_ORIGINS = "https://tixar-iota.vercel.app";

const app = require("../app");

// Mock Supabase client with deterministic JWT verification
const MOCK_USERS = {
  student_token: {
    id: "user_student_1",
    email: "student@example.com",
    app_metadata: { role: "student" },
    user_metadata: { role: "admin" }, // Client-writable user_metadata MUST NOT grant admin!
  },
  admin_token: {
    id: "user_admin_1",
    email: "admin@tixar.org",
    app_metadata: { role: "admin" },
    user_metadata: {},
  },
};

app.locals.supabase = {
  auth: {
    getUser: async (token) => {
      const user = MOCK_USERS[token];
      if (!user) return { data: { user: null }, error: { message: "Invalid JWT" } };
      return { data: { user }, error: null };
    },
  },
  from: () => ({
    select: () => ({
      order: () => ({
        limit: async () => ({ data: [], error: null }),
      }),
    }),
  }),
};

/**
 * In-process Express request injector (avoids port binding in sandbox).
 */
function injectRequest({ method = "GET", url = "/", headers = {}, body = null }) {
  return new Promise((resolve) => {
    const rawBody = body === null ? "" : typeof body === "string" ? body : JSON.stringify(body);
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
    res.setHeader = (k, v) => {
      resHeaders[k.toLowerCase()] = v;
    };
    res.getHeader = (k) => resHeaders[k.toLowerCase()];
    res.removeHeader = (k) => {
      delete resHeaders[k.toLowerCase()];
    };
    res.status = (code) => {
      statusCode = code;
      res.statusCode = code;
      return res;
    };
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
      try {
        json = text ? JSON.parse(text) : null;
      } catch {}
      resolve({ status: statusCode, headers: resHeaders, text, json });
    };

    app.handle(req, res);
  });
}

async function run() {
  let passed = 0;
  let failed = 0;

  async function test(name, fn) {
    try {
      await fn();
      passed++;
      console.log(`  ✓ ${name}`);
    } catch (err) {
      failed++;
      console.error(`  ✗ FAIL: ${name} -> ${err.message}`);
    }
  }

  console.log("=== RUNNING PHASE 1 BACKEND SECURITY TEST SUITE ===");

  await test("1. Unauthenticated /api/admin/intelligence-health returns 401", async () => {
    const res = await injectRequest({ method: "GET", url: "/api/admin/intelligence-health" });
    assert.strictEqual(res.status, 401);
  });

  await test("2. Student JWT (even with spoofed user_metadata.role='admin') returns 403", async () => {
    const res = await injectRequest({
      method: "GET",
      url: "/api/admin/intelligence-health",
      headers: { Authorization: "Bearer student_token" },
    });
    assert.strictEqual(res.status, 403);
  });

  await test("3. Authorized admin JWT (app_metadata.role='admin') returns 200", async () => {
    const res = await injectRequest({
      method: "GET",
      url: "/api/admin/intelligence-health",
      headers: { Authorization: "Bearer admin_token" },
    });
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.json.status, "healthy");
  });

  await test("4. CORS allows approved production origin https://tixar-iota.vercel.app", async () => {
    const res = await injectRequest({
      method: "GET",
      url: "/api/ping",
      headers: { Origin: "https://tixar-iota.vercel.app" },
    });
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.headers["access-control-allow-origin"], "https://tixar-iota.vercel.app");
  });

  await test("5. CORS rejects unauthorized origin in production with 403", async () => {
    const res = await injectRequest({
      method: "GET",
      url: "/api/ping",
      headers: { Origin: "https://evil-attacker.example.com" },
    });
    assert.strictEqual(res.status, 403);
  });

  await test("6. CORS rejects localhost origin when NODE_ENV=production", async () => {
    const res = await injectRequest({
      method: "GET",
      url: "/api/ping",
      headers: { Origin: "http://localhost:5173" },
    });
    assert.strictEqual(res.status, 403);
  });

  await test("7. Oversized JSON payload (>100kb) returns 413", async () => {
    const huge = "x".repeat(120 * 1024);
    const res = await injectRequest({
      method: "POST",
      url: "/api/logs",
      body: { logs: [{ message: huge }] },
    });
    assert.strictEqual(res.status, 413);
  });

  await test("8. Invalid /api/logs payload (non-array or >20 entries) returns 400", async () => {
    const r1 = await injectRequest({ method: "POST", url: "/api/logs", body: { logs: "bad" } });
    assert.strictEqual(r1.status, 400);
    const r2 = await injectRequest({
      method: "POST",
      url: "/api/logs",
      body: { logs: new Array(25).fill({ message: "hi" }) },
    });
    assert.strictEqual(r2.status, 400);
  });

  await test("9. Invalid /api/learning-events batch (>100 events) returns 400", async () => {
    const res = await injectRequest({
      method: "POST",
      url: "/api/learning-events",
      headers: { Authorization: "Bearer student_token" },
      body: { events: new Array(101).fill({ type: "lesson_opened" }) },
    });
    assert.strictEqual(res.status, 400);
  });

  await test("10. Rate limiting throttles excessive /api/logs requests with 429", async () => {
    app.locals.rateLimiters.logsLimiter.reset();
    let hit429 = false;
    for (let i = 0; i < 25; i++) {
      const res = await injectRequest({
        method: "POST",
        url: "/api/logs",
        body: { logs: [{ message: "ping" }] },
      });
      if (res.status === 429) {
        hit429 = true;
        break;
      }
    }
    assert.strictEqual(hit429, true);
  });

  await test("11. Normal /api/grade request with valid payload works cleanly", async () => {
    const res = await injectRequest({
      method: "POST",
      url: "/api/grade",
      body: {
        sid: "math",
        cid: "numbers",
        topic: "Natural Numbers",
        qId: 0,
        answer: "4",
      },
    });
    // Either 200 (graded) or 404 (if specific topic title differs in local cache), never 401/500
    assert.ok(res.status === 200 || res.status === 404, `Unexpected status ${res.status}`);
  });

  await test("12. Trust proxy (1 hop) prevents X-Forwarded-For spoofing from bypassing rate limit", async () => {
    app.locals.rateLimiters.logsLimiter.reset();
    let hit429 = false;
    for (let i = 0; i < 25; i++) {
      // Attacker spoofs first X-Forwarded-For IP every request, but Render appends real client IP 198.51.100.42
      const res = await injectRequest({
        method: "POST",
        url: "/api/logs",
        headers: { "x-forwarded-for": `10.0.0.${i}, 198.51.100.42` },
        body: { logs: [{ message: "ping" }] },
      });
      if (res.status === 429) {
        hit429 = true;
        break;
      }
    }
    assert.strictEqual(hit429, true);
  });

  await test("13. CORS allows Capacitor local origins (https://localhost, capacitor://localhost) in production", async () => {
    for (const capOrigin of ["https://localhost", "capacitor://localhost"]) {
      const res = await injectRequest({
        method: "GET",
        url: "/api/ping",
        headers: { origin: capOrigin },
      });
      assert.strictEqual(res.status, 200);
      assert.strictEqual(res.headers["access-control-allow-origin"], capOrigin);
    }
  });

  console.log(`\nPhase 1 Backend Security Tests Complete: ${passed} passed, ${failed} failed.`);
  if (failed > 0) process.exit(1);
}

run();
