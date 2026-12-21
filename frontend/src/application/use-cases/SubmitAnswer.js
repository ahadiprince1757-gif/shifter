/**
 * Submit Answer Use Case (Thin-Client Online-First + Offline Provisional)
 *
 * Online:
 *   Question -> Response Capture -> Local Persistence -> Backend Authority API (/api/authority/attempt)
 *   -> Protected Evaluation & Diagnosis -> Safe Feedback DTO -> Local Commit -> UI Display
 *
 * Offline / Network Failure:
 *   Question -> Response Capture -> Local Persistence -> Offline Provisional Evaluation
 *   -> Provisional Feedback -> Outbox Reconciliation After Reconnection
 */

import { createSubmissionEntity } from "../../domain/contracts/SubmissionEntity.js";
import { createEvaluationResult } from "../../domain/contracts/EvaluationResultContract.js";
import { AUTHORITY_STATUS } from "../../domain/contracts/AuthorityContract.js";
import {
  createLearnerAction,
  createAssistanceEvent,
} from "../../domain/contracts/EvidenceBundleContract.js";
import { attemptRepo } from "../../infrastructure/repositories/AttemptRepository.js";
import { mistakeRepo } from "../../infrastructure/repositories/MistakeRepository.js";
import {
  evaluateOfflineProvisional,
  OFFLINE_EVALUATION_STATES,
} from "../../domain/evaluation/offlineProvisionalEvaluator.js";
import { supabase, getActiveSession } from "../../supabase.js";

const AUTHORITY_TIMEOUT_MS = 15_000;

export const FAILURE_KINDS = Object.freeze({
  OFFLINE: "offline",
  AUTH_ERROR: "auth_error",
  PERMISSION_DENIED: "permission_denied",
  SUBMISSION_REJECTED: "submission_rejected",
  SUBMISSION_CONFLICT: "submission_conflict",
  RATE_LIMITED: "rate_limited",
  BACKEND_ERROR: "backend_error",
  REQUEST_TIMEOUT: "request_timeout",
  INVALID_SERVER_RESPONSE: "invalid_server_response",
  NETWORK_UNREACHABLE: "network_unreachable",
});

function resolveApiBase() {
  const env = typeof import.meta !== "undefined" && import.meta.env ? import.meta.env : {};
  const rawBase = env.PROD
    ? env.VITE_API_URL &&
      !env.VITE_API_URL.includes("localhost") &&
      !env.VITE_API_URL.includes("vercel.app") &&
      env.VITE_API_URL.startsWith("http")
      ? env.VITE_API_URL
      : "https://shifter-i49i.onrender.com"
    : env.VITE_API_URL || "http://localhost:3001";
  return rawBase.replace(/\/$/, "") + "/api";
}

function isNetworkOnline() {
  if (typeof navigator === "undefined") return true;
  return navigator.onLine !== false;
}

export function classifyHttpFailure(status) {
  switch (status) {
    case 400:
    case 422:
      return {
        failureKind: FAILURE_KINDS.SUBMISSION_REJECTED,
        authorityStatus: "authority_rejected",
        rejected: true,
      };
    case 401:
      return {
        failureKind: FAILURE_KINDS.AUTH_ERROR,
        authorityStatus: "auth_required",
        rejected: true,
      };
    case 403:
      return {
        failureKind: FAILURE_KINDS.PERMISSION_DENIED,
        authorityStatus: "authority_rejected",
        rejected: true,
      };
    case 409:
      return {
        failureKind: FAILURE_KINDS.SUBMISSION_CONFLICT,
        authorityStatus: "authority_rejected",
        rejected: true,
      };
    case 429:
      return {
        failureKind: FAILURE_KINDS.RATE_LIMITED,
        authorityStatus: "rate_limited",
        rejected: false,
      };
    case 404:
    case 500:
    case 502:
    case 503:
    case 504:
    default:
      return {
        failureKind: FAILURE_KINDS.BACKEND_ERROR,
        authorityStatus: "backend_error",
        rejected: false,
      };
  }
}

