/**
 * TIXAR REPAIR INTERVENTION SELECTOR
 *
 * Core Law:
 * A repair intervention may NEVER silently change the skill being diagnosed.
 *
 * Semantic Invariant:
 * Diagnosed Skill ≡ Repair Skill ≡ Retest Skill
 * (Unless explicitly declared as PREREQUISITE_REPAIR)
 *
 * Standard:
 * "Does this question provide valid evidence that the diagnosed skill has been repaired?"
 *
 * Intervention Hierarchy:
 * 1. DIRECT_RETEST        (Same rule + same cognitive operation, different surface)
 * 2. SIMPLIFY             (Strip extraneous steps to isolate the failed primitive)
 * 3. CONCEPT_CONTRAST     (Contrast between correct concept and misconception)
 * 4. PROCEDURE_REPAIR     (Step-by-step execution probe)
 * 5. SIGN_REPAIR          (Directional / sign inversion probe)
 * 6. CALCULATION_REPAIR   (Arithmetic / unit conversion check)
 * 7. DETERMINISTIC_PROBE  (Canonical verified bank variant)
 */

import { getVerifiedQuestionWithOptions } from "./mcqVerifier.js";
import { questionMutator } from "./questionMutator.js";
import {
  canonicalSkillId,
  isValidCanonicalSkillId,
  extractExplicitQuestionSkillId,
  REPAIR_SKILL_MISMATCH,
  MISSING_DIAGNOSED_SKILL,
  MISSING_RETEST_SKILL,
  INCONCLUSIVE_DIAGNOSIS_NO_REPAIR,
} from "../domain/contracts/RepairVerificationContract.js";

export const INTERVENTION_TYPES = Object.freeze({
  DIRECT_RETEST: "DIRECT_RETEST",
  SIMPLIFY: "SIMPLIFY",
  CONCEPT_CONTRAST: "CONCEPT_CONTRAST",
  PROCEDURE_REPAIR: "PROCEDURE_REPAIR",
  SIGN_REPAIR: "SIGN_REPAIR",
  CALCULATION_REPAIR: "CALCULATION_REPAIR",
  DETERMINISTIC_PROBE: "DETERMINISTIC_PROBE",
  PREREQUISITE_REPAIR: "PREREQUISITE_REPAIR",
});

/**
 * Extract canonical semantic skill identity from canonical LearningDiagnosis (authoritative)
 * or explicit question.skillId. NEVER fabricates a guessed skillId when absent.
 */
export function extractSkillIdentity(question, { subject, chapter, topic, diagnosis = null } = {}) {
  const subjectId = subject?.id || question?.subject_id || question?.subject || "general";
  const chapterId = chapter?.id || question?.chapter_id || "general";
  const topicId = topic || question?.topic || "general";

  const conceptId =
    question?.concept_tag ||
    question?.conceptId ||
    question?.topic ||
    topicId;

  const rawAuthoritative =
    diagnosis?.skill?.id ||
    diagnosis?.diagnosis?.smallestSkill ||
    question?.skillId ||
    question?.skill_id ||
    question?.skillContract?.skillId ||
    null;

  const skillId = isValidCanonicalSkillId(rawAuthoritative)
    ? canonicalSkillId(rawAuthoritative)
    : null;

  const subskillId =
    question?.subskill_id ||
    question?.subskillId ||
    question?.type ||
    "core";

  return {
    subjectId,
    chapterId,
    topicId,
    conceptId,
    skillId,
    subskillId,
  };
}

/**
 * 1. Create a structured Repair Plan from a failed attempt.
 * Authoritative skill identity comes from LearningDiagnosis.skill.id.
 * Inconclusive diagnoses do NOT produce a verified skill-specific repair plan.
 */
