/**
 * LearningDiagnosis Contract
 *
 * Canonical contract between the universal diagnostic system and the UI.
 * Enforces:
 * - Strict top-level states: CORRECT | DIAGNOSED | INCONCLUSIVE
 * - No Diagnosis Without Evidence (diagnosis.evidenceIds + diagnosis.reason)
 * - Diagnosed Skill === Repair Skill === Retest Skill
 * - Separation of Evidence, Diagnosis, Repair, and Response layers
 */

import {
  AUTHORITY_STATUS,
  createVersionStamp,
  isAuthoritativeStatus,
  normalizeAuthorityStatus,
  validateVersionStamp,
} from "./AuthorityContract.js";

export const LEARNING_DIAGNOSIS_STATES = Object.freeze({
  CORRECT: "CORRECT",
  DIAGNOSED: "DIAGNOSED",
  INCONCLUSIVE: "INCONCLUSIVE",
});

export const DIAGNOSIS_CATEGORIES = Object.freeze({
  // DIAGNOSED subcategories
  MISCONCEPTION: "misconception",
  PROCEDURAL_ERROR: "procedural_error",
  REASONING_ERROR: "reasoning_error",
  INCORRECT_ANSWER: "incorrect_answer",
  INCOMPLETE_ANSWER: "incomplete_answer",
  // INCONCLUSIVE subcategories
  INSUFFICIENT_EVIDENCE: "insufficient_evidence",
  AMBIGUOUS: "ambiguous",
  MALFORMED: "malformed",
});