function getFailureUserCopy(failureKind, fallbackMessage = "") {
  switch (failureKind) {
    case FAILURE_KINDS.AUTH_ERROR:
      return {
        message: "Sign-in required to verify your answer.",
        explanation: "Your session has expired or is missing. Please sign in again and retry.",
      };
    case FAILURE_KINDS.PERMISSION_DENIED:
      return {
        message: "Submission not permitted.",
        explanation: fallbackMessage || "Your account does not currently have permission to submit.",
      };
    case FAILURE_KINDS.RATE_LIMITED:
      return {
        message: "Too many submissions in a short time.",
        explanation: "Please wait a moment before retrying your submission.",
      };
    case FAILURE_KINDS.REQUEST_TIMEOUT:
      return {
        message: "The server took too long to respond.",
        explanation: "Your answer was saved locally. Please retry in a moment.",
      };
    case FAILURE_KINDS.INVALID_SERVER_RESPONSE:
      return {
        message: "Received an unexpected response from the server.",
        explanation: "Your answer was saved locally, but the server response could not be verified. Please retry.",
      };
    case FAILURE_KINDS.NETWORK_UNREACHABLE:
      return {
        message: "Unable to reach the verification server.",
        explanation: "Your device appears online, but the server could not be reached. Please retry.",
      };
    case FAILURE_KINDS.BACKEND_ERROR:
    default:
      return {
        message: "Verification service is temporarily unavailable.",
        explanation: "The server encountered an error while checking your answer. Your work is saved locally—please retry.",
      };
  }
}

function mapOfflineStateToFeedback(provisional, question, answer, work, submissionId) {
  const isCorrect = Boolean(provisional?.isCorrect);
  const evalState = provisional?.evaluationState || OFFLINE_EVALUATION_STATES.NEEDS_ONLINE_EVALUATION;
  const isUnsupported =
    evalState === OFFLINE_EVALUATION_STATES.NEEDS_ONLINE_EVALUATION ||
    evalState === OFFLINE_EVALUATION_STATES.INSUFFICIENT_EVIDENCE;

  let message = "Saved offline for authoritative review when you reconnect.";
  if (evalState === OFFLINE_EVALUATION_STATES.CORRECT) {
    message = "Provisional offline check: your answer matches.";
  } else if (evalState === OFFLINE_EVALUATION_STATES.INCORRECT) {
    message = "Provisional offline check: your answer does not match. Full diagnosis will sync when online.";
  } else if (evalState === OFFLINE_EVALUATION_STATES.INCOMPLETE) {
    message = "Please enter an answer before submitting.";
  }

  return {
    submissionId,
    authorityStatus: "provisional",
    failureKind: FAILURE_KINDS.OFFLINE,
    evaluationState: isUnsupported ? "unsupported_offline_evaluation" : "provisional_evaluated",
    isCorrect,
    diagnosis: {
      status: isUnsupported ? "pending_authority" : "provisional",
      diagnosedSkillId: question?.skillId || question?.skill_id || null,
      skill: question?.skillId
        ? { id: question.skillId, name: question.skillName || question.skillId }
        : null,
      error: null,
    },
    feedback: {
      message,
      explanation: isUnsupported
        ? "Offline mode cannot run full diagnostic reasoning for this response. Your work is saved and will be evaluated when online."
        : null,
      correction: [],
      reminder: null,
      nextAction: isCorrect ? "continue" : "sync_for_diagnosis",
      universalFeedback: null,
    },
    repair: null,
    studentAnswer: answer,
    userWork: work,
  };
}

export class SubmitAnswerUseCase {
  constructor(
    attemptRepository = attemptRepo,
    mistakeRepository = mistakeRepo,
    authorityTransport = null,
    sessionResolver = null
  ) {
    this.attemptRepo = attemptRepository;
    this.mistakeRepo = mistakeRepository;
    this.authorityTransport = authorityTransport;
    this.sessionResolver = sessionResolver;
  }

