/**
 * Minimal Intervention Planner (Phase 2 — Milestone 2)
 *
 * Selects the smallest justified instructional intervention based on
 * Diagnosis + Evaluation + UnderstandingProfile.
 *
 * Enforces:
 * - Rule 1: Never rewrites or replaces the diagnosed error.
 * - Rule 3: Minimal intervention still requires independent retest verification.
 * - Rule 4: Preserves Diagnosed Skill === Repair Skill === Retest Skill.
 * - Rule 5: Unresolved/inconclusive diagnoses never become confirmed interventions.
 */

export const MINIMAL_INTERVENTION_LEVELS = Object.freeze({
  AFFIRMATION_NO_REPAIR: "affirmation_no_repair",
  ARITHMETIC_CORRECTION: "arithmetic_correction",
  UNIT_ALIGNMENT: "unit_alignment",
  FORMULA_SELECTION: "formula_selection",
  SUBSTITUTION_CORRECTION: "substitution_correction",
  PROCEDURAL_STEP_REPAIR: "procedural_step_repair",
  TERMINOLOGY_REINFORCEMENT: "terminology_reinforcement",
  PREREQUISITE_REPAIR: "prerequisite_repair",
  CONCEPTUAL_EXPLANATION: "conceptual_explanation",
  MISSING_REQUIREMENT_PROMPT: "missing_requirement_prompt",
  REQUEST_ADDITIONAL_EVIDENCE: "request_additional_evidence",
  UNSUPPORTED_NO_REPAIR: "unsupported_no_repair",
});

