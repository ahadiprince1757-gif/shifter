import { describe, it, expect } from "vitest";
import {
  createCurriculumContext,
  extractCurriculumContextFromQuestion,
  validateCurriculumContext,
} from "../domain/contracts/CurriculumContext.js";
import { createSubmissionEntity } from "../domain/contracts/SubmissionEntity.js";
import { createQuestionContract } from "../domain/contracts/EvidenceBundleContract.js";

describe("Phase 4 Task 2: Universal CurriculumContext Contract", () => {
  it("preserves full hierarchy including subtopicId, learningObjectiveId, and curriculumVersion", () => {
    const q = {
      id: "q_chem_neutron_1",
      subject: "chemistry",
      chapter: "atomic-structure",
      topic: "structure-of-the-atom",
      subtopicId: "mass-number",
      skillId: "chem-calculate-neutron-number",
      subskillId: "mass-minus-atomic",
      learningObjectiveId: "obj-chem-atom-03",
      curriculumVersion: "2026.1",
    };

    const ctx = extractCurriculumContextFromQuestion(q);
    expect(ctx.subjectId).toBe("chemistry");
    expect(ctx.chapterId).toBe("atomic-structure");
    expect(ctx.topicId).toBe("structure-of-the-atom");
    expect(ctx.subtopicId).toBe("mass-number");
    expect(ctx.skillId).toBe("chem-calculate-neutron-number");
    expect(ctx.subskillId).toBe("mass-minus-atomic");
    expect(ctx.learningObjectiveId).toBe("obj-chem-atom-03");
    expect(ctx.questionId).toBe("q_chem_neutron_1");
    expect(ctx.curriculumVersion).toBe("2026.1");
    expect(ctx.isSkillScoped).toBe(true);
    expect(ctx.isFullySpecified).toBe(true);
    expect(ctx.missingFields).toEqual([]);
    expect(validateCurriculumContext(ctx, { requireSkill: true })).toBe(true);
  });

  it("never invents missing identifiers and reports missingFields accurately", () => {
    const ctx = extractCurriculumContextFromQuestion({
      id: "q_partial",
      subject: "biology",
      topic: "cell-division",
    });

    expect(ctx.subtopicId).toBe(null);
    expect(ctx.skillId).toBe(null);
    expect(ctx.learningObjectiveId).toBe(null);
    expect(ctx.isSkillScoped).toBe(false);
    expect(ctx.isFullySpecified).toBe(false);
    expect(ctx.missingFields).toEqual(["skillId"]);
    expect(validateCurriculumContext(ctx)).toBe(true);
    expect(() => validateCurriculumContext(ctx, { requireSkill: true })).toThrow(/skillId is required/);
  });

  it("supports multiple distinct skills within one subtopic and shared skills across questions", () => {
    const ctx1 = createCurriculumContext({
      subjectId: "chemistry",
      topicId: "structure-of-the-atom",
      subtopicId: "subatomic-particles",
      skillId: "chem-identify-protons-neutrons-electrons",
      questionId: "q1",
    });
    const ctx2 = createCurriculumContext({
      subjectId: "chemistry",
      topicId: "structure-of-the-atom",
      subtopicId: "subatomic-particles",
      skillId: "chem-determine-atomic-number",
      questionId: "q2",
    });
    const ctx3 = createCurriculumContext({
      subjectId: "chemistry",
      topicId: "isotopes-practice",
      subtopicId: "isotope-notation",
      skillId: "chem-determine-atomic-number",
      questionId: "q3",
    });

    expect(ctx1.subtopicId).toBe(ctx2.subtopicId);
    expect(ctx1.skillId).not.toBe(ctx2.skillId);
    expect(ctx2.skillId).toBe(ctx3.skillId);
    expect(ctx2.topicId).not.toBe(ctx3.topicId);
  });

  it("preserves subtopicId, learningObjectiveId, and curriculumVersion through SubmissionEntity and QuestionContract", () => {
    const q = {
      id: "q_sub_ctx",
      subject: "mathematics",
      topic: "fractions",
      subtopicId: "unlike-denominators",
      skillId: "math-fractions-addition",
      learningObjectiveId: "obj-math-frac-02",
      curriculumVersion: "2026.1",
    };

    const sub = createSubmissionEntity({
      submissionId: "sub_ctx_1",
      questionId: q.id,
      subjectId: q.subject,
      topicId: q.topic,
      question: q,
      answer: "5/6",
    });
    expect(sub.subtopicId).toBe("unlike-denominators");
    expect(sub.learningObjectiveId).toBe("obj-math-frac-02");
    expect(sub.curriculumVersion).toBe("2026.1");

    const qc = createQuestionContract(q);
    expect(qc.subtopicId).toBe("unlike-denominators");
    expect(qc.learningObjectiveId).toBe("obj-math-frac-02");
    expect(qc.curriculumVersion).toBe("2026.1");
  });
});