  async _resolveAccessToken() {
    if (typeof this.sessionResolver === "function") {
      const resolved = await this.sessionResolver();
      if (resolved?.access_token) return resolved.access_token;
    } else {
      const cached = getActiveSession();
      if (cached?.access_token) return cached.access_token;

      if (typeof supabase?.auth?.getSession === "function") {
        try {
          const { data, error } = await supabase.auth.getSession();
          if (!error && data?.session?.access_token) {
            return data.session.access_token;
          }
        } catch {
          // Fall through to auth_required
        }
      }

      if (typeof supabase?.auth?.refreshSession === "function") {
        try {
          const { data, error } = await supabase.auth.refreshSession();
          if (!error && data?.session?.access_token) {
            return data.session.access_token;
          }
        } catch {
          // Fall through to auth_required
        }
      }
    }

    const err = new Error("NO_ACTIVE_SESSION");
    err.code = "AUTH_REQUIRED";
    err.failureKind = FAILURE_KINDS.AUTH_ERROR;
    err.authorityStatus = "auth_required";
    err.isNetworkError = false;
    throw err;
  }

  async _callAuthorityAttempt(payload) {
    if (typeof this.authorityTransport === "function") {
      return await this.authorityTransport(payload);
    }

    if (!isNetworkOnline() || typeof fetch !== "function") {
      const err = new Error("OFFLINE_UNAVAILABLE");
      err.code = "OFFLINE_UNAVAILABLE";
      err.failureKind = FAILURE_KINDS.OFFLINE;
      err.authorityStatus = "provisional";
      err.isNetworkError = true;
      throw err;
    }

    const accessToken = await this._resolveAccessToken();
    const apiBase = resolveApiBase();
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    let timedOut = false;
    const timeoutId = controller
      ? setTimeout(() => {
          timedOut = true;
          controller.abort();
        }, AUTHORITY_TIMEOUT_MS)
      : null;

    let response;
    try {
      response = await fetch(`${apiBase}/authority/attempt`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify(payload),
        ...(controller ? { signal: controller.signal } : {}),
      });
    } catch (fetchErr) {
      if (timedOut) {
        const err = new Error("Authority request timed out.");
        err.code = "REQUEST_TIMEOUT";
        err.failureKind = FAILURE_KINDS.REQUEST_TIMEOUT;
        err.authorityStatus = "request_timeout";
        throw err;
      }
      if (fetchErr?.name === "AbortError") {
        const err = new Error("Authority request was aborted.");
        err.code = "REQUEST_ABORTED";
        err.failureKind = FAILURE_KINDS.BACKEND_ERROR;
        err.authorityStatus = "authority_unavailable";
        throw err;
      }
      const offlineNow = !isNetworkOnline();
      const err = new Error(fetchErr?.message || "Network request failed.");
      err.code = offlineNow ? "OFFLINE_UNAVAILABLE" : "NETWORK_UNREACHABLE";
      err.failureKind = offlineNow ? FAILURE_KINDS.OFFLINE : FAILURE_KINDS.NETWORK_UNREACHABLE;
      err.authorityStatus = offlineNow ? "provisional" : "network_unreachable";
      err.isNetworkError = true;
      throw err;
    } finally {
      if (timeoutId !== null) clearTimeout(timeoutId);
    }

    if (!response.ok) {
      const errorBody = await response.json().catch(() => ({}));
      const classified = classifyHttpFailure(response.status);
      const err = new Error(errorBody?.error || `HTTP ${response.status}`);
      err.status = response.status;
      err.code = errorBody?.code || (response.status === 401 ? "UNAUTHORIZED" : "AUTHORITY_ATTEMPT_REJECTED");
      err.failureKind = classified.failureKind;
      err.authorityStatus = classified.authorityStatus;
      err.rejected = classified.rejected;
      throw err;
    }

    let body;
    try {
      body = await response.json();
    } catch {
      const err = new Error("Authority server returned invalid JSON.");
      err.code = "INVALID_SERVER_RESPONSE";
      err.failureKind = FAILURE_KINDS.INVALID_SERVER_RESPONSE;
      err.authorityStatus = "invalid_server_response";
      throw err;
    }

