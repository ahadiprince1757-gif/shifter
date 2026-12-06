/**
 * External Account Deletion API Service (Phase 2 + Phase 2A Hardened)
 *
 * Enforces:
 * - Fail-closed email delivery guard until transactional email is configured
 * - Neutral 202 response (zero account enumeration)
 * - Cryptographically random single-use tokens stored ONLY as SHA-256 hashes
 * - Atomic token consumption preventing concurrent replay
 * - Signed statusToken authorization on external status endpoint
 */

const crypto = require("node:crypto");
const { executeAccountDeletion } = require("./accountDeletionService");
const {
  hashUserId,
  signStatusToken,
  verifyStatusToken,
} = require("./deletionStateMachine");

const TOKEN_TTL_MS = 30 * 60 * 1000;

function hashToken(rawToken) {
  return crypto.createHash("sha256").update(String(rawToken)).digest("hex");
}

async function findUserByEmail(supabase, normalizedEmail) {
  const { data: profileRows, error: profileErr } = await supabase
    .from("profiles")
    .select("id, email")
    .eq("email", normalizedEmail)
    .limit(1);

  if (!profileErr && Array.isArray(profileRows) && profileRows.length > 0) {
    return { id: profileRows[0].id, email: profileRows[0].email };
  }

  if (typeof supabase.auth?.admin?.listUsers === "function") {
    const { data, error } = await supabase.auth.admin.listUsers({ page: 1, perPage: 200 });
    if (!error && Array.isArray(data?.users)) {
      const match = data.users.find(
        (u) => String(u.email || "").trim().toLowerCase() === normalizedEmail
      );
      if (match) return { id: match.id, email: match.email };
    }
  }

  return null;
}

async function consumeSingleUseTokenAtomically(supabase, tokenHash) {
  if (typeof supabase.rpc === "function") {
    const { data, error } = await supabase.rpc("consume_external_deletion_token", {
      p_token_hash: tokenHash,
    });
    if (!error) {
      return Array.isArray(data) && data.length > 0 ? data[0] : null;
    }
    if (!String(error.message || "").toLowerCase().includes("does not exist")) {
      throw error;
    }
  }

  const nowIso = new Date().toISOString();
  const { data: updated, error: updErr } = await supabase
    .from("external_deletion_tokens")
    .update({ used_at: nowIso })
    .eq("token_hash", tokenHash)
    .is("used_at", null)
    .gt("expires_at", nowIso)
    .select();

  if (updErr) throw updErr;
  return Array.isArray(updated) && updated.length > 0 ? updated[0] : null;
}

/**
 * Initiates an external deletion request.
 * Fails closed (503) if no email delivery transport is configured.
 * Always returns the same neutral 202 response regardless of account existence.
 */
async function initiateExternalDeletion({
  supabase,
  email,
  sendVerificationEmail = null,
}) {
  if (!supabase) {
    const err = new Error("Service unavailable");
    err.status = 503;
    throw err;
  }

  if (typeof sendVerificationEmail !== "function") {
    const err = new Error(
      "External email verification delivery is not yet configured"
    );
    err.status = 503;
    err.code = "EXTERNAL_MAILER_DISABLED";
    throw err;
  }

  const normalizedEmail = String(email || "").trim().toLowerCase();
  if (!normalizedEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
    const err = new Error("A valid email address is required");
    err.status = 400;
    throw err;
  }

  const user = await findUserByEmail(supabase, normalizedEmail);
  if (user) {
    const rawToken = crypto.randomBytes(32).toString("hex");
    const tokenHash = hashToken(rawToken);
    const expiresAt = new Date(Date.now() + TOKEN_TTL_MS).toISOString();

    const { error } = await supabase.from("external_deletion_tokens").insert({
      id: crypto.randomUUID(),
      token_hash: tokenHash,
      user_id_hash: hashUserId(user.id),
      target_user_id: user.id,
      expires_at: expiresAt,
      used_at: null,
      created_at: new Date().toISOString(),
    });

    if (error) {
      throw error;
    }

    await sendVerificationEmail({
      email: normalizedEmail,
      token: rawToken,
      expiresAt,
    });
  }

  return {
    ok: true,
    accepted: true,
    message:
      "If an account exists for that email address, a verification link has been sent.",
  };
}

/**
 * Atomically consumes a single-use token and delegates deletion to the single
 * authoritative `executeAccountDeletion`.
 */
async function confirmExternalDeletion({ supabase, token }) {
  if (!supabase) {
    const err = new Error("Service unavailable");
    err.status = 503;
    throw err;
  }
  const cleanToken = String(token || "").trim();
  if (!cleanToken || cleanToken.length < 32) {
    const err = new Error("Invalid or expired verification token");
    err.status = 400;
    err.code = "INVALID_VERIFICATION_TOKEN";
    throw err;
  }

  const tokenHash = hashToken(cleanToken);
  const record = await consumeSingleUseTokenAtomically(supabase, tokenHash);
  if (!record) {
    const err = new Error("Invalid or expired verification token");
    err.status = 400;
    err.code = "INVALID_VERIFICATION_TOKEN";
    throw err;
  }

  const result = await executeAccountDeletion({
    supabase,
    userId: record.target_user_id,
    source: "external",
  });

  return {
    ...result,
    statusToken: signStatusToken(result.requestId),
  };
}

async function getExternalDeletionStatus({ supabase, requestId, statusToken }) {
  if (!supabase) {
    const err = new Error("Service unavailable");
    err.status = 503;
    throw err;
  }
  const cleanId = String(requestId || "").trim();
  if (!cleanId) {
    const err = new Error("requestId is required");
    err.status = 400;
    throw err;
  }
  if (!verifyStatusToken(statusToken, cleanId)) {
    const err = new Error("Unauthorized status check");
    err.status = 401;
    err.code = "INVALID_STATUS_TOKEN";
    throw err;
  }

  const { data: rows, error } = await supabase
    .from("account_deletion_requests")
    .select("request_id, status, completed_at")
    .eq("request_id", cleanId)
    .limit(1);

  if (error) {
    throw error;
  }
  const row = Array.isArray(rows) && rows.length > 0 ? rows[0] : null;
  if (!row) {
    return { found: false, status: null };
  }
  return {
    found: true,
    requestId: row.request_id,
    status: row.status,
    completedAt: row.completed_at || null,
  };
}

module.exports = {
  TOKEN_TTL_MS,
  hashToken,
  initiateExternalDeletion,
  confirmExternalDeletion,
  getExternalDeletionStatus,
};
