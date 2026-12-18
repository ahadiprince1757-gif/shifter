import { describe, it, expect } from "vitest";
import {
  UniversalSessionOrchestrator,
  UNIVERSAL_SESSION_STAGES,
} from "../domain/session/UniversalSessionOrchestrator.js";

describe("Phase 4 Task 3: UniversalSessionOrchestrator", () => {
  it("executes the full learning stage lifecycle and preserves CurriculumContext", () => {
    const orch = new UniversalSessionOrchestrator({
      sessionId: "sess_math_1",
      userId: "student_1",
      curriculumContext: {
        subjectId: "mathematics",
        topicId: "linear-equations",
        subtopicId: "one-step-isolation",
        skillId: "math-algebra-linear-equations",
        curriculumVersion: "2026.1",
      },
    });

    expect(orch.stage).toBe(UNIVERSAL_SESSION_STAGES.INITIALIZATION);

    orch.transition(UNIVERSAL_SESSION_STAGES.ASSESSMENT);
    orch.transition(UNIVERSAL_SESSION_STAGES.EVALUATION, {
      evidence: { isCorrect: false },
    });
    orch.transition(UNIVERSAL_SESSION_STAGES.DIAGNOSIS, {
      evidence: { diagnosedSkillId: "math-algebra-linear-equations" },
    });
    orch.transition(UNIVERSAL_SESSION_STAGES.PREREQUISITE_CHECK);
    orch.transition(UNIVERSAL_SESSION_STAGES.REPAIR);
    orch.transition(UNIVERSAL_SESSION_STAGES.CORRECTION);
    orch.transition(UNIVERSAL_SESSION_STAGES.INDEPENDENT_RETEST);
    orch.transition(UNIVERSAL_SESSION_STAGES.VERIFICATION, {
      evidence: { isPassed: true },
    });
    orch.transition(UNIVERSAL_SESSION_STAGES.COMPLETION);

    expect(orch.stage).toBe(UNIVERSAL_SESSION_STAGES.COMPLETION);
    expect(orch.curriculumContext.subtopicId).toBe("one-step-isolation");
    expect(orch.stageEvidence.VERIFICATION.isPassed).toBe(true);
    expect(orch.history.length).toBe(9);
  });

  it("rejects invalid stage transitions deterministically", () => {
    const orch = new UniversalSessionOrchestrator();
    expect(() => orch.transition(UNIVERSAL_SESSION_STAGES.VERIFICATION)).toThrow(
      /Invalid stage transition/
    );
  });

  it("prevents duplicate submissions within the same session", () => {
    const orch = new UniversalSessionOrchestrator();
    expect(orch.beginSubmission("sub_1")).toBe(true);
    expect(() => orch.beginSubmission("sub_1")).toThrow(/Duplicate submission blocked/);

    orch.completeSubmission("sub_1");
    expect(() => orch.beginSubmission("sub_1")).toThrow(/Duplicate submission blocked/);
  });

  it("supports interruption, serialization, and offline session resumption", () => {
    const orch = new UniversalSessionOrchestrator({
      sessionId: "sess_resume_1",
      curriculumContext: {
        subjectId: "chemistry",
        topicId: "structure-of-the-atom",
        subtopicId: "mass-number",
        skillId: "chem-calculate-neutron-number",
      },
    });

    orch.transition(UNIVERSAL_SESSION_STAGES.ASSESSMENT);
    orch.transition(UNIVERSAL_SESSION_STAGES.EVALUATION);
    orch.transition(UNIVERSAL_SESSION_STAGES.DIAGNOSIS);
    orch.transition(UNIVERSAL_SESSION_STAGES.REPAIR);
    orch.interrupt();

    expect(orch.stage).toBe(UNIVERSAL_SESSION_STAGES.INTERRUPTED);

    const snapshot = orch.serialize();
    const restored = UniversalSessionOrchestrator.restore(snapshot);
    expect(restored.stage).toBe(UNIVERSAL_SESSION_STAGES.INTERRUPTED);

    restored.resume();
    expect(restored.stage).toBe(UNIVERSAL_SESSION_STAGES.REPAIR);
    expect(restored.curriculumContext.skillId).toBe("chem-calculate-neutron-number");
  });
});
