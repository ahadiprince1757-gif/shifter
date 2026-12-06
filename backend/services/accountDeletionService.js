/**
 * Authoritative Account Deletion Service (Phase 2 + Phase 2A Hardened)
 *
 * Single backend authority for all in-app and external account deletions.
 * Enforces atomic worker leases, lease renewal & ownership checks on every
 * checkpoint, DB + backend write-freeze, completed tombstones, 13-table +
 * view + auth deletion verification, and bounded audit expiry.
 */

const crypto = require("node:crypto");
const logger = require("../logger");
const {
  DELETION_STATES,
  assertValidTransition,
  classifyDeletionError,
  hashUserId,
} = require("./deletionStateMachine");

const LEASE_DURATION_SECONDS = 120;
const AUDIT_RETENTION_DAYS = 90;

const USER_DATA_DELETION_TARGETS = Object.freeze([
  { table: "user_mistakes", column: "user_id" },
  { table: "question_attempts", column: "user_id" },
  { table: "user_notes", column: "user_id" },
  { table: "enrollments", column: "user_id" },
  { table: "progress", column: "user_id" },
  { table: "achievements", column: "user_id" },
  { table: "spaced_reviews", column: "user_id" },
  { table: "learning_events", column: "user_id" },
  { table: "learning_events_backup", column: "user_id" },
  { table: "intelligence_decisions", column: "user_id" },
  { table: "audit_logs", column: "user_id" },
  { table: "telemetry_health_logs", column: "user_id" },
  { table: "profiles", column: "id" },
]);

function addDaysIso(days) {
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
}

function addSecondsIso(seconds) {
  return new Date(Date.now() + seconds * 1000).toISOString();
}

function isMissingTableError(error) {
  const code = String(error?.code || "");
  const msg = String(error?.message || "").toLowerCase();
  return code === "42P01" || msg.includes("does not exist");
}

function isNotFoundAuthError(error) {
  const status = Number(error?.status || 0);
  const msg = String(error?.message || "").toLowerCase();
  return status === 404 || msg.includes("not found") || msg.includes("does not exist");
}

function leaseLostError(message = "Worker lease expired or ownership lost") {
  const err = new Error(message);
  err.status = 409;
  err.code = "WORKER_LEASE_LOST";
  return err;
}

async function fetchDeletionRequestByUserHash(supabase, userIdHash) {
  const { data, error } = await supabase
    .from("account_deletion_requests")
    .select("*")
    .eq("user_id_hash", userIdHash)
    .limit(1);

  if (error) {
    throw error;
  }
  return Array.isArray(data) && data.length > 0 ? data[0] : null;
}

/**
 * Atomically claims (or creates + claims) a deletion request for `workerId`.
 * Uses PostgreSQL `claim_account_deletion_request` RPC when available, with an
 * atomic conditional update fallback for mock/PostgREST environments.
 */
