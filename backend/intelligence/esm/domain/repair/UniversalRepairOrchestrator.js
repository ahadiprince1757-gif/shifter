/**
 * Universal Repair Orchestrator (Phase 4.5 & 4.6)
 *
 * Coordinates targeted repair across all subjects and topics by reusing:
 * - OfflineSkillGraph (prerequisite resolution)
 * - repairInterventionSelector (createRepairPlan)
 * - VerifyRepairUseCase (independent retesting with Diagnosed Skill === Repair Skill === Retest Skill)
 *
 * Does NOT create a competing repair or evaluation engine.
 */

import { offlineSkillGraph } from "../curriculum/OfflineSkillGraph.js";
import { createRepairPlan } from "../../utils/repairInterventionSelector.js";
import { VerifyRepairUseCase } from "../../application/use-cases/VerifyRepair.js";

export const REPAIR_ACTIVITY_TYPES = Object.freeze({
  FOCUSED_EXPLANATION: "focused_explanation",
  WORKED_EXAMPLE: "worked_example",
  GUIDED_PRACTICE: "guided_practice",
  STEP_CORRECTION: "step_correction",
  CONCEPT_DISTINCTION: "concept_distinction",
  RULE_APPLICATION: "rule_application",
  DIAGRAM_INTERPRETATION: "diagram_interpretation",
  SEQUENCE_RECONSTRUCTION: "sequence_reconstruction",
  INDEPENDENT_PRACTICE: "independent_practice",
});

export const VERIFICATION_STATES = Object.freeze({
  INDEPENDENTLY_VERIFIED: "independently_verified",
  CORRECT_WITH_ASSISTANCE: "correct_with_assistance",
  INCORRECT: "incorrect",
  PARTIALLY_CORRECT: "partially_correct",
  INCOMPLETE: "incomplete",
  INSUFFICIENT_EVIDENCE: "insufficient_evidence",
  UNSUPPORTED_EVALUATION: "unsupported_evaluation",
});

function selectActivityType(diagnosis, question) {
  const cat = diagnosis?.diagnosis?.category;
  if (Array.isArray(question?.expectedSequence) && question.expectedSequence.length > 0) {
    return REPAIR_ACTIVITY_TYPES.SEQUENCE_RECONSTRUCTION;
  }
  if (cat === "procedural_error") return REPAIR_ACTIVITY_TYPES.STEP_CORRECTION;
  if (cat === "misconception") return REPAIR_ACTIVITY_TYPES.CONCEPT_DISTINCTION;
  if (cat === "incomplete_answer") return REPAIR_ACTIVITY_TYPES.GUIDED_PRACTICE;
  return REPAIR_ACTIVITY_TYPES.FOCUSED_EXPLANATION;
}

export class UniversalRepairOrchestrator {
  constructor({
    skillGraph = offlineSkillGraph,
    verifyRepairUseCase = new VerifyRepairUseCase(),
  } = {}) {
    this.skillGraph = skillGraph;
    this.verifyRepairUseCase = verifyRepairUseCase;
  }

  prepareRepair({
    sessionId = null,
    question = {},
    diagnosis = {},
    studentAnswer = "",
    learnerSkillStates = {},
    subject = null,
    chapter = null,
    topic = null,
  }) {
    const diagnosedSkillId =
      diagnosis?.diagnosedSkillId || diagnosis?.skill?.id || question?.skillId || null;

    const prereqResolution = this.skillGraph.resolvePrerequisiteRepair(
      diagnosedSkillId,
      learnerSkillStates
    );

    const repairPlan = createRepairPlan({
      question,
      feedback: {
        teacherDiagnosis: diagnosis,
        diagnosis,
      },
      studentAnswer,
      subject: subject || diagnosis?.subject || question?.subject,
      chapter: chapter || question?.chapter,
      topic: topic || diagnosis?.topic || question?.topic,
    });

    const activityType = selectActivityType(diagnosis, question);

    return Object.freeze({
      repairId: `rep_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      sessionId,
      diagnosisId: diagnosis?.diagnosisId || null,
      subjectId: diagnosis?.subject || question?.subject || "general",
      topicId: diagnosis?.topic || question?.topic || "general",
      subtopicId: diagnosis?.subtopicId || question?.subtopicId || null,
      diagnosedSkillId,
      prerequisiteSkillId: prereqResolution.selectedPrerequisiteSkillId,
      requiresPrerequisiteRepair: prereqResolution.requiresPrerequisiteRepair,
      activeTargetSkillId: prereqResolution.selectedPrerequisiteSkillId || diagnosedSkillId,
      errorClassification: diagnosis?.diagnosis?.category || null,
      violatedRequirement: diagnosis?.violatedRequirement || null,
      activityType,
      repairPlan,
      assistanceLevel: 0,
      prerequisiteCompleted: !prereqResolution.requiresPrerequisiteRepair,
    });
  }

  async verifyRetest({
    repairContext,
    retestQuestion,
    originalDiagnosis,
    studentAnswer = "",
    userWork = "",
    userId = "anonymous",
    topicId = null,
    originalQuestionIndex = null,
    retestSubmissionId = null,
    wasAssisted = false,
    assistanceLevel = null,
    transitionMode = "confirmed",
  }) {
    const res = await this.verifyRepairUseCase.execute({
      repairPlan: repairContext?.repairPlan,
      retestQuestion,
      originalDiagnosis,
      studentAnswer,
      userWork,
      userId,
      topicId,
      originalQuestionIndex,
      retestSubmissionId,
      transitionMode,
      evidenceContext: {
        isOriginal: false,
        isCorrection: false,
        wasAssisted: Boolean(wasAssisted),
        assistanceLevel: wasAssisted ? assistanceLevel ?? 1 : null,
      },
    });

    let verificationState = VERIFICATION_STATES.INCORRECT;
    if (res.isPassed) {
      verificationState = wasAssisted
        ? VERIFICATION_STATES.CORRECT_WITH_ASSISTANCE
        : VERIFICATION_STATES.INDEPENDENTLY_VERIFIED;
    }

    return {
      ...res,
      verificationState,
      diagnosedSkillId: repairContext?.diagnosedSkillId || res.verification?.diagnosedSkillId,
    };
  }
}
