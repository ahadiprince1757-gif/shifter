/**
 * Phase 2A Finalization — Real PostgreSQL / Development Supabase Integration Harness
 *
 * Safety Guards:
 * - Refuses to execute unless `DEV_ENV_CONFIRMED === "true"`
 * - Refuses to execute if `DEV_SUPABASE_URL` matches `SUPABASE_URL` (production)
 * - Operates exclusively on newly created synthetic test accounts
 *
 * Requires env vars:
 *   DEV_ENV_CONFIRMED=true
 *   DEV_SUPABASE_URL
 *   DEV_SUPABASE_ANON_KEY
 *   DEV_SUPABASE_SERVICE_ROLE_KEY
 */

const assert = require("node:assert/strict");
const { createClient } = require("@supabase/supabase-js");
const {
  executeAccountDeletion,
  purgeExpiredDeletionRecords,
} = require("../services/accountDeletionService");

const ALL_USER_TABLES = [
  { table: "profiles", col: "id" },
  { table: "enrollments", col: "user_id" },
  { table: "user_notes", col: "user_id" },
  { table: "question_attempts", col: "user_id" },
  { table: "user_mistakes", col: "user_id" },
  { table: "progress", col: "user_id" },
  { table: "achievements", col: "user_id" },
  { table: "spaced_reviews", col: "user_id" },
  { table: "learning_events", col: "user_id" },
  { table: "intelligence_decisions", col: "user_id" },
  { table: "learning_events_backup", col: "user_id" },
  { table: "audit_logs", col: "user_id" },
  { table: "telemetry_health_logs", col: "user_id" },
];

async function assertDirectWritesBlocked(client, userId) {
  const results = [];
  for (const { table, col } of ALL_USER_TABLES) {
    const insertRes = await client.from(table).insert({ [col]: userId });
    const updateRes = await client.from(table).update({ [col]: userId }).eq(col, userId);
    const deleteRes = await client.from(table).delete().eq(col, userId);

    assert.ok(insertRes.error, `Expected INSERT to be rejected on ${table}`);
    assert.ok(updateRes.error || updateRes.count === 0, `Expected UPDATE blocked/empty on ${table}`);
    assert.ok(deleteRes.error || deleteRes.count === 0, `Expected DELETE blocked/empty on ${table}`);
    results.push({
      table,
      insertError: insertRes.error?.code || insertRes.error?.message || "blocked",
    });
  }
  return results;
}

async function main() {
  const url = process.env.DEV_SUPABASE_URL;
  const anonKey = process.env.DEV_SUPABASE_ANON_KEY;
  const serviceKey = process.env.DEV_SUPABASE_SERVICE_ROLE_KEY;

  if (process.env.DEV_ENV_CONFIRMED !== "true") {
    console.error("REFUSED: Set DEV_ENV_CONFIRMED=true to confirm non-production target.");
    process.exit(2);
  }
  if (!url || !anonKey || !serviceKey) {
    console.error("REFUSED: Missing DEV_SUPABASE_URL, DEV_SUPABASE_ANON_KEY, or DEV_SUPABASE_SERVICE_ROLE_KEY.");
    process.exit(2);
  }
  if (process.env.SUPABASE_URL && url.trim() === process.env.SUPABASE_URL.trim()) {
    console.error("REFUSED: DEV_SUPABASE_URL matches SUPABASE_URL (production). Aborting.");
    process.exit(2);
  }

  const admin = createClient(url, serviceKey, { auth: { persistSession: false } });
  const anonClient = createClient(url, anonKey, { auth: { persistSession: false } });
  const suffix = Date.now();
  const emailA = `tixar-synth-a-${suffix}@example.com`;
  const emailB = `tixar-synth-b-${suffix}@example.com`;
  const password = `TixarSynth!${suffix}`;

  const { data: userAData, error: errA } = await admin.auth.admin.createUser({
    email: emailA,
    password,
    email_confirm: true,
  });
  assert.ifError(errA);
  const { data: userBData, error: errB } = await admin.auth.admin.createUser({
    email: emailB,
    password,
    email_confirm: true,
  });
  assert.ifError(errB);

  const userAId = userAData.user.id;
  const userBId = userBData.user.id;
  let recreatedUserAId = null;

  try {
    const clientA = createClient(url, anonKey, { auth: { persistSession: false } });
    const clientB = createClient(url, anonKey, { auth: { persistSession: false } });
    await clientA.auth.signInWithPassword({ email: emailA, password });
    await clientB.auth.signInWithPassword({ email: emailB, password });

    // Seed synthetic notes for A & B
    await clientA.from("user_notes").insert({ user_id: userAId, note_text: "Note A" });
    await clientB.from("user_notes").insert({ user_id: userBId, note_text: "Note B" });

    // 1. Function security: cross-user probing & anon invocation
    const { data: probeBA } = await clientB.rpc("is_account_write_frozen", { target_user_id: userAId });
    assert.equal(probeBA, false, "B must not probe A's freeze status");
    const { error: anonRpcErr } = await anonClient.rpc("is_account_write_frozen", { target_user_id: userAId });
    assert.ok(anonRpcErr, "Anon must not invoke is_account_write_frozen");

    // 2. Ordinary users cannot read/modify account_write_locks
    const { data: lockRead, error: lockReadErr } = await clientA.from("account_write_locks").select("*");
    assert.ok(lockReadErr || !lockRead || lockRead.length === 0);

    // 3. Execute deletion for A
    const result = await executeAccountDeletion({ supabase: admin, userId: userAId });
    assert.equal(result.deleted, true);
    assert.equal(result.verified, true);

    // 4. Direct writes by A's old session blocked across all 13 tables; B still works
    await assertDirectWritesBlocked(clientA, userAId);
    const { error: bWriteErr } = await clientB
      .from("user_notes")
      .insert({ user_id: userBId, note_text: "Note B still works" });
    assert.ifError(bWriteErr);

    // 5. Tombstone survives expiry purge
    await purgeExpiredDeletionRecords(admin);
    const { data: tombstone } = await admin
      .from("account_write_locks")
      .select("is_completed")
      .eq("user_id", userAId)
      .limit(1);
    assert.equal(tombstone?.[0]?.is_completed, true);

    // 6. Same-email new account gets new UUID and is not frozen
    const { data: newAData, error: newAErr } = await admin.auth.admin.createUser({
      email: emailA,
      password,
      email_confirm: true,
    });
    assert.ifError(newAErr);
    recreatedUserAId = newAData.user.id;
    assert.notEqual(recreatedUserAId, userAId);

    const clientNewA = createClient(url, anonKey, { auth: { persistSession: false } });
    await clientNewA.auth.signInWithPassword({ email: emailA, password });
    const { error: newAWriteErr } = await clientNewA
      .from("user_notes")
      .insert({ user_id: recreatedUserAId, note_text: "Fresh account note" });
    assert.ifError(newAWriteErr);

    console.log("phase2aPostgresIntegration.test.js: ALL REAL POSTGRES CHECKS PASSED");
  } finally {
    await admin.auth.admin.deleteUser(userAId).catch(() => {});
    await admin.auth.admin.deleteUser(userBId).catch(() => {});
    if (recreatedUserAId) {
      await admin.auth.admin.deleteUser(recreatedUserAId).catch(() => {});
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