async function claimDeletionRequest(supabase, userIdHash, source, workerId, leaseSeconds = LEASE_DURATION_SECONDS) {
  const candidateRequestId = crypto.randomUUID();

  if (typeof supabase.rpc === "function") {
    const { data, error } = await supabase.rpc("claim_account_deletion_request", {
      p_request_id: candidateRequestId,
      p_user_id_hash: userIdHash,
      p_worker_id: workerId,
      p_source: source,
      p_lease_seconds: leaseSeconds,
    });

    if (!error && Array.isArray(data) && data.length > 0) {
      return { row: data[0], claimAcquired: Boolean(data[0].claim_acquired) };
    }
    if (error && !String(error.message || "").toLowerCase().includes("does not exist")) {
      throw error;
    }
  }

  // Conditional fallback when RPC is unavailable (e.g. unit test mocks)
  const nowIso = new Date().toISOString();
  const leaseIso = addSecondsIso(leaseSeconds);
  let existing = await fetchDeletionRequestByUserHash(supabase, userIdHash);

  if (!existing) {
    assertValidTransition(null, DELETION_STATES.REQUESTED);
    const newRow = {
      request_id: candidateRequestId,
      user_id_hash: userIdHash,
      status: DELETION_STATES.REQUESTED,
      error_code: null,
      requested_at: nowIso,
      updated_at: nowIso,
      completed_at: null,
      expires_at: addDaysIso(AUDIT_RETENTION_DAYS),
      claimed_at: nowIso,
      lease_expires_at: leaseIso,
      claim_owner: workerId,
      completed_steps: [],
      source,
    };
    const { error: insertErr } = await supabase
      .from("account_deletion_requests")
      .insert(newRow);

    if (!insertErr) {
      return { row: newRow, claimAcquired: true };
    }
    existing = await fetchDeletionRequestByUserHash(supabase, userIdHash);
    if (!existing) throw insertErr;
  }

  if (
    existing.status === DELETION_STATES.COMPLETED ||
    existing.status === DELETION_STATES.FAILED_FINAL
  ) {
    return { row: existing, claimAcquired: false };
  }

  const leaseMs = existing.lease_expires_at ? Date.parse(existing.lease_expires_at) : 0;
  const canClaim =
    !existing.claim_owner ||
    existing.claim_owner === workerId ||
    leaseMs <= Date.now();

  if (!canClaim) {
    return { row: existing, claimAcquired: false };
  }

  const { data: updated, error: updateErr } = await supabase
    .from("account_deletion_requests")
    .update({
      claimed_at: nowIso,
      lease_expires_at: leaseIso,
      claim_owner: workerId,
      updated_at: nowIso,
    })
    .eq("request_id", existing.request_id)
    .select();

  if (updateErr) throw updateErr;
  const claimedRow = Array.isArray(updated) && updated.length > 0 ? updated[0] : {
    ...existing,
    claimed_at: nowIso,
    lease_expires_at: leaseIso,
    claim_owner: workerId,
  };
  return { row: claimedRow, claimAcquired: claimedRow.claim_owner === workerId };
}

/**
 * Renews an active worker's lease atomically. Throws WORKER_LEASE_LOST if the
 * worker no longer owns the active, unexpired lease or DB is unavailable.
 */
async function renewWorkerLease(supabase, requestRow, workerId, leaseSeconds = LEASE_DURATION_SECONDS) {
  if (!supabase || !requestRow?.request_id || !workerId) {
    throw leaseLostError();
  }

  if (typeof supabase.rpc === "function") {
    const { data, error } = await supabase.rpc("renew_account_deletion_lease", {
      p_request_id: requestRow.request_id,
      p_worker_id: workerId,
      p_lease_seconds: leaseSeconds,
    });
    if (!error) {
      if (data === true) {
        requestRow.lease_expires_at = addSecondsIso(leaseSeconds);
        return true;
      }
      throw leaseLostError();
    }
    if (!String(error.message || "").toLowerCase().includes("does not exist")) {
      throw error;
    }
  }

  const nowIso = new Date().toISOString();
  const nextLeaseIso = addSecondsIso(leaseSeconds);

  const current = await fetchDeletionRequestByUserHash(supabase, requestRow.user_id_hash);
  const currentLeaseMs = current?.lease_expires_at ? Date.parse(current.lease_expires_at) : 0;
  if (
    !current ||
    current.claim_owner !== workerId ||
    current.status === DELETION_STATES.COMPLETED ||
    current.status === DELETION_STATES.FAILED_FINAL ||
    (current.lease_expires_at && currentLeaseMs <= Date.now())
  ) {
    throw leaseLostError();
  }

  const { error: updErr } = await supabase
    .from("account_deletion_requests")
    .update({ lease_expires_at: nextLeaseIso, updated_at: nowIso })
    .eq("request_id", requestRow.request_id)
    .eq("claim_owner", workerId);

  if (updErr) throw updErr;
  requestRow.lease_expires_at = nextLeaseIso;
  return true;
}

async function transitionOwnedRequestState(supabase, requestRow, workerId, toState, extra = {}) {
  await renewWorkerLease(supabase, requestRow, workerId);
  assertValidTransition(requestRow.status, toState);

  const nowIso = new Date().toISOString();
  const patch = {
    status: toState,
    updated_at: nowIso,
    ...extra,
  };

  const { error } = await supabase
    .from("account_deletion_requests")
    .update(patch)
    .eq("request_id", requestRow.request_id)
    .eq("claim_owner", workerId);

  if (error) {
    throw error;
  }

  Object.assign(requestRow, patch);
  return requestRow;
}

