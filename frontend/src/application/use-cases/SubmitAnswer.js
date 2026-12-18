/**
 * Submit Answer Use Case
 *
 * Implements the 7-step recoverable submission lifecycle defined in
 * Architecture Specification v2.1:
 *
 * 1. Capture Submission Entity (generates submissionId, preserves raw answer & work).
 * 2. Persist locally to IndexedDB BEFORE evaluation (zero data loss on evaluator crash).
 * 3. Evaluate correctness (EvaluationResultContract).
 * 4. Diagnose cognitive breakdown if incorrect (DiagnosticEngine).
 * 5. Build targeted repair plan.
 * 6. Commit atomic transaction (update attempt, write mistake if diagnosed, enqueue sync_outbox).
 * 7. Return feedback presentation object to UI.
 */

import { createSubmissionEntity, PROCESSING_STATUS } from "../../domain/contracts/SubmissionEntity.js";
import { createEvaluationResult } from "../../domain/contracts/EvaluationResultContract.js";
import {
  createLearnerAction,
  createAssistanceEvent,
} from "../../domain/contracts/EvidenceBundleContract.js";
import { attemptRepo } from "../../infrastructure/repositories/AttemptRepository.js";
import { mistakeRepo } from "../../infrastructure/repositories/MistakeRepository.js";
import { diagnosticEngine } from "../../domain/diagnostics/index.js";
import { universalEvaluationCoordinator } from "../../domain/evaluation/index.js";
import { createRepairPlan as buildRepairPlan } from "../../utils/repairInterventionSelector.js";

export class SubmitAnswerUseCase {
  constructor(attemptRepository = attemptRepo, mistakeRepository = mistakeRepo, engine = diagnosticEngine) {
    this.attemptRepo = attemptRepository;
    this.mistakeRepo = mistakeRepository;
    this.diagnosticEngine = engine;
  }

  /**
   * Executes the submission lifecycle.
   *
   * @param {Object} params
   * @param {string} params.answer - Student final answer
   * @param {string} params.work - Student written multi-step working
   * @param {Object} params.question - Active question object
   * @param {string} params.userId - Current user id
   * @param {string} params.topicId - Topic identifier
   * @param {string} params.subjectId - Subject identifier
   * @param {string} params.chapterId - Chapter identifier
   * @param {number} params.qIdx - Question index in current session
   * @param {number} params.timeSpentSeconds - Elapsed time
   * @param {string} params.confidence - Metacognitive confidence ("low", "medium", "high")
   * @returns {Promise<Object>} Formatted feedback object for the UI
   */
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

    const questionId = question.id ?? (qIdx + 1);

    // ── STEP 1: CAPTURE SUBMISSION ENTITY ──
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

    // ── STEP 3: EVALUATE ANSWER (SINGLE AUTHORITATIVE COORDINATOR) ──
    let coordinatedEval = null;
    try {
      coordinatedEval = universalEvaluationCoordinator.evaluate({
        submission,
        question: {
          ...question,
          subject: question?.subject || subjectId || "general",
        },
      });
    } catch (evalErr) {
      console.error("[SubmitAnswerUseCase] Evaluator crashed:", evalErr);
      await this.attemptRepo.markAttemptFailed(submission.submissionId, evalErr).catch(() => {});
      throw evalErr;
    }

    const isPartial = coordinatedEval?.grade === "partial";
    const isCorrect = Boolean(coordinatedEval?.isCorrect);

    const evaluation = createEvaluationResult({
      ...coordinatedEval,
      isCorrect,
      studentAnswer: answer,
      userWork: work,
      questionWhy: question?.why || null,
      submissionId: submission.submissionId,
    });

    // Ensure question is attached to submission
    submission.question = question;

    // ── STEP 4: SINGLE AUTHORITATIVE DIAGNOSIS (CORRECT OR INCORRECT) ──
    const diagnosis = this.diagnosticEngine.diagnose({
      submission,
      question,
      evaluation,
    });

    let repairPlan = null;

    if (!isCorrect) {
      // ── STEP 5: BUILD TARGETED REPAIR PLAN ──
      try {
        repairPlan = buildRepairPlan({
          question,
          feedback: {
            ...evaluation,
            submissionId: submission.submissionId,
            teacherDiagnosis: diagnosis,
            diagnosis,
          },
          studentAnswer: answer,
          subject: subjectId,
          chapter: chapterId,
          topic: topicId,
        });
      } catch (planErr) {
        console.warn("[SubmitAnswerUseCase] Repair plan build error:", planErr);
      }
    }

    // ── STEP 4B: CAPTURE ORDERED LEARNER ACTIONS & ASSISTANCE EVENTS ──
    const normalizedWorkLines = String(work || "")
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    const wasAssisted = Array.isArray(assistanceEvents) && assistanceEvents.length > 0;
    const actionEvals = Array.isArray(evaluation.actionEvaluations) ? evaluation.actionEvaluations : [];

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

    const enrichedActions = capturedActions.map((act, idx) => ({
      ...act,
      evaluationStatus: actionEvals[idx]?.status || evaluation.evaluationState || null,
    }));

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

    // ── STEP 6: ATOMIC COMMIT (ATTEMPT + EVIDENCE + MISTAKE + OUTBOX) ──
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
          evidenceActions: enrichedActions,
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
        await this.attemptRepo
          .recordEvidenceRecords(submission.submissionId, {
            actions: isCorrection ? [] : enrichedActions,
            corrections: isCorrection ? enrichedActions : [],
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

      // Single mistake creation authority: save mistake ONLY for diagnosed incorrect non-repair submissions
      const isDiagnosed =
        diagnosis?.state === "DIAGNOSED" || diagnosis?.status === "diagnosed";
      if (!isCorrect && !isRepairing && isDiagnosed) {
        await this.mistakeRepo.saveMistake({
          submissionId: submission.submissionId,
          userId,
          topicId,
          subjectId,
          chapterId,
          questionIndex: qIdx,
          questionText: question.q || question.stem || "",
          correctAnswer: evaluation.correctAnswer || question.ans || "",
          solution: evaluation.solution || "",
          diagnosis,
        }).catch(() => {});
      }
    } catch (commitErr) {
      console.warn("[SubmitAnswerUseCase] Commit error:", commitErr);
    }

    // ── STEP 7: ASSEMBLE UI FEEDBACK OBJECT ──
    return {
      ...evaluation,
      isCorrect,
      grade: evaluation.grade,
      evaluationState: evaluation.evaluationState,
      evaluatorId: evaluation.evaluatorId,
      evaluatorVersion: evaluation.evaluatorVersion,
      requirementsEvaluated: evaluation.requirementsEvaluated,
      requirementsSatisfied: evaluation.requirementsSatisfied,
      requirementsViolated: evaluation.requirementsViolated,
      submissionId: submission.submissionId,
      studentAnswer: answer,
      userAnswer: answer,
      userWork: work,
      confidence,
      diagnosis,
      teacherDiagnosis: diagnosis,
      canonicalDiagnosis: diagnosis,
      analysis: {
        ...(evaluation.analysis || {}),
        teacherDiagnosis: diagnosis,
      },
      repairPlan,
      whatWentWrong: repairPlan?.whatWentWrong,
      rule: repairPlan?.rule,
      evidenceHistory: {
        actions: capturedActions,
        assistanceEvents: capturedAssistance,
      },
    };
  }
}

export const submitAnswerUseCase = new SubmitAnswerUseCase();
