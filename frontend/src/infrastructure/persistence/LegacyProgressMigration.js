/**
 * Legacy TixarProgressDB -> ShifterLocalDB_v2.user_progress Resumable Migration (Phase 5 / 3D-5)
 *
 * Non-destructively copies mastered topic keys from legacy `TixarProgressDB.mastered`
 * into `ShifterLocalDB_v2.user_progress` for a verified `userId`, leaving
 * `TixarProgressDB` intact as a read-only fallback until post-soak retirement.
 */

import { buildTopicKey } from "./topicKey.js";

export async function migrateLegacyProgressForUser({
  legacyDb,
  targetDb,
  userId,
}) {
  if (!legacyDb?.mastered || !targetDb?.user_progress || !userId || userId === "anonymous") {
    return { migrated: 0, skipped: 0, verified: false };
  }

  const legacyRows = await legacyDb.mastered.toArray().catch(() => []);
  const userRows = legacyRows.filter((r) => r && r.userId === userId && r.topicKey);

  let migrated = 0;
  let skipped = 0;
  const nowIso = new Date().toISOString();

  for (const row of userRows) {
    const parts = String(row.topicKey).split("|");
    const topicKey =
      parts.length >= 3
        ? buildTopicKey(parts[0], parts[1], parts.slice(2).join("|"))
        : String(row.topicKey);
    const id = `${userId}_${topicKey}`;

    const existing = await targetDb.user_progress.get(id).catch(() => null);
    if (existing?.mastered) {
      skipped++;
      continue;
    }

    await targetDb.user_progress.put({
      id,
      user_id: userId,
      topic_id: parts.slice(2).join("|") || topicKey,
      topic_key: topicKey,
      subject_id: parts[0] || null,
      chapter_id: parts[1] || null,
      completed: true,
      mastered: true,
      mastery_score: existing?.mastery_score ?? 100,
      sync_status: existing?.sync_status || "MIGRATED_LEGACY",
      updated_at: nowIso,
    });
    migrated++;
  }

  // Verify every userRow now exists in targetDb.user_progress
  let verified = true;
  for (const row of userRows) {
    const parts = String(row.topicKey).split("|");
    const topicKey =
      parts.length >= 3
        ? buildTopicKey(parts[0], parts[1], parts.slice(2).join("|"))
        : String(row.topicKey);
    const check = await targetDb.user_progress.get(`${userId}_${topicKey}`).catch(() => null);
    if (!check) {
      verified = false;
      break;
    }
  }

  return { migrated, skipped, verified, totalLegacy: userRows.length };
}
