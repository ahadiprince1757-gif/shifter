/**
 * Attempt Repository
 *
 * Persists student submissions locally in Dexie before evaluation occurs.
 * Manages atomic transition across attempt persistence, mistake logging, and outbox queuing.
 */

import db from "../../db/db.js";
import {
  PROCESSING_STATUS,
  EVALUATION_STATUS,
  DIAGNOSIS_OUTCOME_STATUS,
  validateSubmissionEntity,
} from "../../domain/contracts/SubmissionEntity.js";
import {
  AUTHORITY_STATUS,
  createVersionStamp,
  extractClientObservations,
} from "../../domain/contracts/AuthorityContract.js";
import { buildTopicKey } from "../persistence/topicKey.js";

export class AttemptRepository {
  constructor(database = db) {
    this.db = database;
  }

  /**
   * Persists a student's submission to IndexedDB immediately upon capture.
   * Runs BEFORE evaluation to guarantee no data loss if the evaluator throws.
   *
   * @param {Object} submission - SubmissionEntity
   * @returns {Promise<Object>} The persisted attempt record
   */
  async saveAttemptLocally(submission) {
    const versionStamp = createVersionStamp(submission || {});
    const normalizedSubmission =
      submission && typeof submission === "object"
        ? {
            ...submission,
            authority_status:
              submission.authority_status ??
              submission.authorityStatus ??
              AUTHORITY_STATUS.PROVISIONAL_CLIENT,
            ...versionStamp,
          }
        : submission;
    validateSubmissionEntity(normalizedSubmission);

    const now = new Date().toISOString();
    const record = {
      submission_id: normalizedSubmission.submissionId,
      user_id: normalizedSubmission.userId || "anonymous",
      question_id: normalizedSubmission.questionId,
      topic_id: normalizedSubmission.topicId || null,
      subject_id: normalizedSubmission.subjectId || null,
      chapter_id: normalizedSubmission.chapterId || null,
      answer: String(normalizedSubmission.answer || ""),
      work: String(normalizedSubmission.work || ""),
      processing_status: normalizedSubmission.processingStatus || PROCESSING_STATUS.CAPTURED,
      evaluation_status: normalizedSubmission.evaluationStatus || EVALUATION_STATUS.PENDING,
      diagnosis_status: normalizedSubmission.diagnosisStatus || DIAGNOSIS_OUTCOME_STATUS.PENDING,
      authority_status: normalizedSubmission.authority_status,
      ...versionStamp,
      created_at: normalizedSubmission.clientTimestamp || now,
      updated_at: now,
    };

    if (this.db?.local_attempts) {
      await this.db.local_attempts.put(record);
    }
    return record;
  }

  /**
   * Updates an attempt with its evaluation results.
   */
  async updateAttemptEvaluation(submissionId, evaluation) {
    if (!submissionId) {
      throw new Error("[AttemptRepository] submissionId is required");
    }

    const updates = {
      evaluation_status: EVALUATION_STATUS.EVALUATED,
      is_correct: Boolean(evaluation?.isCorrect),
      grade: evaluation?.grade || (evaluation?.isCorrect ? "correct" : "incorrect"),
      score: evaluation?.score ?? (evaluation?.isCorrect ? 100 : (evaluation?.isPartial ? 50 : 0)),
      updated_at: new Date().toISOString(),
    };

    if (this.db?.local_attempts) {
      await this.db.local_attempts
        .where("submission_id")
        .equals(submissionId)
        .modify(updates);
    }
    return updates;
  }