async function recordOwnedCheckpoint(supabase, requestRow, workerId, completedSteps) {
  await renewWorkerLease(supabase, requestRow, workerId);
  const { error } = await supabase
    .from("account_deletion_requests")
    .update({
      completed_steps: Array.from(completedSteps),
      updated_at: new Date().toISOString(),
    })
    .eq("request_id", requestRow.request_id)
    .eq("claim_owner", workerId);

  if (error) throw error;
}

async function activateWriteFreeze(supabase, userId, requestId) {
  const { error } = await supabase.from("account_write_locks").upsert(
    {
      user_id: userId,
      request_id: requestId,
      locked_at: new Date().toISOString(),
      is_completed: false,
      completed_at: null,
    },
    { onConflict: "user_id" }
  );
  if (error) {
    throw error;
  }
}

async function finalizeWriteTombstone(supabase, userId, requestId, completedAt) {
  const { error } = await supabase.from("account_write_locks").upsert(
    {
      user_id: userId,
      request_id: requestId,
      is_completed: true,
      completed_at: completedAt,
    },
    { onConflict: "user_id" }
  );
  if (error) {
    throw error;
  }
}

async function isAccountDeletionLocked(supabase, userId) {
  if (!supabase || !userId) return { locked: false, status: null };

  try {
    const { data: lockRows, error: lockErr } = await supabase
      .from("account_write_locks")
      .select("request_id, is_completed")
      .eq("user_id", userId)
      .limit(1);

    if (!lockErr && Array.isArray(lockRows) && lockRows.length > 0) {
      return {
        locked: true,
        status: lockRows[0].is_completed ? "TOMBSTONE" : "LOCKED",
      };
    }
  } catch {
    // Fall through to deletion request check
  }

  try {
    const reqRow = await fetchDeletionRequestByUserHash(supabase, hashUserId(userId));
    if (
      reqRow &&
      [
        DELETION_STATES.REQUESTED,
        DELETION_STATES.VALIDATING,
        DELETION_STATES.DELETING,
        DELETION_STATES.VERIFYING,
        DELETION_STATES.FAILED_RETRYABLE,
        DELETION_STATES.COMPLETED,
      ].includes(reqRow.status)
    ) {
      return { locked: true, status: reqRow.status };
    }
  } catch {
    // Fail open only if deletion tracking table is absent in legacy mock tests
  }

  return { locked: false, status: null };
}

async function verifyAllUserDataDeleted(supabase, userId) {
  const remaining = [];

  for (const { table, column } of USER_DATA_DELETION_TARGETS) {
    const { data, error } = await supabase
      .from(table)
      .select(column)
      .eq(column, userId)
      .limit(1);

    if (error) {
      if (isMissingTableError(error)) continue;
      throw error;
    }

    if (Array.isArray(data) && data.length > 0) {
      remaining.push(table);
    }
  }

  // Verify `user_review_queue` view no longer exposes records for target user
  const { data: queueRows, error: queueErr } = await supabase
    .from("user_review_queue")
    .select("user_id")
    .eq("user_id", userId)
    .limit(1);
  if (!queueErr && Array.isArray(queueRows) && queueRows.length > 0) {
    remaining.push("user_review_queue");
  } else if (queueErr && !isMissingTableError(queueErr)) {
    throw queueErr;
  }

  // Verify write-lock / tombstone remains in place
  const { data: lockRows, error: lockErr } = await supabase
    .from("account_write_locks")
    .select("user_id")
    .eq("user_id", userId)
    .limit(1);
  if (lockErr) {
    throw lockErr;
  }
  if (!Array.isArray(lockRows) || lockRows.length === 0) {
    remaining.push("account_write_locks_missing");
  }

  if (typeof supabase.auth?.admin?.getUserById === "function") {
    const { data, error } = await supabase.auth.admin.getUserById(userId);
    if (error && !isNotFoundAuthError(error)) {
      throw error;
    }
    if (data?.user) {
      remaining.push("auth.users");
    }
  }

  if (remaining.length > 0) {
    const err = new Error(
      `Deletion verification incomplete: remaining checks failed (${remaining.join(", ")})`
    );
    err.status = 500;
    err.code = "VERIFICATION_INCOMPLETE";
    err.remaining = remaining;
    throw err;
  }
}

