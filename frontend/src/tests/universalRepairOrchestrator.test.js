import { describe, it, expect } from "vitest";
import {
  UniversalRepairOrchestrator,
  REPAIR_ACTIVITY_TYPES,
  VERIFICATION_STATES,
} from "../domain/repair/UniversalRepairOrchestrator.js";
import { DiagnosticEngine } from "../domain/diagnostics/engine/DiagnosticEngine.js";
import { universalEvaluationCoordinator } from "../domain/evaluation/index.js";
import { VerifyRepairUseCase } from "../application/use-cases/VerifyRepair.js";

const engine = new DiagnosticEngine();

describe("Phase 4 Tasks 6–7: Universal Repair Orchestrator & Independent Retesting", () => {
  it("resolves prerequisite when unverified, preserves diagnosedSkillId, and selects appropriate repair activity", () => {
    const orchestrator = new UniversalRepairOrchestrator();
    const question = {
      id: "q_frac_add_1",
      subject: "mathematics",
      topic: "fractions",
      subtopicId: "unlike-denominators",
      skillId: "math-fractions-addition",
      q: "Add 1/2 + 1/3",
      ans: "5/6",
    };
    const submission = {
      submissionId: "sub_rep_1",
      studentAnswer: "2/5",
      userWork: "1/2 + 1/3 = 2/5",
    };
    const evaluation = universalEvaluationCoordinator.evaluate({ submission, question });
    const diagnosis = engine.diagnose({ submission, question, evaluation });

    const repairCtx = orchestrator.prepareRepair({
      sessionId: "sess_1",
      question,
      diagnosis,
      studentAnswer: "2/5",
      learnerSkillStates: {}, // Prerequisites not yet verified
    });

    expect(repairCtx.diagnosedSkillId).toBe("math-fractions-addition");
    expect(repairCtx.requiresPrerequisiteRepair).toBe(true);
    expect(repairCtx.prerequisiteSkillId).toBe("math-fractions-equivalent");
    expect(repairCtx.activeTargetSkillId).toBe("math-fractions-equivalent");
    expect(repairCtx.activityType).toBe(REPAIR_ACTIVITY_TYPES.STEP_CORRECTION);
  });

  it("distinguishes assisted success from independent verification and enforces skill invariant", async () => {
    const resolvedMistakes = [];
    const verifyUseCase = new VerifyRepairUseCase({
      async resolveMistake(entry) {
        resolvedMistakes.push(entry);
        return { resolved: true, deduplicated: false };
      },
    });
    const orchestrator = new UniversalRepairOrchestrator({ verifyRepairUseCase: verifyUseCase });

    const question = {
      id: "q_bio_seq",
      subject: "biology",
      topic: "cell-division",
      skillId: "bio-mitosis-sequence",
      q: "Order mitosis",
      expectedSequence: ["Prophase", "Metaphase", "Anaphase", "Telophase"],
    };
    const submission = {
      submissionId: "sub_bio_rep",
      studentAnswer: "Prophase -> Anaphase -> Metaphase -> Telophase",
      userWork: "",
    };
    const evaluation = universalEvaluationCoordinator.evaluate({ submission, question });
    const diagnosis = engine.diagnose({ submission, question, evaluation });

    const repairCtx = orchestrator.prepareRepair({
      sessionId: "sess_bio",
      question,
      diagnosis,
      studentAnswer: submission.studentAnswer,
    });
    expect(repairCtx.activityType).toBe(REPAIR_ACTIVITY_TYPES.SEQUENCE_RECONSTRUCTION);

    const retestQ = {
      id: "q_bio_retest",
      subject: "biology",
      skillId: "bio-mitosis-sequence",
      q: "Order mitosis",
      expectedSequence: ["Prophase", "Metaphase", "Anaphase", "Telophase"],
    };

    // Assisted pass -> CORRECT_WITH_ASSISTANCE (not INDEPENDENTLY_VERIFIED)
    const assistedRes = await orchestrator.verifyRetest({
      repairContext: repairCtx,
      retestQuestion: retestQ,
      originalDiagnosis: diagnosis,
      studentAnswer: "Prophase -> Metaphase -> Anaphase -> Telophase",
      wasAssisted: true,
      assistanceLevel: 1,
    });
    expect(assistedRes.isPassed).toBe(true);
    expect(assistedRes.verificationState).toBe(VERIFICATION_STATES.CORRECT_WITH_ASSISTANCE);

    // Independent pass -> INDEPENDENTLY_VERIFIED
    const indepRes = await orchestrator.verifyRetest({
      repairContext: repairCtx,
      retestQuestion: retestQ,
      originalDiagnosis: diagnosis,
      studentAnswer: "Prophase -> Metaphase -> Anaphase -> Telophase",
      wasAssisted: false,
      topicId: "cell-division",
      originalQuestionIndex: 0,
    });
    expect(indepRes.isPassed).toBe(true);
    expect(indepRes.verificationState).toBe(VERIFICATION_STATES.INDEPENDENTLY_VERIFIED);
    expect(resolvedMistakes.length).toBe(1);

    // Mismatched retest skill -> RETEST_SKILL_MISMATCH
    await expect(
      orchestrator.verifyRetest({
        repairContext: repairCtx,
        retestQuestion: { id: "q_wrong_skill", subject: "biology", skillId: "bio-photosynthesis", ans: "x" },
        originalDiagnosis: diagnosis,
        studentAnswer: "x",
      })
    ).rejects.toThrow(/RETEST_SKILL_MISMATCH/);
  });
});
