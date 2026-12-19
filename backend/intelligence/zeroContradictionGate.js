/**
 * Zero-Contradiction Validation Gate (Phase 3)
 *
 * Deterministic consistency check at the backend authority boundary before
 * returning authoritative feedback. Ensures evaluation, diagnosis, repair,
 * and feedback DTO never contradict each other.
 */

function validateZeroContradiction({
  submissionId = null,
  evalResult = null,
  diagResult = null,
  feedbackDto = null,
} = {}) {
  const violations = [];

  if (!feedbackDto || typeof feedbackDto !== "object") {
    return { valid: false, violations: ["MISSING_FEEDBACK_DTO"] };
  }

  if (submissionId && feedbackDto.submissionId && feedbackDto.submissionId !== submissionId) {
    violations.push("SUBMISSION_ID_MISMATCH");
  }

  const evalCorrect = Boolean(evalResult?.isCorrect);
  const workingStatus = evalResult?.workingStatus || feedbackDto.workingStatus || "unevaluated";
  const diagStatus = feedbackDto.diagnosis?.status || null;
  const repair = feedbackDto.repair || null;

  // 1. Fully correct answer + non-invalid working must NEVER emit confirmed error or repair
  if (evalCorrect && workingStatus !== "invalid") {
    if (diagStatus === "confirmed") {
      violations.push("CORRECT_ANSWER_MARKED_CONFIRMED_ERROR");
    }
    if (repair && repair.retestRequired === true) {
      violations.push("CORRECT_ANSWER_REQUIRES_REPAIR");
    }
    if (feedbackDto.isCorrect !== true) {
      violations.push("DTO_INCORRECT_ON_CORRECT_EVALUATION");
    }
  }

  // 2. Confirmed diagnosis must have violated requirement or supported error evidence
  if (diagStatus === "confirmed" && !evalCorrect) {
    const reqViolated = Array.isArray(evalResult?.requirementsViolated)
      ? evalResult.requirementsViolated
      : [];
    const missingReqs = Array.isArray(evalResult?.missingRequirements)
      ? evalResult.missingRequirements
      : [];
    const hasEvidence =
      reqViolated.length > 0 ||
      missingReqs.length > 0 ||
      Boolean(diagResult?.diagnosis?.brokenAt) ||
      workingStatus === "invalid";
    if (!hasEvidence) {
      violations.push("CONFIRMED_DIAGNOSIS_WITHOUT_EVIDENCE");
    }
  }

  // 3. Unsupported evaluation must NEVER emit confirmed diagnosis or repair
  if (evalResult?.evaluationState === "unsupported_evaluation") {
    if (diagStatus === "confirmed") {
      violations.push("UNSUPPORTED_EMITTED_CONFIRMED_DIAGNOSIS");
    }
    if (repair && repair.retestRequired === true) {
      violations.push("UNSUPPORTED_EMITTED_REPAIR");
    }
  }

  // 4. Diagnosed Skill === Repair Skill === Retest Skill
  if (
    repair &&
    repair.retestRequired === true &&
    repair.repairSkillId &&
    repair.retestSkillId &&
    repair.repairSkillId !== repair.retestSkillId
  ) {
    violations.push("REPAIR_RETEST_SKILL_MISMATCH");
  }

  if (violations.length === 0) {
    return { valid: true, violations: [], feedbackDto };
  }

  // Safe containment: never pass contradictory confirmed feedback to the client
  const safeDto = {
    ...feedbackDto,
    authorityStatus: "inconclusive",
    integrityBlocked: true,
    integrityViolations: violations,
    diagnosis: {
      ...(feedbackDto.diagnosis || {}),
      status: evalResult?.evaluationState === "unsupported_evaluation" ? "unsupported" : "insufficient_evidence",
      error: null,
    },
    feedback: {
      ...(feedbackDto.feedback || {}),
      message: evalCorrect
        ? "Your answer is correct."
        : "Evaluation could not be verified consistently; please review or retry.",
      counterExample: null,
    },
    repair: null,
  };

  return { valid: false, violations, feedbackDto: safeDto };
}

module.exports = {
  validateZeroContradiction,
};
