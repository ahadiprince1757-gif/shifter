/**
 * Submission Entity Contract
 *
 * Models a student's answer submission with explicit lifecycle state.
 * Preserves raw answer and working before any evaluation or diagnosis occurs.
 */

import {
  AUTHORITY_STATUS,
  createVersionStamp,
  isAuthoritativeStatus,
  normalizeAuthorityStatus,
  validateVersionStamp,
} from "./AuthorityContract.js";

export const PROCESSING_STATUS = Object.freeze({
  CAPTURED: "CAPTURED",
  EVALUATING: "EVALUATING",
  EVALUATED: "EVALUATED",
  DIAGNOSING: "DIAGNOSING",
  COMPLETED: "COMPLETED",
  EVALUATION_FAILED: "EVALUATION_FAILED",
  PROCESSING_RETRY_REQUIRED: "PROCESSING_RETRY_REQUIRED",
});

export const EVALUATION_STATUS = Object.freeze({
  PENDING: "PENDING",
  EVALUATED: "EVALUATED",
  EVALUATION_FAILED: "EVALUATION_FAILED",
});

export const DIAGNOSIS_OUTCOME_STATUS = Object.freeze({
  PENDING: "PENDING",
  CORRECT: "CORRECT",
  DIAGNOSED: "DIAGNOSED",
  INCONCLUSIVE: "INCONCLUSIVE",
});

export function generateSubmissionId() {
  const ts = Date.now().toString(36);
  const rand = Math.random().toString(36).substring(2, 8);
  return `sub_${ts}_${rand}`;
}

export function createSubmissionEntity({
  submissionId = null,
  userId = null,
  questionId,
  topicId = null,
  subjectId = null,
  chapterId = null,
  answer = "",
  work = "",
  inputMode = "conceptual",
  question = null,
  clientTimestamp = null,
  processingStatus = PROCESSING_STATUS.CAPTURED,
  evaluationStatus = EVALUATION_STATUS.PENDING,
  diagnosisStatus = DIAGNOSIS_OUTCOME_STATUS.PENDING,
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
  if (!questionId && questionId !== 0) {
    throw new Error("[SubmissionEntity] questionId is required");
  }

  const versionStamp = createVersionStamp({
    content_version: content_version ?? contentVersion,
    question_version: question_version ?? questionVersion,
    grader_version: grader_version ?? graderVersion,
    diagnostic_engine_version: diagnostic_engine_version ?? diagnosticEngineVersion,
    schema_version: schema_version ?? schemaVersion,
  });

  return {
    submissionId: submissionId || generateSubmissionId(),
    userId: userId || "anonymous",
    questionId,
    topicId,
    subjectId,
    chapterId,
    answer: String(answer || ""),
    work: String(work || ""),
    studentAnswer: String(answer || ""),
    userWork: String(work || ""),
    inputMode: String(inputMode || "conceptual"),
    question: question && typeof question === "object" ? question : null,
    clientTimestamp: clientTimestamp || new Date().toISOString(),
    processingStatus,
    evaluationStatus,
    diagnosisStatus,
    authority_status: normalizeAuthorityStatus(
      authority_status ?? authorityStatus,
      AUTHORITY_STATUS.PROVISIONAL_CLIENT
    ),
    ...versionStamp,
  };
}

export function validateSubmissionEntity(entity) {
  if (!entity || typeof entity !== "object") {
    throw new Error("[SubmissionEntity] Invalid submission object");
  }
  if (!entity.submissionId) {
    throw new Error("[SubmissionEntity] Missing required submissionId");
  }
  if (!entity.questionId && entity.questionId !== 0) {
    throw new Error("[SubmissionEntity] Missing required questionId");
  }
  if (!isAuthoritativeStatus(entity.authority_status)) {
    throw new Error(`[SubmissionEntity] Invalid authority_status: ${entity.authority_status}`);
  }
  validateVersionStamp(entity);
  return true;
}
