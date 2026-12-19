/**
 * Deterministic Learner-History Context Analyzer (Phase 2 — Milestone 4)
 *
 * Classifies a learner's current diagnosed error in the context of their
 * verified, user-scoped, submission-deduplicated history:
 *   - first_occurrence
 *   - recurring_confirmed_error
 *   - previously_repaired
 *   - reappearing_after_repair
 *   - different_error_same_skill
 *
 * Rules:
 * - History provides context only; it NEVER overrides current diagnostic evidence.
 * - Only CONFIRMED (DIAGNOSED) historical records count as confirmed occurrences.
 * - PROBABLE / INCONCLUSIVE records never become CONFIRMED through repetition.
 * - Matches by (skillId, errorPattern), not broad skill or topic error count.
 * - Deduplicates offline/retried records by submission_id and scopes strictly by userId.
 */

export const HISTORY_STATES = Object.freeze({
  FIRST_OCCURRENCE: "first_occurrence",
  RECURRING_CONFIRMED_ERROR: "recurring_confirmed_error",
  PREVIOUSLY_REPAIRED: "previously_repaired",
  REAPPEARING_AFTER_REPAIR: "reappearing_after_repair",
  DIFFERENT_ERROR_SAME_SKILL: "different_error_same_skill",
  UNCERTAIN_HISTORY: "uncertain_history",
});

function normalizeErrorPattern(raw = "") {
  const t = String(raw || "").trim().toLowerCase();
  if (!t) return "unknown";
  if (/unit|required_unit/.test(t)) return "unit_alignment";
  if (/formula|operation_selection|rate_operation_inversion/.test(t)) return "formula_selection";
  if (/bodmas|order_of_operations|addition_before_multiplication|multiplication_before_addition|left_to_right|precedence/.test(t)) return "bodmas_order";
  if (/arithmetic|calculation_slip|addition_slip|multiplication_slip/.test(t)) return "arithmetic_slip";
  if (/sign|transposition/.test(t)) return "sign_error";
  if (/substitution/.test(t)) return "substitution";
  if (/fraction.*denominator|added_numerators_and_denominators/.test(t)) return "fraction_denominator_addition";
  return t;
}

function isRecordConfirmed(rec) {
  const state = String(
    rec?.certainty ||
      rec?.diagnosis?.state ||
      rec?.diagnosis_state ||
      (rec?.status === "FIXED" || rec?.status === "PROVISIONALLY_FIXED" || rec?.status === "active"
        ? "DIAGNOSED"
        : "")
  ).toUpperCase();
  return state === "CONFIRMED" || state === "DIAGNOSED";
}

function isRecordRepaired(rec) {
  const st = String(rec?.status || "").toUpperCase();
  return (
    st === "FIXED" ||
    st === "PROVISIONALLY_FIXED" ||
    st === "REPAIRED" ||
    Boolean(rec?.repaired === true || rec?.verification_result?.isPassed)
  );
}