export function createLearningDiagnosis({
  diagnosisId = null,
  state = LEARNING_DIAGNOSIS_STATES.INCONCLUSIVE,
  subject = "general",
  topic = "general",
  subtopicId = null,
  skill = { id: "general", name: "Core Concept" },
  diagnosedSkillId = null,
  diagnosedSubskillId = null,
  violatedRequirement = null,
  evidenceSufficiency = null,
  diagnosisStatus = null,
  evidence = { studentAnswer: "", working: "", items: [], verified: [], divergent: [], missing: [] },
  diagnosis = {
    category: DIAGNOSIS_CATEGORIES.INSUFFICIENT_EVIDENCE,
    smallestSkill: "general",
    brokenAt: "unverified",
    evidenceIds: [],
    reason: { expected: "", observed: "", evidenceId: null },
    misconception: null,
    confidence: 0.3,
  },
  repair = null,
  retest = null,
  response = {
    whatYouDidRight: [],
    whyYourThinkingBroke: "",
    rightWay: [],
    remember: "",
  },
  stepAnalysis = null,
  expectedAnswer = "",
  authority_status = null,
  authorityStatus = null,
  content_version = null,
  contentVersion = null,
  question_version = null,
  questionVersion = null,
  grader_version = null,
  graderVersion = null,
  diagnostic_engine_version = null,
  diagnosticEngineVersion = null,
  schema_version = null,
  schemaVersion = null,
}) {
  const normalizedState = Object.values(LEARNING_DIAGNOSIS_STATES).includes(state)
    ? state
    : LEARNING_DIAGNOSIS_STATES.INCONCLUSIVE;

  const versionStamp = createVersionStamp({
    content_version: content_version ?? contentVersion,
    question_version: question_version ?? questionVersion,
    grader_version: grader_version ?? graderVersion,
    diagnostic_engine_version: diagnostic_engine_version ?? diagnosticEngineVersion,
    schema_version: schema_version ?? schemaVersion,
  });

  const statusAlias =
    normalizedState === LEARNING_DIAGNOSIS_STATES.CORRECT
      ? "correct"
      : normalizedState === LEARNING_DIAGNOSIS_STATES.DIAGNOSED
      ? "diagnosed"
      : (diagnosis?.category === DIAGNOSIS_CATEGORIES.MALFORMED && !evidence?.studentAnswer && !evidence?.working)
      ? "blank"
      : "inconclusive";

  const correctnessAlias = normalizedState === LEARNING_DIAGNOSIS_STATES.CORRECT ? "correct" : "incorrect";
  const rightWay = Array.isArray(response?.rightWay) ? response.rightWay : [];
  const whyYourThinkingBroke = String(response?.whyYourThinkingBroke || "");

  return {
    diagnosisId: diagnosisId || `diag_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    state: normalizedState,
    diagnosisStatus:
      diagnosisStatus ||
      (normalizedState === LEARNING_DIAGNOSIS_STATES.CORRECT
        ? "no_error"
        : normalizedState === LEARNING_DIAGNOSIS_STATES.DIAGNOSED
        ? (diagnosedSkillId ? "confirmed" : "unresolved_skill")
        : "insufficient_evidence"),
    subject: String(subject || "general"),
    topic: String(topic || "general"),
    subtopicId: subtopicId || null,
    diagnosedSkillId: diagnosedSkillId || null,
    diagnosedSubskillId: diagnosedSubskillId || null,
    violatedRequirement: violatedRequirement || null,
    evidenceSufficiency:
      evidenceSufficiency ||
      (normalizedState === LEARNING_DIAGNOSIS_STATES.INCONCLUSIVE ? "insufficient" : "sufficient"),
    skill: {
      id: skill?.id || "general",
      name: skill?.name || "Core Concept",
    },
    evidence,
    diagnosis,
    repair,
    retest,
    response,

    // Backward-compatible aliases for existing UI, repositories, and tests
    status: statusAlias,
    correctness: correctnessAlias,
    studentAnswer: evidence?.studentAnswer || "",
    userWork: evidence?.working || "",
    errorType: diagnosis?.category || "inconclusive",
    whatYouDid: evidence?.studentAnswer
      ? `You entered "${evidence.studentAnswer}".`
      : "No final answer was provided.",
    whatYouDidRight: Array.isArray(response?.whatYouDidRight) ? response.whatYouDidRight : [],
    whyThisIsWrong: whyYourThinkingBroke ? [whyYourThinkingBroke] : [],
    theRightWay: rightWay,
    remember: String(response?.remember || ""),
    correctAnswer: expectedAnswer || "",
    expected: expectedAnswer ? [expectedAnswer] : [],
    breakPoint: {
      concept: diagnosis?.smallestSkill || skill?.id || "general",
      errorType: diagnosis?.category || "inconclusive",
      brokenAt: diagnosis?.brokenAt || "",
      explanation: whyYourThinkingBroke,
    },
    probe: retest?.probe || null,
    verification: retest?.probe || null,
    stepAnalysis,
    confidence:
      (diagnosis?.confidence ?? 0) >= 0.8
        ? "high"
        : (diagnosis?.confidence ?? 0) >= 0.5
        ? "medium"
        : "low",
    authority_status: normalizeAuthorityStatus(
      authority_status ?? authorityStatus,
      AUTHORITY_STATUS.PROVISIONAL_CLIENT
    ),
    ...versionStamp,
  };
}

export function validateLearningDiagnosis(ld) {
  if (!ld || typeof ld !== "object") {
    throw new Error("[LearningDiagnosis] Must be an object");
  }
  if (!Object.values(LEARNING_DIAGNOSIS_STATES).includes(ld.state)) {
    throw new Error(`[LearningDiagnosis] Invalid state: ${ld.state}`);
  }
  if (ld.authority_status !== undefined && !isAuthoritativeStatus(ld.authority_status)) {
    throw new Error(`[LearningDiagnosis] Invalid authority_status: ${ld.authority_status}`);
  }
  if (ld.authority_status !== undefined || ld.schema_version !== undefined) {
    validateVersionStamp(ld);
  }
  if (ld.state === LEARNING_DIAGNOSIS_STATES.DIAGNOSED) {
    if (!Array.isArray(ld.diagnosis?.evidenceIds) || ld.diagnosis.evidenceIds.length === 0) {
      throw new Error("[LearningDiagnosis] Invariant violation: DIAGNOSED requires traceable diagnosis.evidenceIds");
    }
    if (ld.repair?.skillId && ld.repair.skillId !== ld.diagnosis.smallestSkill) {
      throw new Error("[LearningDiagnosis] Invariant violation: repair.skillId must equal diagnosis.smallestSkill");
    }
    if (ld.retest?.skillId && ld.repair?.skillId && ld.retest.skillId !== ld.repair.skillId) {
      throw new Error("[LearningDiagnosis] Invariant violation: retest.skillId must equal repair.skillId");
    }
  }
  return true;
}