  /**
   * Atomic commit of attempt completion, mistake recording, and sync outbox queueing.
   * Runs in a single Dexie transaction.
   *
   * @param {string} submissionId
   * @param {Object} evaluation
   * @param {Object} diagnosis
   * @param {Object} metadata
   */
  async recordCompletedAttempt(submissionId, evaluation, diagnosis, metadata = {}) {
    if (!submissionId) {
      throw new Error("[AttemptRepository] submissionId is required");
    }

    const now = new Date().toISOString();
    const isCorrect = Boolean(evaluation?.isCorrect);
    const diagnosisStatus = isCorrect
      ? DIAGNOSIS_OUTCOME_STATUS.CORRECT
      : (diagnosis?.status === "diagnosed" ? DIAGNOSIS_OUTCOME_STATUS.DIAGNOSED : DIAGNOSIS_OUTCOME_STATUS.INCONCLUSIVE);

    const attemptScore = isCorrect ? 100 : (evaluation?.isPartial ? 50 : 0);
    const attemptUpdates = {
      processing_status: PROCESSING_STATUS.COMPLETED,
      evaluation_status: EVALUATION_STATUS.EVALUATED,
      diagnosis_status: diagnosisStatus,
      authority_status: AUTHORITY_STATUS.PROVISIONAL_CLIENT,
      is_correct: isCorrect,
      client_is_correct: isCorrect,
      grade: evaluation?.grade || (isCorrect ? "correct" : "incorrect"),
      score: attemptScore,
      client_score: attemptScore,
      evaluator_id: metadata.evaluatorId || evaluation?.evaluatorId || null,
      evaluator_version: metadata.evaluatorVersion || evaluation?.evaluatorVersion || null,
      evaluation_mode: metadata.evaluationMode || evaluation?.evaluationMode || "retrospective",
      evaluated_at: metadata.evaluatedAt || evaluation?.evaluatedAt || now,
      diagnosis_data: diagnosis || null,
      updated_at: now,
    };

    let savedWork = evaluation?.userWork || metadata.work || "";
    let savedAnswer = evaluation?.studentAnswer || metadata.answer || "";

    if (!savedWork && this.db?.local_attempts) {
      const existing = await this.db.local_attempts
        .where("submission_id")
        .equals(submissionId)
        .first();
      if (existing) {
        savedWork = existing.work || "";
        savedAnswer = savedAnswer || existing.answer || "";
      }
    }

    const resolvedUserId = metadata.userId || "anonymous";
    const isAuthenticated = Boolean(resolvedUserId && resolvedUserId !== "anonymous");
    const topicKey = buildTopicKey(metadata.subjectId, metadata.chapterId, metadata.topicId);
    const skillId = diagnosis?.skill?.id || diagnosis?.diagnosis?.smallestSkill || null;
    const versionStamp = createVersionStamp({
      content_version: metadata.content_version ?? diagnosis?.content_version,
      question_version: metadata.question_version ?? diagnosis?.question_version,
      grader_version: metadata.grader_version ?? diagnosis?.grader_version,
      diagnostic_engine_version:
        metadata.diagnostic_engine_version ?? diagnosis?.diagnostic_engine_version,
      schema_version: metadata.schema_version ?? diagnosis?.schema_version,
    });
    const clientObservations = extractClientObservations({
      isCorrect,
      score: attemptUpdates.score,
      diagnosis: diagnosis || null,
      skillId,
    });

    const outboxRecord = {
      idempotency_key: `attempt_${submissionId}`,
      user_id: resolvedUserId,
      entity_type: "attempt",
      entity_id: submissionId,
      operation: "CREATE",
      payload: {
        submission_id: submissionId,
        user_id: resolvedUserId,
        question_id: metadata.questionId || null,
        question_key: String(metadata.questionId ?? ""),
        question_index: metadata.questionIndex ?? null,
        topic_id: metadata.topicId || null,
        topic_key: topicKey || null,
        topic_title: metadata.topicTitle || metadata.topic || null,
        subject_id: metadata.subjectId || null,
        chapter_key: metadata.chapterId || null,
        user_answer: savedAnswer,
        user_work: savedWork,
        authority_status: AUTHORITY_STATUS.PROVISIONAL_CLIENT,
        ...clientObservations,
        ...versionStamp,
        is_correct: isCorrect,
        grade: attemptUpdates.grade,
        score: attemptUpdates.score,
        time_spent_seconds: metadata.timeSpentSeconds || 1,
        skill_id: skillId,
        diagnosis_status: diagnosisStatus,
        diagnosis: diagnosis || null,
        is_repair_attempt: Boolean(metadata.isRepairing),
        evaluator_id: metadata.evaluatorId || evaluation?.evaluatorId || null,
        evaluator_version: metadata.evaluatorVersion || evaluation?.evaluatorVersion || null,
        evaluation_mode: metadata.evaluationMode || evaluation?.evaluationMode || "retrospective",
        requirements_evaluated: Array.isArray(metadata.requirementsEvaluated) ? metadata.requirementsEvaluated : [],
        requirements_satisfied: Array.isArray(metadata.requirementsSatisfied) ? metadata.requirementsSatisfied : [],
        requirements_violated: Array.isArray(metadata.requirementsViolated) ? metadata.requirementsViolated : [],
        evaluated_at: metadata.evaluatedAt || evaluation?.evaluatedAt || now,
        evidence_actions: Array.isArray(metadata.evidenceActions) ? metadata.evidenceActions : [],
        assistance_events: Array.isArray(metadata.assistanceEvents) ? metadata.assistanceEvents : [],
        client_timestamp: now,
      },
      status: "PENDING",
      attempt_count: 0,
      next_attempt_at: now,
      last_error: null,
      created_at: now,
    };

    // If IndexedDB is available, perform atomic transaction (only enqueue outbox for authenticated users)
    if (this.db?.local_attempts && this.db?.sync_outbox && typeof this.db.transaction === "function") {
      await this.db.transaction("rw", [this.db.local_attempts, this.db.sync_outbox], async () => {
        await this.db.local_attempts
          .where("submission_id")
          .equals(submissionId)
          .modify(attemptUpdates);

        if (isAuthenticated) {
          // Put to sync_outbox with unique idempotency_key
          await this.db.sync_outbox.put(outboxRecord);
        }
      });

      // Trigger non-blocking background flush when online in browser
      if (isAuthenticated && typeof window !== "undefined" && navigator?.onLine) {
        import("../sync/OutboxWorker.js")
          .then(({ outboxWorker }) => outboxWorker.flushForUser(resolvedUserId))
          .catch(() => {});
      }
    }

    return {
      attemptUpdates,
      outboxRecord: isAuthenticated ? outboxRecord : null,
    };
  }

