/**
 * Limited Offline Provisional Evaluator (Phase 4.3)
 *
 * Provides deterministic, explicitly provisional checks when offline:
 *   correct | incorrect | partially_correct | incomplete | insufficient_evidence | needs_online_evaluation
 *
 * Never emits SERVER_VERIFIED or authoritative mastery.
 */

import { AUTHORITY_STATUS } from "../contracts/AuthorityContract.js";

export const OFFLINE_EVALUATION_STATES = Object.freeze({
  CORRECT: "correct",
  INCORRECT: "incorrect",
  PARTIALLY_CORRECT: "partially_correct",
  INCOMPLETE: "incomplete",
  INSUFFICIENT_EVIDENCE: "insufficient_evidence",
  NEEDS_ONLINE_EVALUATION: "needs_online_evaluation",
});

function normalizeBasic(val) {
  return String(val ?? "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");
}

export function evaluateOfflineProvisional({
  submissionId = null,
  answer = "",
  work = "",
  question = {},
} = {}) {
  const ans = String(answer ?? "").trim();
  const hasWork = Boolean(String(work ?? "").trim());

  if (!ans && !hasWork) {
    return {
      submissionId,
      authority_status: AUTHORITY_STATUS.PROVISIONAL_CLIENT,
      isCorrect: false,
      evaluationState: OFFLINE_EVALUATION_STATES.INCOMPLETE,
      needsOnlineEvaluation: false,
      evidenceSufficient: false,
    };
  }

  // Complex open-ended or multi-step diagnostic prompts defer authoritative evaluation online
  if (question?.subjective === true || (!question?.ans && !question?.answer && !question?.expectedSequence)) {
    return {
      submissionId,
      authority_status: AUTHORITY_STATUS.PROVISIONAL_CLIENT,
      isCorrect: false,
      evaluationState: OFFLINE_EVALUATION_STATES.NEEDS_ONLINE_EVALUATION,
      needsOnlineEvaluation: true,
      evidenceSufficient: false,
    };
  }

  const expected = question?.ans ?? question?.answer ?? question?.correctAnswer ?? "";
  const normAns = normalizeBasic(ans);
  const expectedList = Array.isArray(expected) ? expected : [expected];
  const exactMatch = expectedList.some((e) => normalizeBasic(e) === normAns && normAns.length > 0);

  return {
    submissionId,
    authority_status: AUTHORITY_STATUS.PROVISIONAL_CLIENT,
    isCorrect: exactMatch,
    evaluationState: exactMatch
      ? OFFLINE_EVALUATION_STATES.CORRECT
      : OFFLINE_EVALUATION_STATES.INCORRECT,
    needsOnlineEvaluation: hasWork, // Multi-step working always receives authoritative server review online
    evidenceSufficient: !hasWork,
  };
}
