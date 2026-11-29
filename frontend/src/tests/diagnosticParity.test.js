/**
 * Tixar Phase 2B.1 — Cross-Subject Diagnostic Parity Test Suite
 *
 * Verifies that canonical DiagnosticEngine.diagnose() consumes:
 * - SUBJECT_MISCONCEPTIONS (.matches / .diagnose adapter) across Physics, Chemistry, Biology, English, Computer Studies
 * - misconceptionRegistry.js (SPEED_AVERAGING_TRAP)
 * - numberSystems.js (NumberClassificationStrategy)
 * While preserving strict evidence traceability and INCONCLUSIVE boundaries.
 */

import { describe, it, expect } from "vitest";
import { diagnosticEngine } from "../domain/diagnostics/index.js";
import { createSubmissionEntity } from "../domain/contracts/SubmissionEntity.js";
import { createEvaluationResult } from "../domain/contracts/EvaluationResultContract.js";
import {
  LEARNING_DIAGNOSIS_STATES,
  DIAGNOSIS_CATEGORIES,
} from "../domain/contracts/LearningDiagnosisContract.js";

function runDiagnosis({ answer, work = "", question }) {
  const submission = createSubmissionEntity({
    questionId: question.id || "q_parity",
    answer,
    work,
    userId: "user_parity",
  });
  const evaluation = createEvaluationResult({
    isCorrect: false,
    studentAnswer: answer,
    userWork: work,
    correctAnswer: question.ans,
    questionWhy: question.why,
  });
  return diagnosticEngine.diagnose({ submission, question, evaluation });
}