  /**
   * Retrieves an attempt by its submissionId.
   */
  async getAttemptBySubmissionId(submissionId) {
    if (!submissionId || !this.db?.local_attempts) return null;
    return await this.db.local_attempts
      .where("submission_id")
      .equals(submissionId)
      .first();
  }

  /**
   * Marks an attempt as failed in processing.
   */
  async markAttemptFailed(submissionId, error) {
    if (!submissionId || !this.db?.local_attempts) return;
    await this.db.local_attempts
      .where("submission_id")
      .equals(submissionId)
      .modify({
        processing_status: PROCESSING_STATUS.EVALUATION_FAILED,
        evaluation_status: EVALUATION_STATUS.EVALUATION_FAILED,
        processing_error: String(error?.message || error || "Unknown error"),
        updated_at: new Date().toISOString(),
      });
  }

  /**
   * Persists ordered learner actions, corrections, and assistance events into `local_attempt_evidence`
   * inside a single atomic transaction. Enforces unique `sequence_no` per `submission_id` for actions/corrections
   * while keeping assistance events on an independent sequence (sequence_no = null).
   */
  async recordEvidenceRecords(
    submissionId,
    {
      actions = [],
      corrections = [],
      assistanceEvents = [],
      userId = "anonymous",
      skillId = null,
      diagnosticStatus = null,
      evaluatorId = null,
      evaluatorVersion = null,
      requirementsEvaluated = [],
      requirementsSatisfied = [],
      requirementsViolated = [],
      evaluatedAt = null,
      schemaVersion = "1.0.0",
    } = {}
  ) {
    if (!submissionId) {
      throw new Error("[AttemptRepository] submissionId is required for evidence recording");
    }
    if (!this.db?.local_attempt_evidence) return [];

    const now = new Date().toISOString();
    const tables = [this.db.local_attempt_evidence];
    if (this.db.local_attempts) tables.push(this.db.local_attempts);

    const run = async () => {
      const attemptRow = this.db.local_attempts
        ? await this.db.local_attempts.where("submission_id").equals(submissionId).first()
        : null;
      const attemptId = attemptRow?.id ?? null;

      const existingRows = this.db.local_attempt_evidence.where
        ? await this.db.local_attempt_evidence.where("submission_id").equals(submissionId).toArray()
        : [];

      const existingActionIds = new Set(existingRows.map((r) => r.action_id).filter(Boolean));
      const existingAssistanceIds = new Set(existingRows.map((r) => r.assistance_id).filter(Boolean));
      const usedSequences = new Set(
        existingRows
          .filter((r) => r.record_kind !== "assistance" && Number.isInteger(r.sequence_no))
          .map((r) => r.sequence_no)
      );
      let nextSeq = usedSequences.size > 0 ? Math.max(...usedSequences) + 1 : 1;

      const inserted = [];

      for (const act of [...actions, ...corrections]) {
        const isCorrection = Boolean(act.isCorrection || act.record_kind === "correction");
        const actionId = act.actionId || act.action_id || act.correctionActionId || `act_${submissionId}_${nextSeq}`;
        if (existingActionIds.has(actionId)) continue;

        let seq = Number.isInteger(act.sequenceNo ?? act.sequence_no)
          ? (act.sequenceNo ?? act.sequence_no)
          : nextSeq;
        if (usedSequences.has(seq)) {
          seq = nextSeq;
        }
        usedSequences.add(seq);
        existingActionIds.add(actionId);
        nextSeq = Math.max(nextSeq, seq + 1);

        const row = {
          record_kind: isCorrection ? "correction" : "action",
          attempt_id: attemptId,
          submission_id: submissionId,
          user_id: userId || attemptRow?.user_id || "anonymous",
          skill_id: act.skillId || skillId || null,
          diagnostic_status: act.diagnosticStatus || diagnosticStatus || null,
          action_id: actionId,
          assistance_id: null,
          sequence_no: seq,
          parent_action_id: act.parentActionId || act.parent_action_id || act.originalActionId || null,
          action_type: act.actionType || act.action_type || (isCorrection ? "correction" : "step_entry"),
          content: String(act.content ?? act.correctedContent ?? ""),
          is_correction: isCorrection,
          assisted: Boolean(act.assisted),
          evaluation_ref: act.evaluationRef || act.evaluation_ref || null,
          evaluation_status: act.evaluationStatus || act.evaluation_status || null,
          evaluator_id: act.evaluatorId || evaluatorId || null,
          evaluator_version: act.evaluatorVersion || evaluatorVersion || null,
          requirements_evaluated: Array.isArray(requirementsEvaluated) ? requirementsEvaluated : [],
          requirements_satisfied: Array.isArray(requirementsSatisfied) ? requirementsSatisfied : [],
          requirements_violated: Array.isArray(requirementsViolated) ? requirementsViolated : [],
          evaluated_at: evaluatedAt || act.timestamp || now,
          assistance_history: Array.isArray(act.assistanceHistory) ? act.assistanceHistory : [],
          schema_version: schemaVersion,
          created_at: act.timestamp || now,
        };
        const id = await this.db.local_attempt_evidence.put(row);
        inserted.push({ ...row, id });
      }

      for (const ast of assistanceEvents) {
        const assistanceId =
          ast.assistanceId || ast.assistance_id || `ast_${submissionId}_${Date.now().toString(36)}`;
        if (existingAssistanceIds.has(assistanceId)) continue;
        existingAssistanceIds.add(assistanceId);

        const row = {
          record_kind: "assistance",
          attempt_id: attemptId,
          submission_id: submissionId,
          user_id: userId || attemptRow?.user_id || "anonymous",
          skill_id: ast.skillId || skillId || null,
          diagnostic_status: diagnosticStatus || null,
          action_id: ast.actionId || ast.action_id || null,
          assistance_id: assistanceId,
          sequence_no: null, // Assistance events never consume learner action sequence numbers
          parent_action_id: null,
          assistance_type: ast.type || ast.assistance_type || "hint",
          assistance_level: Number(ast.level ?? ast.assistance_level ?? 1),
          content_ref: String(ast.contentRef || ast.content_ref || ""),
          requested_by_learner: ast.requestedByLearner !== false,
          schema_version: schemaVersion,
          created_at: ast.timestamp || now,
        };
        const id = await this.db.local_attempt_evidence.put(row);
        inserted.push({ ...row, id });
      }

      return inserted;
    };

    if (typeof this.db.transaction === "function") {
      return await this.db.transaction("rw", tables, run);
    }
    return await run();
  }

