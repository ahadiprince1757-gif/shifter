import { supabase, getActiveUserId } from "../supabase";

/**
 * Record a historical question attempt.
 *
 * DEPRECATED (Phase 2 Trust Boundary): Direct client inserts into `question_attempts`
 * are disabled because `is_correct` and `score` are server-authoritative.
 * Use `attemptRepo` + `OutboxWorker` -> `POST /api/authority/attempt` instead.
 */
export async function recordQuestionAttempt() {
  console.warn(
    "[attemptService] Direct client question_attempts insert blocked (Phase 2). Use attemptRepo/OutboxWorker."
  );
  return null;
}

/**
 * Fetch recent historical question attempts for a user.
 */
export async function fetchUserAttempts(userId = null, limit = 50) {
  const activeUserId = userId || getActiveUserId();
  if (!activeUserId || !supabase) return [];
  try {
    const { data, error } = await supabase
      .from("question_attempts")
      .select("*")
      .eq("user_id", activeUserId)
      .order("attempted_at", { ascending: false })
      .limit(limit);

    if (error) {
      console.warn("[attemptService] Fetch attempts warning:", error.message);
      return [];
    }
    return data || [];
  } catch (err) {
    console.error("[attemptService] Exception during attempt fetch:", err);
    return [];
  }
}
