/**
 * Verify Repair Use Case (Phase 2C — Authoritative Repair Verification)
 *
 * Verifies a student's answer to a targeted retest question.
 * Strictly enforces:
 *   Diagnosed Skill ≡ Repair Skill ≡ Retest Skill
 *
 * Structured errors thrown on violation:
 * - INCONCLUSIVE_DIAGNOSIS_NO_REPAIR
 * - MISSING_DIAGNOSED_SKILL
 * - REPAIR_SKILL_MISMATCH
 * - MISSING_RETEST_SKILL
 * - RETEST_SKILL_MISMATCH
 *
 * Guarantees:
 * - Incorrect retest NEVER resolves the mistake.
 * - Mismatched skill NEVER resolves the mistake (even if answer is correct!).
 * - Duplicate verification is idempotent (no duplicate lifecycle transitions).
 * - Original diagnosis, skill_id, submission_id, and evidence_ids are NEVER overwritten.
 */

import {
  validateRetestSkill,
  createRepairVerification,
  RETEST_SKILL_MISMATCH,
  REPAIR_SKILL_MISMATCH,
  MISSING_DIAGNOSED_SKILL,
  MISSING_RETEST_SKILL,
  INCONCLUSIVE_DIAGNOSIS_NO_REPAIR,
} from "../../domain/contracts/RepairVerificationContract.js";
import { universalEvaluationCoordinator } from "../../domain/evaluation/index.js";
import { mistakeRepo } from "../../infrastructure/repositories/MistakeRepository.js";

export {
  RETEST_SKILL_MISMATCH,
  REPAIR_SKILL_MISMATCH,
  MISSING_DIAGNOSED_SKILL,
  MISSING_RETEST_SKILL,
  INCONCLUSIVE_DIAGNOSIS_NO_REPAIR,
};

export class VerifyRepairUseCase {
  constructor(mistakeRepository = mistakeRepo) {
    this.mistakeRepo = mistakeRepository;
  }

  /**
   * Executes authoritative repair verification on a retest attempt.
   */
  async execute({
    repairPlan,
    retestQuestion,
    originalDiagnosis = null,
    studentAnswer = "",
    userWork = "",
    userId = "anonymous",
    topicId = null,
    originalQuestionIndex = null,
    retestSubmissionId = null,
    transitionMode = "confirmed", // "provisional" | "confirmed"
    evidenceContext = null,
  }) {
    // ── 1. ENFORCE INVARIANT: DIAGNOSED SKILL === REPAIR SKILL === RETEST SKILL ──
    validateRetestSkill(retestQuestion, repairPlan, originalDiagnosis);

    // ── 2. EVALUATE RETEST ANSWER (SINGLE AUTHORITATIVE COORDINATOR) ──
    const evalResult = universalEvaluationCoordinator.evaluate({
      submission: {
        submissionId: retestSubmissionId || null,
        answer: studentAnswer,
        work: userWork,
        subjectId: retestQuestion?.subject || retestQuestion?.subjectId || "general",
      },
      question: retestQuestion,
    });
    const isPassed = Boolean(evalResult?.isCorrect);

    const verification = createRepairVerification({
      repairPlan,
      retestQuestion,
      originalDiagnosis,
      isPassed,
      studentAnswer,
      retestSubmissionId,
      evidenceContext: evidenceContext || {
        isOriginal: false,
        isCorrection: false,
        wasAssisted: false,
        assistanceLevel: null,
      },
    });

    // ── 3. TRANSITION MISTAKE ONLY IF VERIFIED & PASSED (PRESERVING ORIGINAL DIAGNOSIS) ──
    let resolution = { resolved: false, deduplicated: false };

    if (isPassed && topicId !== null && originalQuestionIndex !== null) {
      try {
        resolution = await this.mistakeRepo.resolveMistake({
          userId,
          topicId,
          questionIndex: originalQuestionIndex,
          verification,
          repairQuestionId: verification.repairQuestionId,
          retestQuestionId: verification.retestQuestionId,
          retestSubmissionId,
          transitionMode,
        });
      } catch (repoErr) {
        if (
          repoErr?.code === MISSING_DIAGNOSED_SKILL ||
          repoErr?.code === REPAIR_SKILL_MISMATCH ||
          repoErr?.code === RETEST_SKILL_MISMATCH ||
          repoErr?.code === MISSING_RETEST_SKILL ||
          repoErr?.code === INCONCLUSIVE_DIAGNOSIS_NO_REPAIR
        ) {
          throw repoErr;
        }
        resolution = { resolved: false, deduplicated: false };
      }
    }

    return {
      isPassed,
      evalResult,
      verification,
      resolution,
    };
  }
}

export const verifyRepairUseCase = new VerifyRepairUseCase();
