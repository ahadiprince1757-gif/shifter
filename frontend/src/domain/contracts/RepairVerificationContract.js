/**
 * Repair Verification Contract (Phase 2C — Hard Skill Identity Invariant)
 *
 * Enforces Tixar's Fundamental Invariant:
 * Diagnosed Skill ≡ Repair Skill ≡ Retest Skill
 *
 * Structured domain error codes:
 * - RETEST_SKILL_MISMATCH: Retest question skill diverges from diagnosed skill
 * - REPAIR_SKILL_MISMATCH: Repair plan skill diverges from diagnosed skill
 * - MISSING_DIAGNOSED_SKILL: Authoritative diagnosed skill ID is missing or generic
 * - MISSING_RETEST_SKILL: Retest question lacks an explicit canonical skill ID
 * - INCONCLUSIVE_DIAGNOSIS_NO_REPAIR: Inconclusive diagnosis cannot produce verified skill repair
 */

export const RETEST_SKILL_MISMATCH = "RETEST_SKILL_MISMATCH";
export const REPAIR_SKILL_MISMATCH = "REPAIR_SKILL_MISMATCH";
export const MISSING_DIAGNOSED_SKILL = "MISSING_DIAGNOSED_SKILL";
export const MISSING_RETEST_SKILL = "MISSING_RETEST_SKILL";
export const INCONCLUSIVE_DIAGNOSIS_NO_REPAIR = "INCONCLUSIVE_DIAGNOSIS_NO_REPAIR";

const INVALID_GENERIC_SKILLS = new Set([
  "",
  "general",
  "unspecified",
  "unspecified-skill",
  "unknown",
  "none",
  "null",
  "undefined",
]);

/**
 * Normalizes representation of an already-explicit skill ID to canonical kebab-case format
 * for comparison only.
 * Contract rule: Canonicalization may normalize representation; it must NEVER create or infer
 * semantic skill identity. Returns "" for missing/null inputs so missing skills NEVER match.
 */
export function canonicalSkillId(skillId) {
  if (!skillId || typeof skillId !== "string") return "";
  return skillId
    .trim()
    .toLowerCase()
    .replace(/[\s_./\\|:]+/g, "-")
    .replace(/[^a-z0-9-]/g, "")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
}

export function isValidCanonicalSkillId(skillId) {
  const norm = canonicalSkillId(skillId);
  return Boolean(norm) && !INVALID_GENERIC_SKILLS.has(norm);
}

function makeContractError(code, message, details = {}) {
  const error = new Error(`[${code}] ${message}`);
  error.code = code;
  Object.assign(error, details);
  return error;
}

/**
 * Extracts explicit canonical skill ID from a question object.
 * NEVER falls back to broad topic display names or synthesized guesses.
 */
export function extractExplicitQuestionSkillId(question) {
  if (!question || typeof question !== "object") return "";
  const raw =
    question.skillId ||
    question.skill_id ||
    question.skillContract?.skillId ||
    question.semanticSkill?.skillId ||
    "";
  return isValidCanonicalSkillId(raw) ? canonicalSkillId(raw) : "";
}

/**
 * Validates that:
 * 1. The diagnosis is not INCONCLUSIVE.
 * 2. The diagnosed skill ID exists and is non-generic.
 * 3. If a separate repairSkillId/skillId is present on repairPlan, it matches diagnosedSkillId.
 * 4. The retest question carries an explicit canonical skill ID matching diagnosedSkillId.
 *
 * @returns {boolean} true if valid
 * @throws {Error} Structured domain error on any invariant violation
 */
