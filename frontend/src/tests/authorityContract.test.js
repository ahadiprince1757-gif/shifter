import { describe, it, expect } from "vitest";
import {
  AUTHORITY_STATUS,
  DATA_CATEGORIES,
  CLIENT_OBSERVATION_FIELDS,
  SERVER_AUTHORITATIVE_FIELDS,
  CONTRACT_VERSIONS,
  VERSION_STAMP_SCHEMA,
  createVersionStamp,
  validateVersionStamp,
  extractClientObservations,
  createSubmissionEntity,
  validateSubmissionEntity,
  createLearningDiagnosis,
  validateLearningDiagnosis,
  LEARNING_DIAGNOSIS_STATES,
} from "../domain/contracts/index.js";

describe("Phase 1 — Trust Model & Versioned Contracts", () => {
  it("defines the 4 canonical authority statuses and 4 data categories", () => {
    expect(Object.values(AUTHORITY_STATUS)).toEqual([
      "PROVISIONAL_CLIENT",
      "SERVER_VERIFIED",
      "SERVER_OVERRIDDEN",
      "INCONCLUSIVE",
    ]);
    expect(Object.values(DATA_CATEGORIES)).toEqual([
      "RAW_EVIDENCE",
      "PROVISIONAL_CLIENT_OBSERVATION",
      "SERVER_AUTHORITATIVE_RESULT",
      "SERVER_DERIVED_STATE",
    ]);
    expect(CLIENT_OBSERVATION_FIELDS).toEqual([
      "client_is_correct",
      "client_score",
      "client_diagnosis",
      "client_skill_id",
      "client_verification_result",
    ]);
    expect(SERVER_AUTHORITATIVE_FIELDS).toContain("authority_status");
  });

  it("stamps every SubmissionEntity with PROVISIONAL_CLIENT authority and all 5 versions", () => {
    const sub = createSubmissionEntity({
      questionId: "q_alg_1",
      answer: "5",
      work: "2x = 10 -> x = 5",
    });

    expect(sub.authority_status).toBe(AUTHORITY_STATUS.PROVISIONAL_CLIENT);
    for (const field of VERSION_STAMP_SCHEMA) {
      expect(typeof sub[field]).toBe("string");
      expect(sub[field].length).toBeGreaterThan(0);
    }
    expect(validateSubmissionEntity(sub)).toBe(true);

    expect(() =>
      validateSubmissionEntity({ ...sub, authority_status: "CLIENT_FINAL" })
    ).toThrow(/Invalid authority_status/);

    expect(() =>
      validateSubmissionEntity({ ...sub, content_version: "" })
    ).toThrow(/content_version/);
  });

  it("stamps every LearningDiagnosis with PROVISIONAL_CLIENT authority and all 5 versions", () => {
    const ld = createLearningDiagnosis({
      state: LEARNING_DIAGNOSIS_STATES.CORRECT,
      subject: "math",
      topic: "algebra",
      skill: { id: "linear_equations", name: "Linear Equations" },
      content_version: "2.1.0",
      question_version: "1.4.0",
    });

    expect(ld.authority_status).toBe(AUTHORITY_STATUS.PROVISIONAL_CLIENT);
    expect(ld.content_version).toBe("2.1.0");
    expect(ld.question_version).toBe("1.4.0");
    expect(ld.grader_version).toBe(CONTRACT_VERSIONS.GRADER_VERSION);
    expect(ld.diagnostic_engine_version).toBe(CONTRACT_VERSIONS.DIAGNOSTIC_ENGINE_VERSION);
    expect(ld.schema_version).toBe(CONTRACT_VERSIONS.SCHEMA_VERSION);
    expect(validateLearningDiagnosis(ld)).toBe(true);

    expect(() =>
      validateLearningDiagnosis({ ...ld, authority_status: "FORGED" })
    ).toThrow(/Invalid authority_status/);
  });

  it("validates version stamps and extracts provisional client observations without server promotion", () => {
    const stamp = createVersionStamp({ graderVersion: "3.0.1" });
    expect(validateVersionStamp(stamp)).toBe(true);
    expect(stamp.grader_version).toBe("3.0.1");

    const obs = extractClientObservations({
      isCorrect: true,
      score: 100,
      diagnosis: "sign_error",
      skillId: "math_signs",
      verification_result: { isPassed: true },
    });

    expect(obs).toEqual({
      client_is_correct: true,
      client_score: 100,
      client_diagnosis: "sign_error",
      client_skill_id: "math_signs",
      client_verification_result: { isPassed: true },
    });
    expect(obs.server_is_correct).toBeUndefined();
    expect(obs.authority_status).toBeUndefined();
  });
});
