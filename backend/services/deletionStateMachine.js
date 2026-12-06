/**
 * Account Deletion State Machine & Error Classification (Phase 2)
 */

const crypto = require("node:crypto");

const DELETION_STATES = Object.freeze({
  REQUESTED: "REQUESTED",
  VALIDATING: "VALIDATING",
  DELETING: "DELETING",
  VERIFYING: "VERIFYING",
  COMPLETED: "COMPLETED",
  FAILED_RETRYABLE: "FAILED_RETRYABLE",
  FAILED_FINAL: "FAILED_FINAL",
});

const ALLOWED_TRANSITIONS = Object.freeze({
  [DELETION_STATES.REQUESTED]: new Set([
    DELETION_STATES.VALIDATING,
    DELETION_STATES.FAILED_RETRYABLE,
    DELETION_STATES.FAILED_FINAL,
  ]),
  [DELETION_STATES.VALIDATING]: new Set([
    DELETION_STATES.DELETING,
    DELETION_STATES.FAILED_RETRYABLE,
    DELETION_STATES.FAILED_FINAL,
  ]),
  [DELETION_STATES.DELETING]: new Set([
    DELETION_STATES.VERIFYING,
    DELETION_STATES.FAILED_RETRYABLE,
    DELETION_STATES.FAILED_FINAL,
  ]),
  [DELETION_STATES.VERIFYING]: new Set([
    DELETION_STATES.COMPLETED,
    DELETION_STATES.FAILED_RETRYABLE,
    DELETION_STATES.FAILED_FINAL,
  ]),
  [DELETION_STATES.FAILED_RETRYABLE]: new Set([
    DELETION_STATES.VALIDATING,
    DELETION_STATES.DELETING,
    DELETION_STATES.VERIFYING,
    DELETION_STATES.FAILED_FINAL,
  ]),
  [DELETION_STATES.FAILED_FINAL]: new Set([]),
  [DELETION_STATES.COMPLETED]: new Set([]),
});

function assertValidTransition(fromState, toState) {
  if (!fromState) {
    if (toState !== DELETION_STATES.REQUESTED) {
      const err = new Error(`Invalid initial deletion state: ${toState}`);
      err.status = 409;
      err.code = "INVALID_DELETION_TRANSITION";
      throw err;
    }
    return toState;
  }

  const allowed = ALLOWED_TRANSITIONS[fromState];
  if (!allowed || !allowed.has(toState)) {
    const err = new Error(`Invalid deletion transition: ${fromState} -> ${toState}`);
    err.status = 409;
    err.code = "INVALID_DELETION_TRANSITION";
    throw err;
  }
  return toState;
}

/**
 * Classifies deletion failures into retryable operational errors vs final errors
 * requiring intervention. Never exposes raw stack traces or credentials.
 */
function classifyDeletionError(err) {
  const code = String(err?.code || "").toUpperCase();
  const status = Number(err?.status || err?.statusCode || 0);
  const msg = String(err?.message || "").toLowerCase();

  // Final / non-retryable errors
  if (
    status === 400 ||
    status === 401 ||
    status === 403 ||
    status === 422 ||
    code === "INVALID_DELETION_TRANSITION" ||
    code === "OWNERSHIP_INVALID" ||
    code === "42P01" ||
    code === "42703" ||
    msg.includes("not configured (service_role required)")
  ) {
    return {
      nextState: DELETION_STATES.FAILED_FINAL,
      errorCode: err?.code || "DELETION_FINAL_FAILURE",
      retryable: false,
    };
  }

  // Retryable transient network / DB / rate-limit / verification failures
  if (
    status === 429 ||
    status >= 500 ||
    code === "ECONNRESET" ||
    code === "ETIMEDOUT" ||
    code === "ENOTFOUND" ||
    code === "ECONNREFUSED" ||
    code === "VERIFICATION_INCOMPLETE" ||
    msg.includes("network") ||
    msg.includes("timeout") ||
    msg.includes("rate limit") ||
    msg.includes("temporarily")
  ) {
    return {
      nextState: DELETION_STATES.FAILED_RETRYABLE,
      errorCode: err?.code || "DELETION_RETRYABLE_FAILURE",
      retryable: true,
    };
  }

  // Default to retryable for unexpected operational errors so write-freeze remains active
  return {
    nextState: DELETION_STATES.FAILED_RETRYABLE,
    errorCode: err?.code || "DELETION_OPERATIONAL_ERROR",
    retryable: true,
  };
}

let ephemeralTestSecret = null;

function getDeletionHashSecret() {
  if (process.env.DELETION_HASH_SECRET) {
    return process.env.DELETION_HASH_SECRET;
  }
  if (process.env.SUPABASE_SERVICE_ROLE_KEY) {
    return crypto
      .createHash("sha256")
      .update(`tixar-deletion-key:${process.env.SUPABASE_SERVICE_ROLE_KEY}`)
      .digest("hex");
  }
  if (!ephemeralTestSecret) {
    ephemeralTestSecret = crypto.randomBytes(32).toString("hex");
  }
  return ephemeralTestSecret;
}

/**
 * Keyed HMAC-SHA256 of userId for `account_deletion_requests.user_id_hash`.
 * Note: Keyed HMAC is deterministic for duplicate/write-freeze lookup on this
 * server, and is NOT claimed to be anonymous.
 */
function hashUserId(userId) {
  return crypto
    .createHmac("sha256", getDeletionHashSecret())
    .update(String(userId))
    .digest("hex");
}

function signStatusToken(requestId, ttlSeconds = 3600) {
  const exp = Date.now() + ttlSeconds * 1000;
  const payload = `status:${String(requestId)}:${exp}`;
  const sig = crypto
    .createHmac("sha256", getDeletionHashSecret())
    .update(payload)
    .digest("hex");
  return `${payload}.${sig}`;
}

function verifyStatusToken(token, requestId) {
  if (!token || !requestId) return false;
  const parts = String(token).split(".");
  if (parts.length !== 2) return false;
  const [payload, actualSig] = parts;
  const payloadParts = payload.split(":");
  if (payloadParts.length !== 3) return false;
  const [purpose, tokenReqId, expStr] = payloadParts;
  if (purpose !== "status" || tokenReqId !== String(requestId)) return false;
  const exp = Number(expStr);
  if (!Number.isFinite(exp) || exp <= Date.now()) return false;

  const expectedSig = crypto
    .createHmac("sha256", getDeletionHashSecret())
    .update(payload)
    .digest("hex");
  const expectedBuf = Buffer.from(expectedSig, "utf8");
  const actualBuf = Buffer.from(String(actualSig), "utf8");
  if (expectedBuf.length !== actualBuf.length) return false;
  return crypto.timingSafeEqual(expectedBuf, actualBuf);
}

module.exports = {
  DELETION_STATES,
  ALLOWED_TRANSITIONS,
  assertValidTransition,
  classifyDeletionError,
  hashUserId,
  signStatusToken,
  verifyStatusToken,
};