export function planMinimalIntervention({
  diagnosis = null,
  evaluation = null,
  understanding = null,
  repairPlan = null,
  question = {},
} = {}) {
  const diagnosedSkillId =
    diagnosis?.skill?.id ||
    diagnosis?.diagnosedSkillId ||
    diagnosis?.diagnosis?.smallestSkill ||
    repairPlan?.diagnosedSkillId ||
    question?.skillId ||
    null;

  const demonstratedSkills = (understanding?.demonstratedUnderstanding || []).map((d) => d.skillId);
  const preservedUnderstanding = (understanding?.demonstratedUnderstanding || []).map((d) => d.label);

  const isCorrect = Boolean(evaluation?.isCorrect);
  const isUnsupported = evaluation?.evaluationState === "unsupported_evaluation";
  const diagState = diagnosis?.state || null;
  const category = diagnosis?.diagnosis?.category || "";
  const brokenAt = diagnosis?.diagnosis?.brokenAt || "";
  const missingReqs = Array.isArray(evaluation?.missingRequirements)
    ? evaluation.missingRequirements
    : [];

  // 1. Unsupported evaluation
  if (isUnsupported) {
    return {
      interventionType: MINIMAL_INTERVENTION_LEVELS.UNSUPPORTED_NO_REPAIR,
      diagnosedSkillId,
      repairSkillId: diagnosedSkillId,
      retestSkillId: diagnosedSkillId,
      demonstratedSkills,
      preservedUnderstanding,
      repairObjective: "Evaluation is not supported for this response format.",
      explanationRequired: false,
      fullConceptReteaching: false,
      retestRequired: false,
      certainty: "unsupported",
    };
  }

  // 2. Correct answer + valid working
  if (isCorrect && evaluation?.isWorkCorrect !== false) {
    return {
      interventionType: MINIMAL_INTERVENTION_LEVELS.AFFIRMATION_NO_REPAIR,
      diagnosedSkillId,
      repairSkillId: diagnosedSkillId,
      retestSkillId: diagnosedSkillId,
      demonstratedSkills,
      preservedUnderstanding,
      repairObjective: "No repair required.",
      explanationRequired: false,
      fullConceptReteaching: false,
      retestRequired: false,
      certainty: "confirmed",
    };
  }

  // 3. Inconclusive / Probable (uncertainty survives pipeline — Rule 5)
  if (diagState === "INCONCLUSIVE" || diagState === "PROBABLE") {
    return {
      interventionType: MINIMAL_INTERVENTION_LEVELS.REQUEST_ADDITIONAL_EVIDENCE,
      diagnosedSkillId,
      repairSkillId: diagnosedSkillId,
      retestSkillId: diagnosedSkillId,
      demonstratedSkills,
      preservedUnderstanding,
      repairObjective: "Show step-by-step working so the exact point of breakdown can be verified.",
      explanationRequired: false,
      fullConceptReteaching: false,
      retestRequired: false,
      certainty: diagState === "PROBABLE" ? "probable" : "insufficient_evidence",
    };
  }

  // 4. Unit-only error
  if (
    brokenAt === "unit_mismatch" ||
    missingReqs.includes("required_unit") ||
    missingReqs.includes("unit")
  ) {
    return {
      interventionType: MINIMAL_INTERVENTION_LEVELS.UNIT_ALIGNMENT,
      diagnosedSkillId,
      repairSkillId: diagnosedSkillId,
      retestSkillId: diagnosedSkillId,
      demonstratedSkills,
      preservedUnderstanding,
      repairObjective: "Correct the resulting unit without reteaching the whole concept.",
      explanationRequired: true,
      fullConceptReteaching: false,
      retestRequired: Boolean(diagnosedSkillId),
      certainty: "confirmed",
    };
  }

  // 5. Missing terminology / explanation concepts while calculation/core was right
  if (
    (category === "incomplete_answer" || missingReqs.includes("required_explanation")) &&
    demonstratedSkills.length > 0
  ) {
    return {
      interventionType: MINIMAL_INTERVENTION_LEVELS.TERMINOLOGY_REINFORCEMENT,
      diagnosedSkillId,
      repairSkillId: diagnosedSkillId,
      retestSkillId: diagnosedSkillId,
      demonstratedSkills,
      preservedUnderstanding,
      repairObjective: "Include the missing terminology or concept relationship.",
      explanationRequired: true,
      fullConceptReteaching: false,
      retestRequired: Boolean(diagnosedSkillId),
      certainty: "confirmed",
    };
  }

  // 6. Prerequisite repair (retains retestSkillId === diagnosedSkillId)
  if (repairPlan?.prerequisiteSkillId) {
    return {
      interventionType: MINIMAL_INTERVENTION_LEVELS.PREREQUISITE_REPAIR,
      diagnosedSkillId,
      repairSkillId: diagnosedSkillId,
      prerequisiteSkillId: repairPlan.prerequisiteSkillId,
      retestSkillId: diagnosedSkillId,
      demonstratedSkills,
      preservedUnderstanding,
      repairObjective: `Repair prerequisite (${repairPlan.prerequisiteSkillId}), then retest ${diagnosedSkillId}.`,
      explanationRequired: true,
      fullConceptReteaching: false,
      retestRequired: Boolean(diagnosedSkillId),
      certainty: "confirmed",
    };
  }

  // 7. Formula / Substitution / Arithmetic / Procedural / Conceptual hierarchy
  if (/formula/i.test(brokenAt)) {
    return {
      interventionType: MINIMAL_INTERVENTION_LEVELS.FORMULA_SELECTION,
      diagnosedSkillId,
      repairSkillId: diagnosedSkillId,
      retestSkillId: diagnosedSkillId,
      demonstratedSkills,
      preservedUnderstanding,
      repairObjective: "Select the formula matching the target quantity.",
      explanationRequired: true,
      fullConceptReteaching: false,
      retestRequired: Boolean(diagnosedSkillId),
      certainty: "confirmed",
    };
  }

  if (/substitution/i.test(brokenAt)) {
    return {
      interventionType: MINIMAL_INTERVENTION_LEVELS.SUBSTITUTION_CORRECTION,
      diagnosedSkillId,
      repairSkillId: diagnosedSkillId,
      retestSkillId: diagnosedSkillId,
      demonstratedSkills,
      preservedUnderstanding,
      repairObjective: "Substitute the given quantities into the matching formula variables.",
      explanationRequired: true,
      fullConceptReteaching: false,
      retestRequired: Boolean(diagnosedSkillId),
      certainty: "confirmed",
    };
  }

  if (/arithmetic/i.test(brokenAt) || category === "arithmetic_slip") {
    return {
      interventionType: MINIMAL_INTERVENTION_LEVELS.ARITHMETIC_CORRECTION,
      diagnosedSkillId,
      repairSkillId: diagnosedSkillId,
      retestSkillId: diagnosedSkillId,
      demonstratedSkills,
      preservedUnderstanding,
      repairObjective: "Correct the arithmetic calculation while keeping the valid method.",
      explanationRequired: true,
      fullConceptReteaching: false,
      retestRequired: Boolean(diagnosedSkillId),
      certainty: "confirmed",
    };
  }

  if (
    category === "procedural_error" ||
    category === "sign_error" ||
    evaluation?.firstInvalidActionIndex > 0 ||
    demonstratedSkills.length > 0
  ) {
    return {
      interventionType: MINIMAL_INTERVENTION_LEVELS.PROCEDURAL_STEP_REPAIR,
      diagnosedSkillId,
      repairSkillId: diagnosedSkillId,
      retestSkillId: diagnosedSkillId,
      demonstratedSkills,
      preservedUnderstanding,
      repairObjective: "Repair the specific step where the procedure diverged.",
      explanationRequired: true,
      fullConceptReteaching: false,
      retestRequired: Boolean(diagnosedSkillId),
      certainty: "confirmed",
    };
  }

  if (missingReqs.length > 0 || brokenAt === "UNSIMPLIFIED_FRACTION") {
    return {
      interventionType: MINIMAL_INTERVENTION_LEVELS.MISSING_REQUIREMENT_PROMPT,
      diagnosedSkillId,
      repairSkillId: diagnosedSkillId,
      retestSkillId: diagnosedSkillId,
      demonstratedSkills,
      preservedUnderstanding,
      repairObjective: "Satisfy the missing answer requirement.",
      explanationRequired: true,
      fullConceptReteaching: false,
      retestRequired: Boolean(diagnosedSkillId),
      certainty: "confirmed",
    };
  }

  return {
    interventionType: MINIMAL_INTERVENTION_LEVELS.CONCEPTUAL_EXPLANATION,
    diagnosedSkillId,
    repairSkillId: diagnosedSkillId,
    retestSkillId: diagnosedSkillId,
    demonstratedSkills,
    preservedUnderstanding,
    repairObjective: "Address the diagnosed conceptual misconception.",
    explanationRequired: true,
    fullConceptReteaching: true,
    retestRequired: Boolean(diagnosedSkillId),
    certainty: "confirmed",
  };
}
