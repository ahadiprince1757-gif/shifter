import { describe, it, expect } from "vitest";
import { DiagnosticEngine } from "../domain/diagnostics/engine/DiagnosticEngine.js";
import { universalEvaluationCoordinator } from "../domain/evaluation/index.js";
import { LEARNING_DIAGNOSIS_STATES } from "../domain/contracts/LearningDiagnosisContract.js";

const engine = new DiagnosticEngine();

describe("Phase 4 Task 4: Topic-Independent Diagnostic Mapping", () => {
  it("preserves subtopicId, subskillId, violatedRequirement, and diagnosedSkillId in Chemistry calculation", () => {
    const question = {
      id: "q_chem_molar",
      subject: "chemistry",
      topic: "structure-of-the-atom",
      subtopicId: "relative-molecular-mass",
      skillId: "chem-molar-mass",
      subskillId: "co2-addition",
      q: "Calculate the relative molecular mass of CO2 (C=12, O=16)",
      ans: "44 g/mol",
    };
    const submission = {
      submissionId: "sub_t4_chem",
      studentAnswer: "45 g/mol",
      userWork: "12 + (2 * 16)\n12 + 32\n45",
    };
    const evaluation = universalEvaluationCoordinator.evaluate({ submission, question });
    const diag = engine.diagnose({ submission, question, evaluation });

    expect(diag.state).toBe(LEARNING_DIAGNOSIS_STATES.DIAGNOSED);
    expect(diag.diagnosisStatus).toBe("confirmed");
    expect(diag.subtopicId).toBe("relative-molecular-mass");
    expect(diag.diagnosedSkillId).toBe("chem-molar-mass");
    expect(diag.diagnosedSubskillId).toBe("co2-addition");
    expect(diag.violatedRequirement).toBe("invalid_arithmetic_step");
    expect(diag.evidenceSufficiency).toBe("sufficient");
  });

  it("reports unresolved_skill when a question lacks an explicit skillId without inventing one", () => {
    const question = {
      id: "q_no_skill",
      subject: "physics",
      topic: "kinematics",
      q: "Calculate speed for 100 m in 5 s",
      ans: "20 m/s",
    };
    const submission = {
      submissionId: "sub_t4_noskill",
      studentAnswer: "25 m/s",
      userWork: "100 / 5\n25",
    };
    const evaluation = universalEvaluationCoordinator.evaluate({ submission, question });
    const diag = engine.diagnose({ submission, question, evaluation });

    expect(diag.state).toBe(LEARNING_DIAGNOSIS_STATES.DIAGNOSED);
    expect(diag.diagnosedSkillId).toBe(null);
    expect(diag.diagnosisStatus).toBe("unresolved_skill");
  });

  it("returns insufficient_evidence for INCONCLUSIVE bare wrong answers", () => {
    const question = {
      id: "q_bare",
      subject: "mathematics",
      topic: "arithmetic",
      skillId: "math-arithmetic-addition",
      q: "Calculate 15 + 27",
      ans: "42",
    };
    const submission = {
      submissionId: "sub_t4_bare",
      studentAnswer: "99",
      userWork: "",
    };
    const evaluation = universalEvaluationCoordinator.evaluate({ submission, question });
    const diag = engine.diagnose({ submission, question, evaluation });

    expect(diag.state).toBe(LEARNING_DIAGNOSIS_STATES.INCONCLUSIVE);
    expect(diag.diagnosisStatus).toBe("insufficient_evidence");
    expect(diag.evidenceSufficiency).toBe("insufficient");
  });
});
