/**
 * Server-Authoritative Mastery Service (Phase 4)
 *
 * Derives `public.progress` (`completed`, `mastered`, `mastery_score`, `score`)
 * strictly from server-verified `question_attempts` and `user_mistakes`.
 * Client-supplied `mastered: true` or `score: 100` are NEVER trusted.
 */

const { AUTHORITY_STATUS } = require("../contracts/authorityContract");

function toNumericOrNull(val) {
  if (typeof val === "number" && Number.isFinite(val)) return Math.trunc(val);
  if (typeof val === "string" && /^\d+$/.test(val.trim())) return parseInt(val.trim(), 10);
  return null;
}

/**
 * Computes deterministic mastery state from verified attempts & mistakes.
 */
function computeMasteryFromEvidence({ attempts = [], mistakes = [] }) {
  const verifiedAttempts = Array.isArray(attempts) ? attempts : [];
  const topicMistakes = Array.isArray(mistakes) ? mistakes : [];

  const totalAttempts = verifiedAttempts.length;
  const passingAttempts = verifiedAttempts.filter((a) => a.is_correct === true).length;
  const activeMistakes = topicMistakes.filter((m) => m.status === "active").length;

  const avgScore =
    totalAttempts > 0
      ? Math.round(
          verifiedAttempts.reduce(
            (sum, a) => sum + (typeof a.score === "number" ? a.score : a.is_correct ? 100 : 0),
            0
          ) / totalAttempts
        )
      : 0;

  const completed = totalAttempts >= 1;
  const mastered =
    totalAttempts >= 2 &&
    passingAttempts >= 2 &&
    avgScore >= 80 &&
    activeMistakes === 0;

  return {
    completed,
    mastered,
    mastery_score: avgScore,
    score: avgScore,
    confidence_level: mastered ? "high" : avgScore >= 50 ? "medium" : "low",
    verified_attempts_count: totalAttempts,
    passing_attempts_count: passingAttempts,
    active_mistakes_count: activeMistakes,
    authority_status: AUTHORITY_STATUS.SERVER_VERIFIED,
  };
}

/**
 * Queries Supabase for verified `question_attempts` + `user_mistakes` on a topic,
 * derives mastery, and upserts `public.progress`.
 */
async function deriveAndPersistTopicMastery({
  supabase,
  userId,
  topicKey = null,
  topicId = null,
  subjectId = null,
  chapterKey = null,
  topicTitle = "",
}) {
  if (!supabase || !userId || (!topicKey && !topicId)) {
    return null;
  }

  let attemptsQuery = supabase
    .from("question_attempts")
    .select("id, is_correct, score, attempted_at, topic_key, topic_id")
    .eq("user_id", userId);
  attemptsQuery = topicKey
    ? attemptsQuery.eq("topic_key", topicKey)
    : attemptsQuery.eq("topic_id", toNumericOrNull(topicId));

  const { data: attemptsData, error: attemptsErr } = await attemptsQuery;
  if (attemptsErr) {
    throw new Error(attemptsErr.message || "Failed to load verified attempts for mastery");
  }

  let mistakesQuery = supabase
    .from("user_mistakes")
    .select("id, status, topic_key, topic_id")
    .eq("user_id", userId);
  mistakesQuery = topicKey
    ? mistakesQuery.eq("topic_key", topicKey)
    : mistakesQuery.eq("topic_id", toNumericOrNull(topicId));

  const { data: mistakesData, error: mistakesErr } = await mistakesQuery;
  if (mistakesErr) {
    throw new Error(mistakesErr.message || "Failed to load mistakes for mastery");
  }

  const derived = computeMasteryFromEvidence({
    attempts: attemptsData || [],
    mistakes: mistakesData || [],
  });

  const nowIso = new Date().toISOString();
  const row = {
    user_id: userId,
    topic_key: topicKey || null,
    topic_id: toNumericOrNull(topicId),
    subject_id: subjectId || null,
    chapter_key: chapterKey || null,
    topic_title: topicTitle || "",
    completed: derived.completed,
    mastered: derived.mastered,
    mastered_at: derived.mastered ? nowIso : null,
    score: derived.score,
    mastery_score: derived.mastery_score,
    confidence_level: derived.confidence_level,
    last_studied_at: nowIso,
    updated_at: nowIso,
  };

  const onConflict = topicKey ? "user_id,topic_key" : "user_id,topic_id";
  const { error: upsertErr } = await supabase
    .from("progress")
    .upsert(row, { onConflict });

  if (upsertErr) {
    throw new Error(upsertErr.message || "Failed to persist server-derived progress");
  }

  return {
    ...derived,
    topic_key: topicKey || null,
    topic_id: toNumericOrNull(topicId),
  };
}

module.exports = {
  computeMasteryFromEvidence,
  deriveAndPersistTopicMastery,
};