export function createRepairPlan({
  question,
  feedback,
  studentAnswer,
  subject,
  chapter,
  topic,
}) {
  const canonicalDiagnosis =
    feedback?.diagnosis || feedback?.canonicalDiagnosis || feedback?.teacherDiagnosis || null;
  const diagnosisState = canonicalDiagnosis?.state || null;

  const semanticSkill = extractSkillIdentity(question, {
    subject,
    chapter,
    topic,
    diagnosis: canonicalDiagnosis,
  });

  // Classify failure
  const diagnosisType =
    canonicalDiagnosis?.diagnosis?.category ||
    feedback?.analysis?.diagnosis?.type ||
    (typeof feedback?.diagnosis === "object" ? feedback?.diagnosis?.type : null) ||
    classifyFailure(question, studentAnswer, feedback);

  // Determine repair rule and strategy
  const { rule, whatWentWrong, strategy, recommendedIntervention } = determineStrategyAndRule(
    diagnosisType,
    question,
    feedback
  );

  const canVerifyRepair =
    diagnosisState !== "INCONCLUSIVE" && isValidCanonicalSkillId(semanticSkill.skillId);

  return {
    diagnosedSkillId: semanticSkill.skillId,
    repairSkillId: semanticSkill.skillId,
    skillId: semanticSkill.skillId,
    diagnosisState,
    diagnosisObj: canonicalDiagnosis,
    originalSubmissionId: feedback?.submissionId || null,
    canVerifyRepair,
    semanticSkill,
    diagnosis: diagnosisType,
    whatWentWrong,
    rule,
    repairStrategy: strategy,
    recommendedIntervention,
    originalQuestion: question,
    correctAnswer: feedback?.correctAnswer || question?.ans || "",
    solution: feedback?.solution || question?.why || "",
    timestamp: Date.now(),
  };
}

/**
 * 2. Select the repair intervention probe and enforce the semantic invariant.
 */
