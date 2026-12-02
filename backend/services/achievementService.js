/**
 * Server-Authoritative Achievement Service (Phase 4)
 *
 * Evaluates and mints `public.achievements` strictly from server-verified
 * `question_attempts`, resolved `user_mistakes`, and server-derived `progress`.
 */

const ACHIEVEMENT_RULES = Object.freeze([
  {
    name: "First Step",
    isEarned: ({ passingAttempts }) => passingAttempts >= 1,
  },
  {
    name: "Sharp Streak",
    isEarned: ({ passingAttempts }) => passingAttempts >= 5,
  },
  {
    name: "Bug Squasher",
    isEarned: ({ resolvedMistakes }) => resolvedMistakes >= 1,
  },
  {
    name: "Topic Master",
    isEarned: ({ masteredTopics }) => masteredTopics >= 1,
  },
]);

async function evaluateAndMintAchievements({ supabase, userId }) {
  if (!supabase || !userId) {
    return { earned: [], newlyMinted: [] };
  }

  const [{ data: attempts }, { data: mistakes }, { data: progress }, { data: existing }] =
    await Promise.all([
      supabase
        .from("question_attempts")
        .select("id, is_correct")
        .eq("user_id", userId),
      supabase
        .from("user_mistakes")
        .select("id, status")
        .eq("user_id", userId),
      supabase
        .from("progress")
        .select("id, mastered")
        .eq("user_id", userId),
      supabase
        .from("achievements")
        .select("id, achievement_name")
        .eq("user_id", userId),
    ]);

  const evidence = {
    passingAttempts: (attempts || []).filter((a) => a.is_correct === true).length,
    resolvedMistakes: (mistakes || []).filter((m) => m.status === "resolved").length,
    masteredTopics: (progress || []).filter((p) => p.mastered === true).length,
  };

  const existingNames = new Set((existing || []).map((a) => a.achievement_name));
  const earned = [];
  const newlyMinted = [];

  for (const rule of ACHIEVEMENT_RULES) {
    if (rule.isEarned(evidence)) {
      earned.push(rule.name);
      if (!existingNames.has(rule.name)) {
        const { error } = await supabase.from("achievements").insert({
          user_id: userId,
          achievement_name: rule.name,
        });
        if (!error) {
          newlyMinted.push(rule.name);
          existingNames.add(rule.name);
        }
      }
    }
  }

  return { earned, newlyMinted, evidence };
}

module.exports = {
  ACHIEVEMENT_RULES,
  evaluateAndMintAchievements,
};