    const isValidAuthorityResponse =
      body &&
      typeof body === "object" &&
      typeof body.server_is_correct === "boolean" &&
      body.feedbackDto &&
      typeof body.feedbackDto === "object" &&
      typeof body.feedbackDto.isCorrect === "boolean";

    if (!isValidAuthorityResponse) {
      const err = new Error("Authority server returned an incomplete or malformed response.");
      err.code = "INVALID_SERVER_RESPONSE";
      err.failureKind = FAILURE_KINDS.INVALID_SERVER_RESPONSE;
      err.authorityStatus = "invalid_server_response";
      throw err;
    }

    return body;
  }

  async execute({
    submissionId = null,
    answer = "",
    work = "",
    question,
    userId = "anonymous",
    topicId = null,
    subjectId = null,
    chapterId = null,
    qIdx = 0,
    timeSpentSeconds = 1,
    confidence = null,
    isRepairing = false,
    isCorrection = false,
    parentActionId = null,
    assistanceEvents = [],
    sessionId = null,
  }) {
    if (!question) {
      throw new Error("[SubmitAnswerUseCase] question is required");
    }

    const questionId = question.id ?? qIdx + 1;

    // ── STEP 1: CAPTURE SUBMISSION ENTITY (STABLE SUBMISSION ID) ──
    const submission = createSubmissionEntity({
      ...(submissionId ? { submissionId } : {}),
      userId,
      questionId,
      topicId,
      subjectId,
      chapterId,
      skillId: question?.skillId || question?.skill_id || null,
      subskillId: question?.subskillId || question?.subskill_id || null,
      sessionId,
      answer,
      work,
      question,
    });

    // ── STEP 2: PERSIST BEFORE EVALUATION (LOCAL-FIRST ZERO DATA LOSS) ──
    try {
      await this.attemptRepo.saveAttemptLocally(submission);
    } catch (persistErr) {
      console.warn("[SubmitAnswerUseCase] Pre-evaluation persistence warning:", persistErr);
    }

    // ── STEP 3: ONLINE-FIRST AUTHORITY SUBMISSION WITH OFFLINE PROVISIONAL FALLBACK ──
    const topicKey =
      subjectId && chapterId && topicId ? `${subjectId}|${chapterId}|${topicId}` : null;
    const authorityPayload = {
      submission_id: submission.submissionId,
      question_key: String(questionId),
      question_id: typeof questionId === "number" ? questionId : null,
      qId: qIdx,
      topic_key: topicKey,
      topic_title: typeof topicId === "string" ? topicId : null,
      subject_id: subjectId || question?.subject || "general",
      chapter_key: chapterId || null,
      user_answer: String(answer ?? ""),
      user_work: String(work ?? ""),
      time_spent_seconds: timeSpentSeconds,
      is_repair_attempt: Boolean(isRepairing),
      client_timestamp: submission.clientTimestamp,
    };

    let authorityResponse = null;
    let authorityFailure = null;
    let isProvisional = false;

    try {
      authorityResponse = await this._callAuthorityAttempt(authorityPayload);
    } catch (err) {
      const classifiedFromStatus =
        typeof err?.status === "number" ? classifyHttpFailure(err.status) : null;
      const failureKind =
        err?.failureKind ||
        classifiedFromStatus?.failureKind ||
        (err?.rejected
          ? FAILURE_KINDS.SUBMISSION_REJECTED
          : !isNetworkOnline() || (err?.isNetworkError && err?.message === "NETWORK_DOWN")
          ? FAILURE_KINDS.OFFLINE
          : err?.isNetworkError
          ? FAILURE_KINDS.NETWORK_UNREACHABLE
          : FAILURE_KINDS.BACKEND_ERROR);

      if (failureKind === FAILURE_KINDS.OFFLINE) {
        isProvisional = true;
      } else {
        const resolvedAuthStatus =
          err?.authorityStatus ||
          classifiedFromStatus?.authorityStatus ||
          (failureKind === FAILURE_KINDS.AUTH_ERROR
            ? "auth_required"
            : failureKind === FAILURE_KINDS.RATE_LIMITED
            ? "rate_limited"
            : failureKind === FAILURE_KINDS.REQUEST_TIMEOUT
            ? "request_timeout"
            : failureKind === FAILURE_KINDS.INVALID_SERVER_RESPONSE
            ? "invalid_server_response"
            : failureKind === FAILURE_KINDS.NETWORK_UNREACHABLE
            ? "network_unreachable"
            : err?.rejected
            ? "authority_rejected"
            : "backend_error");

        authorityFailure = {
          failureKind,
          authorityStatus: resolvedAuthStatus,
          rejected: Boolean(err?.rejected || classifiedFromStatus?.rejected),
          code: err?.code || "AUTHORITY_UNAVAILABLE",
          message: err?.message || "Verification request failed.",
          status: err?.status ?? null,
        };
        await this.attemptRepo.markAttemptFailed(submission.submissionId, err).catch(() => {});
      }
    }

    if (authorityFailure) {
      const isAuthFailure = authorityFailure.failureKind === FAILURE_KINDS.AUTH_ERROR;
      const isRejected = authorityFailure.rejected && !isAuthFailure;
      const copy = isRejected
        ? {
            message: authorityFailure.message,
            explanation: "This submission could not be accepted by the server.",
          }
        : getFailureUserCopy(authorityFailure.failureKind, authorityFailure.message);
      const evaluationState = isAuthFailure
        ? "authentication_required"
        : isRejected
        ? "authority_rejected"
        : "authority_unavailable";

      return {
        submissionId: submission.submissionId,
        isCorrect: false,
        grade: isRejected ? "rejected" : "unverified",
        authorityStatus: authorityFailure.authorityStatus,
        failureKind: authorityFailure.failureKind,
        authorityRejected: authorityFailure.rejected,
        pendingAuthority: false,
        rejectionError: {
          code: authorityFailure.code,
          message: authorityFailure.message,
          status: authorityFailure.status,
        },
        evaluationState,
        studentAnswer: answer,
        userAnswer: answer,
        userWork: work,
        confidence,
        feedbackDto: {
          submissionId: submission.submissionId,
          authorityStatus: authorityFailure.authorityStatus,
          failureKind: authorityFailure.failureKind,
          evaluationState,
          isCorrect: false,
          diagnosis: { status: evaluationState, diagnosedSkillId: null, error: null },
          feedback: {
            message: copy.message,
            explanation: copy.explanation,
            correction: [],
            reminder: null,
            nextAction: isAuthFailure ? "sign_in" : "retry",
          },
          repair: null,
        },
        diagnosis: null,
        teacherDiagnosis: null,
        repairPlan: null,
        evidenceHistory: { actions: [], assistanceEvents: [] },
      };
    }

    let evaluation;
    let diagnosis = null;
    let repairPlan = null;
    let feedbackDto = null;
    let authorityStatus = AUTHORITY_STATUS.PROVISIONAL_CLIENT;

    if (!isProvisional && authorityResponse) {
      authorityStatus =
        authorityResponse.authority_status || AUTHORITY_STATUS.SERVER_VERIFIED;
      const serverEval = authorityResponse.evaluation || {};
      const isCorrect = Boolean(authorityResponse.server_is_correct);
      const grade =
        authorityResponse.server_grade || serverEval.grade || (isCorrect ? "correct" : "incorrect");

      evaluation = createEvaluationResult({
        ...serverEval,
        isCorrect,
        grade,
        studentAnswer: answer,
        userWork: work,
        submissionId: submission.submissionId,
      });

      diagnosis = authorityResponse.diagnosis || null;
      feedbackDto = authorityResponse.feedbackDto || null;

      if (!isCorrect && feedbackDto?.repair) {
        const isDiagConfirmed = diagnosis?.state === "DIAGNOSED";
        repairPlan = {
          diagnosedSkillId: isDiagConfirmed ? feedbackDto.repair.repairSkillId : null,
          repairSkillId: isDiagConfirmed ? feedbackDto.repair.repairSkillId : null,
          skillId: isDiagConfirmed ? feedbackDto.repair.repairSkillId : null,
          repairQuestionId: questionId,
          originalQuestion: question,
          canVerifyRepair: Boolean(isDiagConfirmed && feedbackDto.repair.repairSkillId),
          diagnosisState: diagnosis?.state || "DIAGNOSED",
          interventionType: feedbackDto.repair.interventionType,
          rule: feedbackDto.repair.ruleToRemember,
          whatWentWrong: feedbackDto.repair.explanation,
          steps: feedbackDto.repair.steps || [],
          diagnosisObj: diagnosis,
        };
      } else if (!isCorrect) {
        repairPlan = {
          diagnosedSkillId: null,
          repairSkillId: null,
          skillId: null,
          canVerifyRepair: false,
          diagnosisState: diagnosis?.state || "INCONCLUSIVE",
          diagnosisObj: diagnosis,
        };
      }
    } else {
      const provisional = evaluateOfflineProvisional({
        submissionId: submission.submissionId,
        answer,
        work,
        question,
      });
      const isCorrect = Boolean(provisional.isCorrect);
      evaluation = createEvaluationResult({
        submissionId: submission.submissionId,
        isCorrect,
        grade: isCorrect ? "correct" : "incorrect",
        evaluationState: provisional.needsOnlineEvaluation
          ? "unsupported_offline_evaluation"
          : "provisional_evaluated",
        evaluatorId: "offline_provisional",
        evaluatorVersion: "1.0.0",
        studentAnswer: answer,
        userWork: work,
      });
      feedbackDto = mapOfflineStateToFeedback(
        provisional,
        question,
        answer,
        work,
        submission.submissionId
      );
      diagnosis = {
        state: "PROVISIONAL",
        status: "provisional",
        subject: subjectId || question?.subject || "general",
        topic: topicId || question?.topic || "general",
        diagnosedSkillId: question?.skillId || question?.skill_id || null,
        skill: question?.skillId ? { id: question.skillId, name: question.skillId } : null,
        authority_status: AUTHORITY_STATUS.PROVISIONAL_CLIENT,
        response: {
          whatYouDid: feedbackDto.feedback.message,
          whyYourThinkingBroke: feedbackDto.feedback.explanation,
        },
      };
    }

    const isCorrect = Boolean(evaluation.isCorrect);

    // ── STEP 4: CAPTURE ORDERED LEARNER ACTIONS & ASSISTANCE EVENTS ──
    const normalizedWorkLines = String(work || "")
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    const wasAssisted = Array.isArray(assistanceEvents) && assistanceEvents.length > 0;

    const capturedActions = normalizedWorkLines.map((line, idx) =>
      createLearnerAction({
        submissionId: submission.submissionId,
        sequenceNo: idx + 1,
        actionType: isCorrection ? "correction" : "step_entry",
        content: line,
        parentActionId: idx === 0 ? parentActionId : null,
        isCorrection,
        assisted: wasAssisted,
        evaluationRef: evaluation.evaluationId,
      })
    );

    if (String(answer || "").trim() || capturedActions.length === 0) {
      capturedActions.push(
        createLearnerAction({
          submissionId: submission.submissionId,
          sequenceNo: capturedActions.length + 1,
          actionType: isCorrection ? "correction" : "final_answer",
          content: String(answer || ""),
          parentActionId,
          isCorrection,
          assisted: wasAssisted,
          evaluationRef: evaluation.evaluationId,
        })
      );
    }

    const capturedAssistance = (Array.isArray(assistanceEvents) ? assistanceEvents : []).map((ast) =>
      createAssistanceEvent({
        submissionId: submission.submissionId,
        actionId: ast?.actionId || parentActionId || null,
        skillId: ast?.skillId || diagnosis?.skill?.id || question?.skillId || null,
        type: ast?.type || "hint",
        level: ast?.level ?? 1,
        contentRef: ast?.contentRef || ast?.content || "",
        requestedByLearner: ast?.requestedByLearner !== false,
      })
    );

    // ── STEP 5: ATOMIC LOCAL COMMIT (PRESERVES ORIGINAL SUBMISSION + OUTBOX IF PROVISIONAL) ──
    try {
      await this.attemptRepo.recordCompletedAttempt(
        submission.submissionId,
        evaluation,
        diagnosis,
        {
          userId,
          questionId,
          topicId,
          subjectId,
          chapterId,
          answer,
          work,
          timeSpentSeconds,
          isRepairing,
          authorityStatus,
          evidenceActions: capturedActions,
          assistanceEvents: capturedAssistance,
          evaluatorId: evaluation.evaluatorId,
          evaluatorVersion: evaluation.evaluatorVersion,
          evaluationMode: evaluation.evaluationMode,
          requirementsEvaluated: evaluation.requirementsEvaluated,
          requirementsSatisfied: evaluation.requirementsSatisfied,
          requirementsViolated: evaluation.requirementsViolated,
          evaluatedAt: evaluation.evaluatedAt,
        }
      );

      if (typeof this.attemptRepo.recordEvidenceRecords === "function") {
        await this.attemptRepo.recordEvidenceRecords(submission.submissionId, {
          actions: isCorrection ? [] : capturedActions,
          corrections: isCorrection ? capturedActions : [],
          assistanceEvents: capturedAssistance,
          userId,
          skillId: diagnosis?.skill?.id || question?.skillId || null,
          diagnosticStatus: diagnosis?.state || diagnosis?.status || null,
          evaluatorId: evaluation.evaluatorId,
          evaluatorVersion: evaluation.evaluatorVersion,
          requirementsEvaluated: evaluation.requirementsEvaluated,
          requirementsSatisfied: evaluation.requirementsSatisfied,
          requirementsViolated: evaluation.requirementsViolated,
          evaluatedAt: evaluation.evaluatedAt,
        });
      }

      const isDiagnosed =
        diagnosis?.state === "DIAGNOSED" || diagnosis?.status === "diagnosed";
      if (!isCorrect && !isRepairing && isDiagnosed && !isProvisional) {
        await this.mistakeRepo
          .saveMistake({
            submissionId: submission.submissionId,
            userId,
            topicId,
            subjectId,
            chapterId,
            questionIndex: qIdx,
            questionText: question.q || question.stem || "",
            correctAnswer: "",
            solution: "",
            diagnosis,
          })
          .catch(() => {});
      }
    } catch (commitErr) {
      console.warn("[SubmitAnswerUseCase] Commit error:", commitErr);
    }

    // ── STEP 6: ASSEMBLE SAFE UI FEEDBACK OBJECT ──
    return {
      ...evaluation,
      isCorrect,
      grade: evaluation.grade,
      evaluationState: evaluation.evaluationState,
      authorityStatus: isProvisional ? "provisional" : "authoritative",
      failureKind: isProvisional ? FAILURE_KINDS.OFFLINE : null,
      authority_status: authorityStatus,
      pendingAuthority: isProvisional,
      submissionId: submission.submissionId,
      studentAnswer: answer,
      userAnswer: answer,
      userWork: work,
      confidence,
      feedbackDto,
      diagnosis,
      teacherDiagnosis: diagnosis,
      canonicalDiagnosis: diagnosis,
      repairPlan,
      whatWentWrong: repairPlan?.whatWentWrong || feedbackDto?.feedback?.explanation || null,
      rule: repairPlan?.rule || feedbackDto?.feedback?.reminder || null,
      evidenceHistory: {
        actions: capturedActions,
        assistanceEvents: capturedAssistance,
      },
    };
  }
}

export const submitAnswerUseCase = new SubmitAnswerUseCase();