export function analyzeLearnerHistory({
  userId = null,
  currentSubmissionId = null,
  skillId = null,
  errorType = null,
  currentCertainty = "CONFIRMED",
  isCorrect = false,
  historyRecords = [],
} = {}) {
  const currentPattern = normalizeErrorPattern(errorType);
  const normCertainty = String(currentCertainty || "").toUpperCase();

  // Deduplicate by submission_id and enforce user isolation
  const seenSubIds = new Set();
  const scoped = [];
  for (const rec of Array.isArray(historyRecords) ? historyRecords : []) {
    if (!rec || typeof rec !== "object") continue;
    if (userId && rec.user_id && rec.user_id !== userId) continue;

    const subId = rec.submission_id || rec.last_submission_id || null;
    if (currentSubmissionId && subId && subId === currentSubmissionId) continue;
    if (subId) {
      if (seenSubIds.has(subId)) continue;
      seenSubIds.add(subId);
    }
    scoped.push(rec);
  }

  // Filter to same skill
  const sameSkillRecords = skillId
    ? scoped.filter((r) => (r.skill_id || r.skillId) === skillId)
    : [];

  const confirmedSameSkill = sameSkillRecords.filter(isRecordConfirmed);
  const samePatternConfirmed = confirmedSameSkill.filter((r) => {
    const recErr =
      r.errorPattern ||
      r.errorType ||
      r.diagnosis?.diagnosis?.brokenAt ||
      r.diagnosis_category ||
      "";
    return normalizeErrorPattern(recErr) === currentPattern;
  });
  const otherPatternConfirmed = confirmedSameSkill.filter((r) => {
    const recErr =
      r.errorPattern ||
      r.errorType ||
      r.diagnosis?.diagnosis?.brokenAt ||
      r.diagnosis_category ||
      "";
    const pat = normalizeErrorPattern(recErr);
    return pat !== "unknown" && pat !== currentPattern;
  });

  const repairedSamePattern = samePatternConfirmed.filter(isRecordRepaired);
  const activeSamePattern = samePatternConfirmed.filter((r) => !isRecordRepaired(r));

  // If current submission is correct, check if this skill/pattern was previously repaired
  if (isCorrect) {
    const anyRepairedOnSkill = confirmedSameSkill.some(isRecordRepaired);
    return {
      historyState: anyRepairedOnSkill
        ? HISTORY_STATES.PREVIOUSLY_REPAIRED
        : HISTORY_STATES.FIRST_OCCURRENCE,
      skillId,
      errorPattern: currentPattern,
      priorConfirmedCount: confirmedSameSkill.length,
      priorSamePatternCount: samePatternConfirmed.length,
      priorRepairedCount: confirmedSameSkill.filter(isRecordRepaired).length,
      isRecurringPattern: false,
      contextNote: anyRepairedOnSkill
        ? "Confirmed improvement on a previously repaired skill."
        : null,
    };
  }

  // Current error is PROBABLE or INCONCLUSIVE -> history cannot promote it
  if (normCertainty !== "CONFIRMED" && normCertainty !== "DIAGNOSED") {
    return {
      historyState: HISTORY_STATES.UNCERTAIN_HISTORY,
      skillId,
      errorPattern: currentPattern,
      priorConfirmedCount: confirmedSameSkill.length,
      priorSamePatternCount: samePatternConfirmed.length,
      priorRepairedCount: repairedSamePattern.length,
      isRecurringPattern: false,
      contextNote: null,
    };
  }

  if (repairedSamePattern.length > 0) {
    return {
      historyState: HISTORY_STATES.REAPPEARING_AFTER_REPAIR,
      skillId,
      errorPattern: currentPattern,
      priorConfirmedCount: confirmedSameSkill.length,
      priorSamePatternCount: samePatternConfirmed.length,
      priorRepairedCount: repairedSamePattern.length,
      isRecurringPattern: true,
      contextNote:
        "This error pattern was previously repaired and has reappeared here; a deeper check is recommended.",
    };
  }

  if (activeSamePattern.length > 0) {
    return {
      historyState: HISTORY_STATES.RECURRING_CONFIRMED_ERROR,
      skillId,
      errorPattern: currentPattern,
      priorConfirmedCount: confirmedSameSkill.length,
      priorSamePatternCount: samePatternConfirmed.length,
      priorRepairedCount: 0,
      isRecurringPattern: true,
      contextNote: `This specific error pattern has been confirmed ${activeSamePattern.length + 1} times on this skill.`,
    };
  }

  if (otherPatternConfirmed.length > 0) {
    return {
      historyState: HISTORY_STATES.DIFFERENT_ERROR_SAME_SKILL,
      skillId,
      errorPattern: currentPattern,
      priorConfirmedCount: confirmedSameSkill.length,
      priorSamePatternCount: 0,
      priorRepairedCount: confirmedSameSkill.filter(isRecordRepaired).length,
      isRecurringPattern: false,
      contextNote:
        "Earlier difficulties on this skill involved a different error; this is a new error pattern.",
    };
  }

  return {
    historyState: HISTORY_STATES.FIRST_OCCURRENCE,
    skillId,
    errorPattern: currentPattern,
    priorConfirmedCount: 0,
    priorSamePatternCount: 0,
    priorRepairedCount: 0,
    isRecurringPattern: false,
    contextNote: null,
  };
}
