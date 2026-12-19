/**
 * Controlled Communication Variation Layer (Phase 2 — Milestone 5)
 *
 * Bounded, deterministic phrasing selection over approved templates.
 * Rules:
 * - Same inputs + context ALWAYS select the exact same template.
 * - Never alters diagnosis, certainty, findingId, prioritization, repair, historyState, or retestSkillId.
 * - Never communicates PROBABLE or INCONCLUSIVE findings as confirmed.
 * - Never invents causes, learner intentions, or unsupported explanations.
 */

export const APPROVED_TEMPLATE_FAMILIES = Object.freeze({
  CORRECT: Object.freeze([
    "That's correct!",
    "Well done — your answer is correct.",
    "Spot on! Your response matches the expected method.",
  ]),
  CONFIRMED_FORMULA_ARITHMETIC: Object.freeze([
    "Your formula is correct, but the calculation is incorrect.",
    "You selected the right formula. The error occurs in the arithmetic.",
    "The formula is valid; let's correct the calculation.",
  ]),
  CONFIRMED_UNIT_ONLY: Object.freeze([
    "Your numerical calculation is correct, but the required unit is missing or mismatched.",
    "Check the unit: your number is on track, but it needs the right unit.",
    "The calculation itself is valid; let's align the unit to match the question.",
  ]),
  CONFIRMED_PROCEDURAL_STEP: Object.freeze([
    "Your initial setup is good, but a step went wrong.",
    "You started on the right track; one step needs correction.",
    "The opening steps are valid, though the working diverges later.",
  ]),
  CONFIRMED_MISCONCEPTION: Object.freeze([
    "Let's fix a key concept here.",
    "There is a conceptual gap to address in this step.",
    "Let's clarify the underlying rule before trying again.",
  ]),
  CONFIRMED_INCOMPLETE: Object.freeze([
    "You're on the right track, but your answer is incomplete.",
    "Part of your response is solid, though a required element is missing.",
    "Good start — let's add the missing part to complete the answer.",
  ]),
  PROBABLE_OR_INCONCLUSIVE: Object.freeze([
    "Not quite — without written steps I can't confirm which step diverged.",
    "Your answer differs from the expected result, though there isn't enough working shown to pinpoint the exact step.",
  ]),
  UNSUPPORTED: Object.freeze([
    "This response format cannot be automatically evaluated.",
  ]),
});

function deterministicHash(seedStr = "") {
  let h = 2166136261;
  const s = String(seedStr || "");
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function selectControlledVariant(familyKey, { seed = "", variantIndex = null } = {}) {
  const list = APPROVED_TEMPLATE_FAMILIES[familyKey];
  if (!Array.isArray(list) || list.length === 0) return null;
  if (Number.isInteger(variantIndex) && variantIndex >= 0) {
    return list[variantIndex % list.length];
  }
  const idx = deterministicHash(seed) % list.length;
  return list[idx];
}

export function selectControlledAssessmentStatement({
  status,
  category = "",
  hasValidSteps = false,
  hasFormulaDemonstrated = false,
  isArithmeticError = false,
  isUnitOnly = false,
  isUnsupported = false,
  seed = "",
  variantIndex = null,
} = {}) {
  if (isUnsupported) {
    return selectControlledVariant("UNSUPPORTED", { seed, variantIndex });
  }
  if (status === "CORRECT") {
    return selectControlledVariant("CORRECT", { seed, variantIndex });
  }
  if (status === "INCONCLUSIVE" || status === "PROBABLE") {
    return selectControlledVariant("PROBABLE_OR_INCONCLUSIVE", { seed, variantIndex });
  }
  if (isUnitOnly) {
    return selectControlledVariant("CONFIRMED_UNIT_ONLY", { seed, variantIndex });
  }
  if (hasFormulaDemonstrated && isArithmeticError) {
    return selectControlledVariant("CONFIRMED_FORMULA_ARITHMETIC", { seed, variantIndex });
  }
  if (category === "incomplete_answer") {
    return selectControlledVariant("CONFIRMED_INCOMPLETE", { seed, variantIndex });
  }
  if (category === "misconception") {
    return selectControlledVariant("CONFIRMED_MISCONCEPTION", { seed, variantIndex });
  }
  if (hasValidSteps) {
    return selectControlledVariant("CONFIRMED_PROCEDURAL_STEP", { seed, variantIndex });
  }
  return selectControlledVariant("CONFIRMED_PROCEDURAL_STEP", { seed, variantIndex });
}
