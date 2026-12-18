/**
 * Universal Session Orchestrator (Phase 4.2)
 *
 * Authoritative deterministic state machine governing the learning lifecycle
 * across all subjects, topics, and subtopics.
 */

import { createCurriculumContext } from "../contracts/CurriculumContext.js";

export const UNIVERSAL_SESSION_STAGES = Object.freeze({
  INITIALIZATION: "INITIALIZATION",
  ASSESSMENT: "ASSESSMENT",
  EVALUATION: "EVALUATION",
  DIAGNOSIS: "DIAGNOSIS",
  PREREQUISITE_CHECK: "PREREQUISITE_CHECK",
  REPAIR: "REPAIR",
  CORRECTION: "CORRECTION",
  INDEPENDENT_RETEST: "INDEPENDENT_RETEST",
  VERIFICATION: "VERIFICATION",
  COMPLETION: "COMPLETION",
  // Exceptional / terminal states
  INSUFFICIENT_EVIDENCE: "INSUFFICIENT_EVIDENCE",
  UNSUPPORTED_EVALUATION: "UNSUPPORTED_EVALUATION",
  INTERRUPTED: "INTERRUPTED",
  FAILED_REPAIR: "FAILED_REPAIR",
});

const VALID_TRANSITIONS = Object.freeze({
  [UNIVERSAL_SESSION_STAGES.INITIALIZATION]: [
    UNIVERSAL_SESSION_STAGES.ASSESSMENT,
    UNIVERSAL_SESSION_STAGES.INTERRUPTED,
  ],
  [UNIVERSAL_SESSION_STAGES.ASSESSMENT]: [
    UNIVERSAL_SESSION_STAGES.EVALUATION,
    UNIVERSAL_SESSION_STAGES.COMPLETION,
    UNIVERSAL_SESSION_STAGES.INTERRUPTED,
  ],
  [UNIVERSAL_SESSION_STAGES.EVALUATION]: [
    UNIVERSAL_SESSION_STAGES.DIAGNOSIS,
    UNIVERSAL_SESSION_STAGES.UNSUPPORTED_EVALUATION,
    UNIVERSAL_SESSION_STAGES.INSUFFICIENT_EVIDENCE,
    UNIVERSAL_SESSION_STAGES.COMPLETION,
    UNIVERSAL_SESSION_STAGES.INTERRUPTED,
  ],
  [UNIVERSAL_SESSION_STAGES.DIAGNOSIS]: [
    UNIVERSAL_SESSION_STAGES.PREREQUISITE_CHECK,
    UNIVERSAL_SESSION_STAGES.REPAIR,
    UNIVERSAL_SESSION_STAGES.INSUFFICIENT_EVIDENCE,
    UNIVERSAL_SESSION_STAGES.COMPLETION,
    UNIVERSAL_SESSION_STAGES.ASSESSMENT,
    UNIVERSAL_SESSION_STAGES.INTERRUPTED,
  ],
  [UNIVERSAL_SESSION_STAGES.PREREQUISITE_CHECK]: [
    UNIVERSAL_SESSION_STAGES.REPAIR,
    UNIVERSAL_SESSION_STAGES.INDEPENDENT_RETEST,
    UNIVERSAL_SESSION_STAGES.INTERRUPTED,
  ],
  [UNIVERSAL_SESSION_STAGES.REPAIR]: [
    UNIVERSAL_SESSION_STAGES.CORRECTION,
    UNIVERSAL_SESSION_STAGES.INDEPENDENT_RETEST,
    UNIVERSAL_SESSION_STAGES.FAILED_REPAIR,
    UNIVERSAL_SESSION_STAGES.INTERRUPTED,
  ],
  [UNIVERSAL_SESSION_STAGES.CORRECTION]: [
    UNIVERSAL_SESSION_STAGES.INDEPENDENT_RETEST,
    UNIVERSAL_SESSION_STAGES.REPAIR,
    UNIVERSAL_SESSION_STAGES.FAILED_REPAIR,
    UNIVERSAL_SESSION_STAGES.INTERRUPTED,
  ],
  [UNIVERSAL_SESSION_STAGES.INDEPENDENT_RETEST]: [
    UNIVERSAL_SESSION_STAGES.VERIFICATION,
    UNIVERSAL_SESSION_STAGES.INTERRUPTED,
  ],
  [UNIVERSAL_SESSION_STAGES.VERIFICATION]: [
    UNIVERSAL_SESSION_STAGES.COMPLETION,
    UNIVERSAL_SESSION_STAGES.ASSESSMENT,
    UNIVERSAL_SESSION_STAGES.REPAIR,
    UNIVERSAL_SESSION_STAGES.FAILED_REPAIR,
    UNIVERSAL_SESSION_STAGES.INSUFFICIENT_EVIDENCE,
    UNIVERSAL_SESSION_STAGES.INTERRUPTED,
  ],
  [UNIVERSAL_SESSION_STAGES.INSUFFICIENT_EVIDENCE]: [
    UNIVERSAL_SESSION_STAGES.ASSESSMENT,
    UNIVERSAL_SESSION_STAGES.REPAIR,
    UNIVERSAL_SESSION_STAGES.COMPLETION,
    UNIVERSAL_SESSION_STAGES.INTERRUPTED,
  ],
  [UNIVERSAL_SESSION_STAGES.UNSUPPORTED_EVALUATION]: [
    UNIVERSAL_SESSION_STAGES.ASSESSMENT,
    UNIVERSAL_SESSION_STAGES.COMPLETION,
    UNIVERSAL_SESSION_STAGES.INTERRUPTED,
  ],
  [UNIVERSAL_SESSION_STAGES.FAILED_REPAIR]: [
    UNIVERSAL_SESSION_STAGES.REPAIR,
    UNIVERSAL_SESSION_STAGES.ASSESSMENT,
    UNIVERSAL_SESSION_STAGES.COMPLETION,
    UNIVERSAL_SESSION_STAGES.INTERRUPTED,
  ],
  [UNIVERSAL_SESSION_STAGES.INTERRUPTED]: [
    UNIVERSAL_SESSION_STAGES.ASSESSMENT,
    UNIVERSAL_SESSION_STAGES.REPAIR,
    UNIVERSAL_SESSION_STAGES.INDEPENDENT_RETEST,
    UNIVERSAL_SESSION_STAGES.COMPLETION,
  ],
  [UNIVERSAL_SESSION_STAGES.COMPLETION]: [
    UNIVERSAL_SESSION_STAGES.ASSESSMENT,
  ],
});