export function validateRetestSkill(retestQuestion, repairPlan, originalDiagnosis = null) {
  if (!repairPlan || typeof repairPlan !== "object") {
    throw makeContractError(MISSING_DIAGNOSED_SKILL, "repairPlan is required");
  }

  // 1. Block inconclusive diagnoses from verified skill-specific repair
  const diagState =
    originalDiagnosis?.state ||
    repairPlan.diagnosisState ||
    repairPlan.diagnosisObj?.state ||
    (typeof repairPlan.diagnosis === "object" ? repairPlan.diagnosis?.state : null);

  if (diagState === "INCONCLUSIVE") {
    throw makeContractError(
      INCONCLUSIVE_DIAGNOSIS_NO_REPAIR,
      "An INCONCLUSIVE diagnosis cannot be used for skill-specific repair verification."
    );
  }

  // 2. Authoritative diagnosed skill ID (no silent synthesis!)
  const rawDiagnosed =
    originalDiagnosis?.skill?.id ||
    repairPlan.diagnosedSkillId ||
    repairPlan.skillId ||
    repairPlan.semanticSkill?.skillId ||
    "";

  if (!isValidCanonicalSkillId(rawDiagnosed)) {
    throw makeContractError(
      MISSING_DIAGNOSED_SKILL,
      `Authoritative diagnosed skill ID is missing or generic ('${rawDiagnosed || "empty"}').`
    );
  }
  const diagnosedSkill = canonicalSkillId(rawDiagnosed);

  // 3. Verify Repair Skill === Diagnosed Skill across all populated skill fields on repairPlan
  const planSkillCandidates = [
    repairPlan.repairSkillId,
    repairPlan.skillId,
    repairPlan.diagnosedSkillId,
    repairPlan.semanticSkill?.skillId,
  ].filter((s) => s !== undefined && s !== null && String(s).trim() !== "");

  for (const rawRepairSkill of planSkillCandidates) {
    if (!isValidCanonicalSkillId(rawRepairSkill)) {
      throw makeContractError(
        REPAIR_SKILL_MISMATCH,
        `Repair skill ID '${rawRepairSkill}' is invalid for diagnosed skill '${diagnosedSkill}'.`,
        { diagnosedSkill, repairSkill: rawRepairSkill }
      );
    }
    const repairSkill = canonicalSkillId(rawRepairSkill);
    if (repairSkill !== diagnosedSkill) {
      throw makeContractError(
        REPAIR_SKILL_MISMATCH,
        `Repair skill '${repairSkill}' does not match diagnosed skill '${diagnosedSkill}'`,
        { diagnosedSkill, repairSkill }
      );
    }
  }

  // 4. Verify Retest Skill === Diagnosed Skill (explicit skill ID required, no topic fallback!)
  const retestSkill = extractExplicitQuestionSkillId(retestQuestion);
  if (!retestSkill) {
    throw makeContractError(
      MISSING_RETEST_SKILL,
      `Retest question is missing an explicit canonical skillId (expected '${diagnosedSkill}').`,
      { diagnosedSkill, retestSkill: null }
    );
  }

  if (diagnosedSkill !== retestSkill) {
    throw makeContractError(
      RETEST_SKILL_MISMATCH,
      `Retest question skill '${retestSkill}' does not match diagnosed skill '${diagnosedSkill}'`,
      { diagnosedSkill, retestSkill }
    );
  }

  return true;
}

export function createRepairVerification({
  repairPlan,
  retestQuestion,
  originalDiagnosis = null,
  isPassed = false,
  studentAnswer = "",
  retestSubmissionId = null,
  timestamp = null,
  evidenceContext = null,
}) {
  validateRetestSkill(retestQuestion, repairPlan, originalDiagnosis);

  const diagnosedSkill = canonicalSkillId(
    originalDiagnosis?.skill?.id ||
      repairPlan.diagnosedSkillId ||
      repairPlan.skillId ||
      repairPlan.semanticSkill?.skillId
  );

  return Object.freeze({
    diagnosedSkillId: diagnosedSkill,
    repairSkillId: diagnosedSkill,
    retestSkillId: extractExplicitQuestionSkillId(retestQuestion),
    repairQuestionId: repairPlan.originalQuestion?.id ?? null,
    retestQuestionId: retestQuestion?.id ?? retestQuestion?.qIdx ?? null,
    retestSubmissionId: retestSubmissionId || null,
    isPassed: Boolean(isPassed),
    studentAnswer: String(studentAnswer || ""),
    verifiedAt: timestamp || new Date().toISOString(),
    evidenceContext: evidenceContext && typeof evidenceContext === "object"
      ? Object.freeze({
          isOriginal: Boolean(evidenceContext.isOriginal),
          isCorrection: Boolean(evidenceContext.isCorrection),
          wasAssisted: Boolean(evidenceContext.wasAssisted),
          assistanceLevel: evidenceContext.assistanceLevel ?? null,
        })
      : Object.freeze({
          isOriginal: false,
          isCorrection: false,
          wasAssisted: false,
          assistanceLevel: null,
        }),
  });
}