async function deleteAuthIdentity(supabase, userId) {
  if (typeof supabase.auth?.admin?.deleteUser !== "function") {
    const err = new Error("Supabase admin.deleteUser is not configured (service_role required)");
    err.status = 500;
    err.code = "ADMIN_AUTH_UNAVAILABLE";
    throw err;
  }

  const { error } = await supabase.auth.admin.deleteUser(userId);
  if (error && !isNotFoundAuthError(error)) {
    throw error;
  }
}

async function executeAccountDeletion({
  supabase,
  userId,
  source = "in_app",
  workerId = crypto.randomUUID(),
  leaseSeconds = LEASE_DURATION_SECONDS,
}) {
  const startedAt = Date.now();

  if (!supabase) {
    const err = new Error("Supabase service client unavailable");
    err.status = 503;
    throw err;
  }
  if (!userId || typeof userId !== "string") {
    const err = new Error("Authenticated userId is required");
    err.status = 401;
    err.code = "OWNERSHIP_INVALID";
    throw err;
  }

  const userIdHash = hashUserId(userId);
  const { row: requestRow, claimAcquired } = await claimDeletionRequest(
    supabase,
    userIdHash,
    source,
    workerId,
    leaseSeconds
  );

  if (requestRow?.status === DELETION_STATES.COMPLETED) {
    return {
      deleted: true,
      alreadyCompleted: true,
      status: DELETION_STATES.COMPLETED,
      requestId: requestRow.request_id,
      deletedAt: requestRow.completed_at || requestRow.updated_at,
    };
  }

  if (requestRow?.status === DELETION_STATES.FAILED_FINAL) {
    const err = new Error("Account deletion previously failed with a non-retryable error");
    err.status = 409;
    err.code = requestRow.error_code || "DELETION_FINAL_FAILURE";
    throw err;
  }

  if (!claimAcquired) {
    const err = new Error("Account deletion is already in progress");
    err.status = 409;
    err.code = "DELETION_IN_PROGRESS";
    throw err;
  }

  const completedSteps = new Set(
    Array.isArray(requestRow.completed_steps) ? requestRow.completed_steps : []
  );

  try {
    if (
      requestRow.status === DELETION_STATES.REQUESTED ||
      requestRow.status === DELETION_STATES.FAILED_RETRYABLE
    ) {
      await transitionOwnedRequestState(supabase, requestRow, workerId, DELETION_STATES.VALIDATING, {
        error_code: null,
      });
    }

    await renewWorkerLease(supabase, requestRow, workerId, leaseSeconds);
    await activateWriteFreeze(supabase, userId, requestRow.request_id);

    if (requestRow.status === DELETION_STATES.VALIDATING) {
      await transitionOwnedRequestState(supabase, requestRow, workerId, DELETION_STATES.DELETING);
    }

    for (const { table, column } of USER_DATA_DELETION_TARGETS) {
      if (completedSteps.has(table)) continue;

      await renewWorkerLease(supabase, requestRow, workerId, leaseSeconds);
      const { error } = await supabase.from(table).delete().eq(column, userId);
      if (error && !isMissingTableError(error)) {
        throw error;
      }

      completedSteps.add(table);
      await recordOwnedCheckpoint(supabase, requestRow, workerId, completedSteps);
    }

    if (!completedSteps.has("auth.users")) {
      await renewWorkerLease(supabase, requestRow, workerId, leaseSeconds);
      await deleteAuthIdentity(supabase, userId);
      completedSteps.add("auth.users");
      await recordOwnedCheckpoint(supabase, requestRow, workerId, completedSteps);
    }

    if (requestRow.status === DELETION_STATES.DELETING) {
      await transitionOwnedRequestState(supabase, requestRow, workerId, DELETION_STATES.VERIFYING);
    }

    await renewWorkerLease(supabase, requestRow, workerId, leaseSeconds);
    await verifyAllUserDataDeleted(supabase, userId);

    const completedAt = new Date().toISOString();
    await finalizeWriteTombstone(supabase, userId, requestRow.request_id, completedAt);
    await transitionOwnedRequestState(supabase, requestRow, workerId, DELETION_STATES.COMPLETED, {
      completed_at: completedAt,
      expires_at: addDaysIso(AUDIT_RETENTION_DAYS),
      claimed_at: null,
      lease_expires_at: null,
      claim_owner: null,
      error_code: null,
    });

    logger.action("ACCOUNT_DELETION_COMPLETE", "success", {
      requestId: requestRow.request_id,
      status: DELETION_STATES.COMPLETED,
      source,
      durationMs: Date.now() - startedAt,
    });

    return {
      deleted: true,
      verified: true,
      status: DELETION_STATES.COMPLETED,
      requestId: requestRow.request_id,
      deletedTables: USER_DATA_DELETION_TARGETS.map((t) => t.table),
      deletedAt: completedAt,
    };
  } catch (err) {
    if (err?.code === "WORKER_LEASE_LOST") {
      logger.warn("ACCOUNT_DELETION_LEASE_LOST", {
        requestId: requestRow?.request_id || null,
        durationMs: Date.now() - startedAt,
      });
      throw err;
    }

    const classified = classifyDeletionError(err);
    try {
      if (
        requestRow &&
        requestRow.status !== DELETION_STATES.COMPLETED &&
        requestRow.status !== DELETION_STATES.FAILED_FINAL
      ) {
        assertValidTransition(requestRow.status, classified.nextState);
        await supabase
          .from("account_deletion_requests")
          .update({
            status: classified.nextState,
            error_code: classified.errorCode,
            claimed_at: null,
            lease_expires_at: null,
            claim_owner: null,
            updated_at: new Date().toISOString(),
          })
          .eq("request_id", requestRow.request_id)
          .eq("claim_owner", workerId);
      }
    } catch {
      // Never overwrite a newer worker's state
    }

    logger.error("ACCOUNT_DELETION_FAILED", err, {
      requestId: requestRow?.request_id || null,
      status: classified.nextState,
      errorCode: classified.errorCode,
      durationMs: Date.now() - startedAt,
    });

    const safeErr = new Error(
      err?.status === 401 || err?.status === 409 || err?.status === 503
        ? err.message
        : "Account deletion could not be verified as complete. You may safely retry."
    );
    safeErr.status = err?.status && err.status < 500 ? err.status : 500;
    safeErr.code = classified.errorCode;
    safeErr.deletionStatus = classified.nextState;
    safeErr.requestId = requestRow?.request_id || null;
    throw safeErr;
  }
}

/**
 * Purges expired deletion-management records past `expires_at`.
 * Never deletes active/retryable requests or completed `account_write_locks` tombstones.
 */
async function purgeExpiredDeletionRecords(supabase) {
  if (!supabase) return { ok: false };
  const nowIso = new Date().toISOString();

  await supabase
    .from("account_deletion_requests")
    .delete()
    .in("status", [DELETION_STATES.COMPLETED, DELETION_STATES.FAILED_FINAL])
    .lt("expires_at", nowIso);

  await supabase
    .from("deleted_accounts_audit")
    .delete()
    .lt("expires_at", nowIso);

  await supabase
    .from("external_deletion_tokens")
    .delete()
    .lt("expires_at", nowIso);

  return { ok: true, checkedAt: nowIso };
}

module.exports = {
  USER_DATA_DELETION_TARGETS,
  LEASE_DURATION_SECONDS,
  AUDIT_RETENTION_DAYS,
  claimDeletionRequest,
  renewWorkerLease,
  executeAccountDeletion,
  isAccountDeletionLocked,
  purgeExpiredDeletionRecords,
  verifyAllUserDataDeleted,
};