export class UniversalSessionOrchestrator {
  constructor({
    sessionId = null,
    userId = "anonymous",
    curriculumContext = null,
    stage = UNIVERSAL_SESSION_STAGES.INITIALIZATION,
    preInterruptionStage = null,
    processedSubmissionIds = [],
    inFlightSubmissionId = null,
    stageEvidence = {},
    history = [],
  } = {}) {
    this.sessionId = sessionId || `sess_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    this.userId = userId || "anonymous";
    this.curriculumContext = curriculumContext
      ? createCurriculumContext(curriculumContext)
      : null;
    this.stage = Object.values(UNIVERSAL_SESSION_STAGES).includes(stage)
      ? stage
      : UNIVERSAL_SESSION_STAGES.INITIALIZATION;
    this.preInterruptionStage = preInterruptionStage || null;
    this.processedSubmissionIds = new Set(processedSubmissionIds);
    this.inFlightSubmissionId = inFlightSubmissionId || null;
    this.stageEvidence = { ...stageEvidence };
    this.history = Array.isArray(history) ? [...history] : [];
  }

  canTransition(nextStage) {
    const allowed = VALID_TRANSITIONS[this.stage] || [];
    return allowed.includes(nextStage);
  }

  transition(nextStage, payload = {}) {
    if (!Object.values(UNIVERSAL_SESSION_STAGES).includes(nextStage)) {
      throw new Error(`[UniversalSessionOrchestrator] Unknown stage: ${nextStage}`);
    }
    if (!this.canTransition(nextStage)) {
      const err = new Error(
        `[UniversalSessionOrchestrator] Invalid stage transition: ${this.stage} -> ${nextStage}`
      );
      err.code = "INVALID_STAGE_TRANSITION";
      throw err;
    }

    const fromStage = this.stage;
    if (nextStage === UNIVERSAL_SESSION_STAGES.INTERRUPTED) {
      this.preInterruptionStage = fromStage;
    }

    this.stage = nextStage;
    if (payload.curriculumContext) {
      this.curriculumContext = createCurriculumContext(payload.curriculumContext);
    }
    if (payload.evidence && typeof payload.evidence === "object") {
      this.stageEvidence = {
        ...this.stageEvidence,
        [nextStage]: payload.evidence,
      };
    }

    this.history.push({
      from: fromStage,
      to: nextStage,
      timestamp: new Date().toISOString(),
    });

    return this.stage;
  }

  beginSubmission(submissionId) {
    if (!submissionId) {
      throw new Error("[UniversalSessionOrchestrator] submissionId is required");
    }
    if (this.inFlightSubmissionId === submissionId || this.processedSubmissionIds.has(submissionId)) {
      const err = new Error(
        `[UniversalSessionOrchestrator] Duplicate submission blocked: ${submissionId}`
      );
      err.code = "DUPLICATE_SUBMISSION";
      throw err;
    }
    this.inFlightSubmissionId = submissionId;
    return true;
  }

  completeSubmission(submissionId) {
    if (submissionId) {
      this.processedSubmissionIds.add(submissionId);
    }
    if (this.inFlightSubmissionId === submissionId) {
      this.inFlightSubmissionId = null;
    }
  }

  interrupt() {
    if (this.stage === UNIVERSAL_SESSION_STAGES.INTERRUPTED) return this.stage;
    return this.transition(UNIVERSAL_SESSION_STAGES.INTERRUPTED);
  }

  resume() {
    if (this.stage !== UNIVERSAL_SESSION_STAGES.INTERRUPTED) {
      return this.stage;
    }
    const target =
      this.preInterruptionStage && this.canTransition(this.preInterruptionStage)
        ? this.preInterruptionStage
        : UNIVERSAL_SESSION_STAGES.ASSESSMENT;
    this.preInterruptionStage = null;
    return this.transition(target);
  }

  serialize() {
    return {
      sessionId: this.sessionId,
      userId: this.userId,
      curriculumContext: this.curriculumContext,
      stage: this.stage,
      preInterruptionStage: this.preInterruptionStage,
      processedSubmissionIds: [...this.processedSubmissionIds],
      inFlightSubmissionId: this.inFlightSubmissionId,
      stageEvidence: this.stageEvidence,
      history: [...this.history],
    };
  }

  static restore(snapshot) {
    if (!snapshot || typeof snapshot !== "object") {
      throw new Error("[UniversalSessionOrchestrator] Valid snapshot object is required");
    }
    return new UniversalSessionOrchestrator(snapshot);
  }
}