  /**
   * Records a learner correction as a new action referencing the original action (never overwrites original).
   */
  async recordCorrection(submissionId, correction) {
    return await this.recordEvidenceRecords(submissionId, {
      corrections: [{ ...correction, isCorrection: true }],
      userId: correction?.userId,
      skillId: correction?.skillId,
      diagnosticStatus: correction?.diagnosticStatus,
    });
  }

  /**
   * Records an assistance event without consuming an action sequence number.
   */
  async recordAssistanceEvent(submissionId, assistanceEvent) {
    return await this.recordEvidenceRecords(submissionId, {
      assistanceEvents: [assistanceEvent],
      userId: assistanceEvent?.userId,
      skillId: assistanceEvent?.skillId,
    });
  }

  /**
   * Retrieves ordered actions, corrections, and assistance events for a submission.
   */
  async getEvidenceHistory(submissionId) {
    if (!submissionId || !this.db?.local_attempt_evidence) {
      return { actions: [], corrections: [], assistanceEvents: [] };
    }
    const rows = await this.db.local_attempt_evidence
      .where("submission_id")
      .equals(submissionId)
      .toArray();

    const ordered = [...rows].sort((a, b) => {
      if (a.sequence_no !== null && b.sequence_no !== null) {
        return a.sequence_no - b.sequence_no;
      }
      return String(a.created_at || "").localeCompare(String(b.created_at || ""));
    });

    return {
      actions: ordered.filter((r) => r.record_kind === "action"),
      corrections: ordered.filter((r) => r.record_kind === "correction"),
      assistanceEvents: ordered.filter((r) => r.record_kind === "assistance"),
    };
  }
}

export const attemptRepo = new AttemptRepository();
