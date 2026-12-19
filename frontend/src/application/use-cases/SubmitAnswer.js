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
import { getActiveSession } from "../../supabase.js";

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

function isRejectionStatus(status) {
  return status === 400 || status === 401 || status === 403 || status === 409 || status === 422;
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
    authorityTransport = null
  ) {
    this.attemptRepo = attemptRepository;
    this.mistakeRepo = mistakeRepository;
    this.authorityTransport = authorityTransport;
  }

  async _callAuthorityAttempt(payload) {
    if (typeof this.authorityTransport === "function") {
      return await this.authorityTransport(payload);
    }

    if (!isNetworkOnline() || typeof fetch !== "function") {
      const err = new Error("OFFLINE_UNAVAILABLE");
      err.isNetworkError = true;
      throw err;
    }

    const session = getActiveSession();
    if (!session?.access_token) {
      const err = new Error("NO_ACTIVE_SESSION");
      err.isNetworkError = true;
      throw err;
    }

    const apiBase = resolveApiBase();
    const response = await fetch(`${apiBase}/authority/attempt`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${session.access_token}`,
      },
      body: JSON.stringify(payload),
    });

    const body = await response.json().catch(() => ({}));
    if (!response.ok) {
      const err = new Error(body?.error || `HTTP ${response.status}`);
      err.status = response.status;
      err.code = body?.code || "AUTHORITY_ATTEMPT_REJECTED";
      err.rejected = isRejectionStatus(response.status);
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
    let authorityRejected = false;
    let rejectionError = null;
    let isProvisional = false;

    try {
      authorityResponse = await this._callAuthorityAttempt(authorityPayload);
    } catch (err) {
      if (err?.rejected || isRejectionStatus(err?.status)) {
        authorityRejected = true;
        rejectionError = {
          code: err?.code || "AUTHORITY_REJECTED",
          message: err?.message || "Submission was rejected by the server.",
          status: err?.status || 400,
        };
        await this.attemptRepo.markAttemptFailed(submission.submissionId, err).catch(() => {});
      } else {
        isProvisional = true;
      }
    }

    if (authorityRejected) {
      return {
        submissionId: submission.submissionId,
        isCorrect: false,
        grade: "rejected",
        authorityStatus: "authority_rejected",
        authorityRejected: true,
        rejectionError,
        evaluationState: "authority_rejected",
        studentAnswer: answer,
        userAnswer: answer,
        userWork: work,
        confidence,
        feedbackDto: {
          submissionId: submission.submissionId,
          authorityStatus: "authority_rejected",
          evaluationState: "authority_rejected",
          isCorrect: false,
          diagnosis: { status: "authority_rejected", diagnosedSkillId: null, error: null },
          feedback: {
            message: rejectionError.message,
            explanation: "This submission could not be accepted by the server.",
            correction: [],
            reminder: null,
            nextAction: "retry",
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