export function selectRepairIntervention(repairPlan, availableTopicQuestions = []) {
  if (!repairPlan || typeof repairPlan !== "object") {
    const err = new Error(`[${MISSING_DIAGNOSED_SKILL}] repairPlan is required.`);
    err.code = MISSING_DIAGNOSED_SKILL;
    throw err;
  }

  // Block INCONCLUSIVE diagnoses from verified skill-specific repair selection
  const diagState =
    repairPlan.diagnosisState ||
    repairPlan.diagnosisObj?.state ||
    (typeof repairPlan.diagnosis === "object" ? repairPlan.diagnosis?.state : null);

  if (diagState === "INCONCLUSIVE") {
    const err = new Error(
      `[${INCONCLUSIVE_DIAGNOSIS_NO_REPAIR}] Cannot select verified skill repair for an INCONCLUSIVE diagnosis.`
    );
    err.code = INCONCLUSIVE_DIAGNOSIS_NO_REPAIR;
    throw err;
  }

  const { semanticSkill, originalQuestion, recommendedIntervention, repairStrategy } = repairPlan;

  const rawAuthoritative =
    repairPlan.diagnosisObj?.skill?.id ||
    repairPlan.diagnosedSkillId ||
    repairPlan.skillId ||
    semanticSkill?.skillId ||
    null;

  if (!isValidCanonicalSkillId(rawAuthoritative)) {
    const err = new Error(
      `[${MISSING_DIAGNOSED_SKILL}] Repair plan is missing a valid canonical diagnosed skillId ('${rawAuthoritative || "empty"}').`
    );
    err.code = MISSING_DIAGNOSED_SKILL;
    throw err;
  }

  const authoritativeSkillId = canonicalSkillId(rawAuthoritative);

  // Enforce Repair Skill === Diagnosed Skill across all populated repairPlan skill fields
  const planSkills = [
    repairPlan.repairSkillId,
    repairPlan.skillId,
    repairPlan.diagnosedSkillId,
    semanticSkill?.skillId,
  ].filter((s) => s !== undefined && s !== null && String(s).trim() !== "");

  for (const s of planSkills) {
    if (!isValidCanonicalSkillId(s) || canonicalSkillId(s) !== authoritativeSkillId) {
      const err = new Error(
        `[${REPAIR_SKILL_MISMATCH}] Repair skill '${s}' does not match diagnosed skill '${authoritativeSkillId}'.`
      );
      err.code = REPAIR_SKILL_MISMATCH;
      throw err;
    }
  }

  let probe = null;
  let chosenIntervention = recommendedIntervention || INTERVENTION_TYPES.DIRECT_RETEST;

  // ── 1. Search existing verified topic questions for an isomorphic probe ────
  const candidateFromBank = findIsomorphicQuestion(
    originalQuestion,
    { ...semanticSkill, skillId: authoritativeSkillId },
    availableTopicQuestions
  );
  if (candidateFromBank) {
    probe = { ...candidateFromBank };
    chosenIntervention = INTERVENTION_TYPES.DIRECT_RETEST;
  }

  // ── 2. If no bank isomorphic question, apply targeted strategy probe ─────
  if (!probe) {
    switch (chosenIntervention) {
      case INTERVENTION_TYPES.SIMPLIFY:
        probe = buildSimplifiedProbe(originalQuestion, repairPlan);
        break;
      case INTERVENTION_TYPES.CONCEPT_CONTRAST:
        probe = buildConceptContrastProbe(originalQuestion, repairPlan);
        break;
      case INTERVENTION_TYPES.SIGN_REPAIR:
        probe = buildSignRepairProbe(originalQuestion, repairPlan);
        break;
      case INTERVENTION_TYPES.CALCULATION_REPAIR:
        probe = buildCalculationRepairProbe(originalQuestion, repairPlan);
        break;
      case INTERVENTION_TYPES.DIRECT_RETEST:
      default:
        probe = buildDirectRetestProbe(originalQuestion, repairPlan);
        break;
    }
  }

  // Fallback to deterministic mutator only if other strategies produce no valid probe
  if (!probe) {
    const fallbackMutated = questionMutator.mutate(
      originalQuestion,
      { correctAnswer: repairPlan.correctAnswer },
      semanticSkill?.subjectId
    );
    if (fallbackMutated && fallbackMutated.q !== originalQuestion?.q) {
      probe = fallbackMutated;
      chosenIntervention = INTERVENTION_TYPES.DETERMINISTIC_PROBE;
    } else {
      // Clean fallback: same question with verified options
      probe = { ...originalQuestion };
      chosenIntervention = INTERVENTION_TYPES.DIRECT_RETEST;
    }
  }

  // Enforce Verified Question shape
  const verifiedProbe = getVerifiedQuestionWithOptions(probe);

  // Propagate authoritative skillId ONLY if the probe is derived from originalQuestion
  // or already explicitly matches; NEVER silently overwrite a conflicting skillId!
  const existingProbeSkill =
    verifiedProbe?.skillId || verifiedProbe?.skill_id || null;

  if (
    existingProbeSkill &&
    (!isValidCanonicalSkillId(existingProbeSkill) ||
      canonicalSkillId(existingProbeSkill) !== authoritativeSkillId)
  ) {
    const err = new Error(
      `[${REPAIR_SKILL_MISMATCH}] Selected repair probe skill '${existingProbeSkill}' does not match diagnosed skill '${authoritativeSkillId}'.`
    );
    err.code = REPAIR_SKILL_MISMATCH;
    throw err;
  }

  if (!existingProbeSkill && !candidateFromBank) {
    verifiedProbe.skillId = authoritativeSkillId;
  }

  verifiedProbe.semanticSkill = {
    ...(semanticSkill || {}),
    skillId: verifiedProbe.skillId || existingProbeSkill || null,
  };
  verifiedProbe.intervention = chosenIntervention;
  verifiedProbe.repairStrategy = repairStrategy;
  verifiedProbe.is_repair_probe = true;

  // Hard invariant enforcement (blocks instead of only console.warn)
  const invariantCheck = verifySemanticSkillInvariant(repairPlan, verifiedProbe);
  if (!invariantCheck.valid) {
    const code = invariantCheck.code || REPAIR_SKILL_MISMATCH;
    const err = new Error(`[${code}] ${invariantCheck.reason}`);
    err.code = code;
    throw err;
  }

  return {
    probe: verifiedProbe,
    intervention: chosenIntervention,
    repairPlan,
  };
}

