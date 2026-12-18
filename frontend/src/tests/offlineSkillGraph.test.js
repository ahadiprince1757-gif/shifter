import { describe, it, expect } from "vitest";
import {
  OfflineSkillGraph,
  offlineSkillGraph,
} from "../domain/curriculum/OfflineSkillGraph.js";

describe("Phase 4 Task 5: Offline Prerequisite Skill Graph", () => {
  it("traverses REQUIRES edges deterministically offline (fraction addition -> common denominator -> equivalent)", () => {
    const prereqs = offlineSkillGraph.getPrerequisites("math-fractions-addition");
    expect(prereqs.map((e) => e.toSkill)).toEqual([
      "math-fractions-common-denominator",
      "math-fractions-equivalent",
    ]);
  });

  it("ignores PRECEDES edges for prerequisite repair blocking", () => {
    const g = new OfflineSkillGraph([
      { id: "p1", fromSkill: "skill-b", toSkill: "skill-a", type: "PRECEDES", active: true },
    ]);
    const res = g.resolvePrerequisiteRepair("skill-b", {});
    expect(res.requiresPrerequisiteRepair).toBe(false);
    expect(res.selectedPrerequisiteSkillId).toBe(null);
  });

  it("selects unverified foundational prerequisite while preserving originalDiagnosedSkillId", () => {
    // Neither prerequisite is verified -> selects deepest foundational skill
    const res1 = offlineSkillGraph.resolvePrerequisiteRepair("math-fractions-addition", {});
    expect(res1.requiresPrerequisiteRepair).toBe(true);
    expect(res1.selectedPrerequisiteSkillId).toBe("math-fractions-equivalent");
    expect(res1.originalDiagnosedSkillId).toBe("math-fractions-addition");

    // Historical score alone without independently_verified does NOT satisfy prerequisite
    const resScoreOnly = offlineSkillGraph.resolvePrerequisiteRepair("math-fractions-addition", {
      "math-fractions-equivalent": { mastery_score: 0.9, acquisition_status: "assisted" },
      "math-fractions-common-denominator": { mastery_score: 0.9, acquisition_status: "assisted" },
    });
    expect(resScoreOnly.requiresPrerequisiteRepair).toBe(true);

    // When both prerequisites are independently_verified, no prerequisite repair is needed
    const resVerified = offlineSkillGraph.resolvePrerequisiteRepair("math-fractions-addition", {
      "math-fractions-equivalent": { acquisition_status: "independently_verified" },
      "math-fractions-common-denominator": { acquisition_status: "independently_verified" },
    });
    expect(resVerified.requiresPrerequisiteRepair).toBe(false);
    expect(resVerified.selectedPrerequisiteSkillId).toBe(null);
  });

  it("detects and rejects circular REQUIRES dependencies", () => {
    const cyclic = new OfflineSkillGraph([
      { id: "c1", fromSkill: "skill-a", toSkill: "skill-b", type: "REQUIRES", active: true },
      { id: "c2", fromSkill: "skill-b", toSkill: "skill-a", type: "REQUIRES", active: true },
    ]);
    const val = cyclic.validateGraph();
    expect(val.valid).toBe(false);
    expect(() => cyclic.getPrerequisites("skill-a")).toThrow(/Circular REQUIRES dependency/);
  });
});