describe("Phase 2B.1: Canonical DiagnosticEngine Cross-Subject Parity", () => {
  it("diagnoses Physics mass vs weight misconception with traceable evidence", () => {
    const diag = runDiagnosis({
      answer: "On the moon the mass changes because gravity is weaker",
      question: {
        id: "phys_1",
        subject: "physics",
        skillId: "phys-force-mass-weight",
        q: "Compare the mass and weight of an object on Earth and the Moon.",
        ans: "Mass stays constant; weight decreases on the Moon.",
      },
    });

    expect(diag.state).toBe(LEARNING_DIAGNOSIS_STATES.DIAGNOSED);
    expect(diag.diagnosis.category).toBe(DIAGNOSIS_CATEGORIES.MISCONCEPTION);
    expect(diag.diagnosis.brokenAt).toBe("phys_mass_vs_weight");
    expect(diag.diagnosis.evidenceIds.length).toBeGreaterThan(0);
    expect(diag.repair.skillId).toBe(diag.skill.id);
    expect(diag.retest.skillId).toBe(diag.repair.skillId);
  });

  it("diagnoses Physics speed averaging trap from misconceptionRegistry when working is shown", () => {
    const diag = runDiagnosis({
      answer: "42.5 km/h",
      work: "(50 + 35) / 2 = 42.5",
      question: {
        id: "phys_avg_speed",
        subject: "physics",
        skillId: "phys-kinematics-avg-speed",
        q: "A car travels 50 km at 50 km/h and returns 50 km at 35 km/h. Find the average speed.",
        ans: "41.18 km/h",
      },
    });

    expect(diag.state).toBe(LEARNING_DIAGNOSIS_STATES.DIAGNOSED);
    expect(diag.diagnosis.brokenAt).toBe("SPEED_AVERAGING_TRAP");
    expect(diag.diagnosis.evidenceIds.length).toBeGreaterThan(0);
  });

  it("diagnoses Chemistry pH scale inversion misconception", () => {
    const diag = runDiagnosis({
      answer: "pH 12 because a higher pH is more acidic",
      question: {
        id: "chem_1",
        subject: "chemistry",
        skillId: "chem-acids-ph-scale",
        q: "Which is more acidic: pH 2 or pH 12?",
        ans: "pH 2",
      },
    });

    expect(diag.state).toBe(LEARNING_DIAGNOSIS_STATES.DIAGNOSED);
    expect(diag.diagnosis.category).toBe(DIAGNOSIS_CATEGORIES.MISCONCEPTION);
    expect(diag.diagnosis.brokenAt).toBe("chem_ph_scale_inversion");
    expect(diag.diagnosis.evidenceIds.length).toBeGreaterThan(0);
  });

  it("diagnoses Biology photosynthesis vs respiration misconception", () => {
    const diag = runDiagnosis({
      answer: "Plants only respire at night because photosynthesis happens in the day",
      question: {
        id: "bio_1",
        subject: "biology",
        skillId: "bio-respiration-plants",
        q: "Explain how plants perform cellular respiration and photosynthesis.",
        ans: "Plants photosynthesize in light and respire continuously.",
      },
    });

    expect(diag.state).toBe(LEARNING_DIAGNOSIS_STATES.DIAGNOSED);
    expect(diag.diagnosis.category).toBe(DIAGNOSIS_CATEGORIES.MISCONCEPTION);
    expect(diag.diagnosis.brokenAt).toBe("bio_photosynthesis_vs_respiration");
    expect(diag.diagnosis.evidenceIds.length).toBeGreaterThan(0);
  });

  it("diagnoses English their/there/they're homophone confusion", () => {
    const diag = runDiagnosis({
      answer: "there",
      question: {
        id: "eng_1",
        subject: "english",
        skillId: "eng-homophones-their-there",
        q: "Choose the correct word: The students forgot ___ books.",
        ans: "their",
      },
    });

    expect(diag.state).toBe(LEARNING_DIAGNOSIS_STATES.DIAGNOSED);
    expect(diag.diagnosis.category).toBe(DIAGNOSIS_CATEGORIES.MISCONCEPTION);
    expect(diag.diagnosis.brokenAt).toBe("eng_their_there_theyre");
    expect(diag.diagnosis.evidenceIds.length).toBeGreaterThan(0);
  });

  it("diagnoses Computer Studies RAM vs ROM volatility misconception", () => {
    const diag = runDiagnosis({
      answer: "RAM is permanent non-volatile memory",
      question: {
        id: "comp_1",
        subject: "computer",
        skillId: "comp-memory-ram-rom",
        q: "Compare RAM and ROM in terms of volatility.",
        ans: "RAM is volatile; ROM is non-volatile.",
      },
    });

    expect(diag.state).toBe(LEARNING_DIAGNOSIS_STATES.DIAGNOSED);
    expect(diag.diagnosis.category).toBe(DIAGNOSIS_CATEGORIES.MISCONCEPTION);
    expect(diag.diagnosis.brokenAt).toBe("comp_ram_vs_rom_volatility");
    expect(diag.diagnosis.evidenceIds.length).toBeGreaterThan(0);
  });

  it("diagnoses Mathematics number classification (0 as natural number)", () => {
    const diag = runDiagnosis({
      answer: "It's a natural number.",
      question: {
        id: "math_num_0",
        subject: "math",
        skillId: "math-numbers-classification",
        q: "Is 0 a natural number, whole number, or integer?",
        ans: "Whole number and integer",
      },
    });

    expect(diag.state).toBe(LEARNING_DIAGNOSIS_STATES.DIAGNOSED);
    expect(diag.diagnosis.category).toBe(DIAGNOSIS_CATEGORIES.MISCONCEPTION);
    expect(diag.diagnosis.evidenceIds.length).toBeGreaterThan(0);
  });

  it("returns INCONCLUSIVE when evidence is insufficient (bare wrong number, blank, or mash)", () => {
    const q = {
      id: "math_bare",
      subject: "math",
      skillId: "math-arithmetic-core",
      q: "Calculate 8 + 9",
      ans: "17",
    };

    const bare = runDiagnosis({ answer: "21", question: q });
    expect(bare.state).toBe(LEARNING_DIAGNOSIS_STATES.INCONCLUSIVE);

    const blank = runDiagnosis({ answer: "", question: q });
    expect(blank.state).toBe(LEARNING_DIAGNOSIS_STATES.INCONCLUSIVE);
    expect(blank.status).toBe("blank");

    const mash = runDiagnosis({ answer: "jcddcjdkdkd", question: q });
    expect(mash.state).toBe(LEARNING_DIAGNOSIS_STATES.INCONCLUSIVE);
    expect(mash.diagnosis.category).toBe(DIAGNOSIS_CATEGORIES.MALFORMED);
  });
});