/**
 * Verify semantic invariant: diagnosed skill == retest skill.
 */
export function verifySemanticSkillInvariant(repairPlan, probeQuestion) {
  if (repairPlan?.repairStrategy === "PREREQUISITE_REPAIR") {
    return { valid: true, declaredPrerequisite: true };
  }

  const rawPlanSkill =
    repairPlan?.diagnosisObj?.skill?.id ||
    repairPlan?.diagnosedSkillId ||
    repairPlan?.skillId ||
    repairPlan?.semanticSkill?.skillId ||
    "";
  const planSkill = isValidCanonicalSkillId(rawPlanSkill) ? canonicalSkillId(rawPlanSkill) : "";
  const probeSkill = extractExplicitQuestionSkillId(probeQuestion);

  if (!planSkill) {
    return {
      valid: false,
      code: MISSING_DIAGNOSED_SKILL,
      reason: "Repair plan is missing a valid diagnosed skillId.",
    };
  }

  if (!probeSkill) {
    return {
      valid: false,
      code: MISSING_RETEST_SKILL,
      reason: `Probe question is missing an explicit skillId (expected '${planSkill}').`,
    };
  }

  if (planSkill !== probeSkill) {
    return {
      valid: false,
      code: REPAIR_SKILL_MISMATCH,
      reason: `Diagnosed skill (${planSkill}) does not match probe skill (${probeSkill}).`,
    };
  }

  return { valid: true };
}

/* -------------------------------------------------------------------------- */
/* INTERNAL HELPERS                                                           */
/* -------------------------------------------------------------------------- */

function classifyFailure(question, studentAnswer, feedback) {
  const ans = String(studentAnswer || "").trim().toLowerCase();
  const sol = String(feedback?.correctAnswer || question?.ans || "").trim().toLowerCase();

  if (!ans) return "NO_ANSWER";

  // Check sign error
  if (ans === `-${sol}` || `-${ans}` === sol) {
    return "SIGN_ERROR";
  }

  // Check calculation vs conceptual
  const numAns = parseFloat(ans.replace(/[^0-9.-]/g, ""));
  const numSol = parseFloat(sol.replace(/[^0-9.-]/g, ""));
  if (!isNaN(numAns) && !isNaN(numSol)) {
    if (Math.abs(numAns - numSol) / Math.abs(numSol || 1) < 0.25) {
      return "CALCULATION_SLIP";
    }
    return "PROCEDURAL_ERROR";
  }

  return "CONCEPTUAL_GAP";
}

function determineStrategyAndRule(diagnosis, question, feedback) {
  const cleanAns = feedback?.correctAnswer || question?.ans || "";

  switch (diagnosis) {
    case "SIGN_ERROR":
      return {
        whatWentWrong: "The magnitude is right, but the sign/direction was inverted.",
        rule: "Pay close attention to direction and sign rules (e.g. transposing across equals inverts the sign).",
        strategy: "SIGN_REPAIR",
        recommendedIntervention: INTERVENTION_TYPES.SIGN_REPAIR,
      };

    case "CALCULATION_SLIP":
      return {
        whatWentWrong: "The approach was correct, but a calculation or arithmetic error occurred.",
        rule: "Execute each step carefully. Double-check mental arithmetic before submitting.",
        strategy: "CALCULATION_REPAIR",
        recommendedIntervention: INTERVENTION_TYPES.CALCULATION_REPAIR,
      };

    case "PROCEDURAL_ERROR":
      return {
        whatWentWrong: "A step in the standard solving procedure was skipped or applied out of order.",
        rule: question?.why || `Follow the standard procedure step-by-step: correct result is ${cleanAns}.`,
        strategy: "PROCEDURE_REPAIR",
        recommendedIntervention: INTERVENTION_TYPES.PROCEDURE_REPAIR,
      };

    case "DISTRIBUTIVE_FAILURE":
      return {
        whatWentWrong: "The outside factor was not multiplied across all terms inside the parentheses.",
        rule: "a(b + c) = ab + ac. Multiply every term inside by the outer coefficient.",
        strategy: "DISTRIBUTION_REPAIR",
        recommendedIntervention: INTERVENTION_TYPES.DIRECT_RETEST,
      };

    case "CONCEPTUAL_GAP":
    default:
      return {
        whatWentWrong: feedback?.workingNote || "The core concept or principle was misidentified.",
        rule: question?.why || `The correct principle leads to: ${cleanAns}.`,
        strategy: "CONCEPT_REPAIR",
        recommendedIntervention: INTERVENTION_TYPES.DIRECT_RETEST,
      };
  }
}

