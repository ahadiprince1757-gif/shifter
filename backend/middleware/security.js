// @ts-nocheck
/**
 * Phase 1 Security Middleware
 *
 * Provides:
 * - Server-side Supabase JWT authentication & explicit admin role authorization
 * - Exact origin CORS allowlisting (localhost permitted only outside production)
 * - Zero-dependency endpoint-specific rate limiting
 * - Payload validation helpers
 */

const { isAccountDeletionLocked } = require("../services/accountDeletionService");

const DEFAULT_PROD_ORIGINS = [
  "https://tixar-iota.vercel.app",
  "https://localhost",
  "capacitor://localhost",
];

function isProductionEnv() {
  return process.env.NODE_ENV === "production" || process.env.RENDER === "true";
}

function getAllowedOrigins() {
  const fromEnv = (process.env.ALLOWED_ORIGINS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

  const origins = new Set([...DEFAULT_PROD_ORIGINS, ...fromEnv]);

  if (!isProductionEnv()) {
    origins.add("http://localhost:5173");
    origins.add("http://localhost:4173");
    origins.add("http://localhost:3000");
    origins.add("http://127.0.0.1:5173");
    origins.add("http://127.0.0.1:4173");
  }

  return origins;
}

/**
 * Strict CORS configuration enforcing exact origin allowlists in production.
 */
function createCorsOptions() {
  return {
    origin: (origin, callback) => {
      // Non-browser / server-to-server / same-origin requests have no Origin header
      if (!origin) {
        return callback(null, true);
      }

      const allowed = getAllowedOrigins();
      if (allowed.has(origin)) {
        return callback(null, true);
      }

      const err = new Error(`Origin '${origin}' not allowed by CORS policy`);
      err.status = 403;
      err.code = "CORS_ORIGIN_REJECTED";
      return callback(err, false);
    },
    credentials: true,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization"],
    optionsSuccessStatus: 204,
  };
}

/**
 * Extracts and verifies a Supabase JWT from Authorization header.
 * Returns { user, error } or { user: null, error: ... }.
 */
async function authenticateRequest(req, supabaseClient) {
  const auth = req.headers.authorization || "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : null;
  if (!token || !supabaseClient?.auth?.getUser) {
    return { user: null, error: "Missing or invalid authorization token" };
  }

  try {
    const { data, error } = await supabaseClient.auth.getUser(token);
    if (error || !data?.user) {
      return { user: null, error: "Invalid or expired token" };
    }
    return { user: data.user, error: null };
  } catch {
    return { user: null, error: "Authentication verification failed" };
  }
}

/**
 * Checks explicit server-side admin privileges.
 * Never trusts client-mutable `user_metadata`; checks `app_metadata` or server env allowlists.
 */
function isAdminUser(user) {
  if (!user) return false;

  if (user.app_metadata?.role === "admin" || user.app_metadata?.is_admin === true) {
    return true;
  }

  const adminIds = (process.env.ADMIN_USER_IDS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (adminIds.includes(user.id)) {
    return true;
  }

  const adminEmails = (process.env.ADMIN_EMAILS || "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (user.email && adminEmails.includes(String(user.email).toLowerCase())) {
    return true;
  }

  return false;
}

/**
 * Express middleware: requires valid Supabase JWT + server-verified admin role.
 * Returns 401 if unauthenticated, 403 if authenticated non-admin.
 */
function requireAdminAuth(getSupabaseClient) {
  return async (req, res, next) => {
    const client = typeof getSupabaseClient === "function" ? getSupabaseClient() : getSupabaseClient;
    if (!client) {
      return res.status(503).json({ error: "Authentication service unavailable" });
    }

    const { user, error } = await authenticateRequest(req, client);
    if (!user) {
      return res.status(401).json({ error: error || "Authentication required" });
    }

    if (!isAdminUser(user)) {
      return res.status(403).json({ error: "Forbidden: administrator privileges required" });
    }

    req.user = user;
    return next();
  };
}

/**
 * Zero-dependency sliding/fixed-window rate limiter middleware.
 */
function createRateLimiter({
  windowMs = 60_000,
  max = 60,
  keyGenerator = (req) => req.user?.id || req.ip || req.socket?.remoteAddress || "unknown",
  message = "Too many requests, please try again later.",
} = {}) {
  const hits = new Map();

  // Periodic cleanup of expired buckets (.unref() so tests/process exit cleanly)
  const cleanupTimer = setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of hits.entries()) {
      if (now >= entry.resetAt) {
        hits.delete(key);
      }
    }
  }, Math.max(windowMs, 30_000));
  if (typeof cleanupTimer.unref === "function") {
    cleanupTimer.unref();
  }

  const middleware = (req, res, next) => {
    const now = Date.now();
    const key = String(keyGenerator(req));
    let entry = hits.get(key);

    if (!entry || now >= entry.resetAt) {
      entry = { count: 0, resetAt: now + windowMs };
      hits.set(key, entry);
    }

    entry.count += 1;

    res.setHeader("X-RateLimit-Limit", String(max));
    res.setHeader("X-RateLimit-Remaining", String(Math.max(0, max - entry.count)));

    if (entry.count > max) {
      const retryAfterSec = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
      res.setHeader("Retry-After", String(retryAfterSec));
      return res.status(429).json({
        error: message,
        retryAfterSeconds: retryAfterSec,
      });
    }

    return next();
  };

  middleware.reset = () => hits.clear();
  return middleware;
}

async function authenticateWritableRequest(req, supabaseClient) {
  const auth = await authenticateRequest(req, supabaseClient);
  if (!auth.user) {
    return { user: null, error: auth.error, status: 401, code: "UNAUTHORIZED" };
  }

  const lockState = await isAccountDeletionLocked(supabaseClient, auth.user.id);
  if (lockState.locked) {
    return {
      user: null,
      error: "Account deletion is in progress or completed; writes are frozen",
      status: 403,
      code: "ACCOUNT_DELETION_FROZEN",
    };
  }

  return { user: auth.user, error: null, status: 200, code: null };
}

module.exports = {
  getAllowedOrigins,
  createCorsOptions,
  authenticateRequest,
  authenticateWritableRequest,
  isAdminUser,
  requireAdminAuth,
  createRateLimiter,
};