/**
 * Search available topic questions for an isomorphic question
 * strictly matching the explicit canonical skillId (never broad topic/concept fallback).
 */
function findIsomorphicQuestion(originalQuestion, semanticSkill, questions) {
  if (!Array.isArray(questions) || questions.length <= 1) return null;

  const targetSkillId = isValidCanonicalSkillId(semanticSkill?.skillId)
    ? canonicalSkillId(semanticSkill.skillId)
    : "";
  if (!targetSkillId) return null;

  const originalStem = (originalQuestion?.q || originalQuestion?.stem || "").trim();

  return (
    questions.find((q) => {
      const qStem = (q?.q || q?.stem || "").trim();
      if (qStem === originalStem) return false;

      const candidateSkillId = extractExplicitQuestionSkillId(q);
      return Boolean(candidateSkillId) && candidateSkillId === targetSkillId;
    }) || null
  );
}

/**
 * Build DIRECT_RETEST: Same rule + same cognitive operation, different surface numbers.
 * Example: 3(x + 2) = 15  ──►  2(x + 4) = 14
 */
function buildDirectRetestProbe(originalQuestion, repairPlan) {
  const stem = originalQuestion?.q || originalQuestion?.stem || "";
  const ans = String(originalQuestion?.ans || "");

  // Simple clean linear equation transform
  const linearMatch = stem.match(/(\d+)\s*\(\s*x\s*([+-])\s*(\d+)\s*\)\s*=\s*(\d+)/i);
  if (linearMatch) {
    const [, a, sign, b, c] = linearMatch;
    // New parameters: same structure, clean integers
    const newA = parseInt(a) === 3 ? 2 : 3;
    const newB = 4;
    const newX = 3;
    const newC = newA * (sign === "+" ? newX + newB : newX - newB);

    return {
      ...originalQuestion,
      q: `Solve for x: ${newA}(x ${sign} ${newB}) = ${newC}`,
      stem: `Solve for x: ${newA}(x ${sign} ${newB}) = ${newC}`,
      ans: String(newX),
      why: `${newA}(x ${sign} ${newB}) = ${newC} → x ${sign} ${newB} = ${newC / newA} → x = ${newX}`,
      options: [String(newX), String(newX + 1), String(newX - 1), String(newX + 2)],
    };
  }

  // Fallback: return copy of question with cleared state
  return { ...originalQuestion };
}

function buildSimplifiedProbe(originalQuestion, repairPlan) {
  return buildDirectRetestProbe(originalQuestion, repairPlan);
}

function buildConceptContrastProbe(originalQuestion, repairPlan) {
  return buildDirectRetestProbe(originalQuestion, repairPlan);
}

function buildSignRepairProbe(originalQuestion, repairPlan) {
  return buildDirectRetestProbe(originalQuestion, repairPlan);
}

function buildCalculationRepairProbe(originalQuestion, repairPlan) {
  return buildDirectRetestProbe(originalQuestion, repairPlan);
}
