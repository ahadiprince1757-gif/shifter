import { describe, it, expect } from "vitest";
import {
  EvaluatorRegistry,
  UniversalEvaluationCoordinator,
  universalEvaluationCoordinator,
} from "../domain/evaluation/index.js";
import { EVALUATION_MODES } from "../domain/evaluation/UniversalEvaluatorContract.js";
import { SubmitAnswerUseCase } from "../application/use-cases/SubmitAnswer.js";
import { AttemptRepository } from "../infrastructure/repositories/AttemptRepository.js";
import { createTestBackendAuthorityTransport } from "./helpers/backendAuthorityTransport.js";

describe("Phase 2: Universal Deterministic Evaluation Framework", () => {
  it("A. handles unsupported subject gracefully without crashing and is deterministic", () => {
    const emptyRegistry = new EvaluatorRegistry();
    const coord = new UniversalEvaluationCoordinator(emptyRegistry);

    const res = coord.evaluate({
      submission: { submissionId: "sub_unsup", answer: "42" },
      question: { id: "q_1", subject: "Music", ans: "42" },
    });

    expect(res.evaluatorId).toBe("unsupported_subject");
    expect(res.evaluationState).toBe("not_evaluated");
    expect(res.evidenceSufficient).toBe(false);

    // Determinism check on shared coordinator
    const r1 = universalEvaluationCoordinator.evaluate({
      submission: { submissionId: "sub_det", answer: "1/2" },
      question: { id: "q_det", subject: "Mathematics", q: "Simplify 4/8", ans: "1/2" },
    });
    const r2 = universalEvaluationCoordinator.evaluate({
      submission: { submissionId: "sub_det", answer: "1/2" },
      question: { id: "q_det", subject: "Mathematics", q: "Simplify 4/8", ans: "1/2" },
    });
    expect(r1.isCorrect).toBe(r2.isCorrect);
    expect(r1.requirementsSatisfied).toEqual(r2.requirementsSatisfied);
  });

  it("B. Mathematics adapter supports sequential step evaluation and retrospective evaluation", () => {
    const q = { id: "q_alg", subject: "Mathematics", q: "Solve 2x + 3 = 11", ans: "4" };

    const seqValid = universalEvaluationCoordinator.evaluate({
      submission: { submissionId: "sub_seq_math", answer: "" },
      question: q,
      mode: EVALUATION_MODES.SEQUENTIAL,
      previousActions: [{ content: "2x + 3 = 11" }],
      currentAction: { content: "2x = 11 - 3" },
    });
    expect(seqValid.isCorrect).toBe(true);

    const seqBad = universalEvaluationCoordinator.evaluate({
      submission: { submissionId: "sub_seq_math", answer: "" },
      question: q,
      mode: EVALUATION_MODES.SEQUENTIAL,
      previousActions: [{ content: "2x + 3 = 11" }],
      currentAction: { content: "2x = 11 + 3" },
    });
    expect(seqBad.isCorrect).toBe(false);
    expect(seqBad.requirementsViolated).toContain("transposition_sign_flip");
  });

  it("C. Chemistry adapter evaluates molar mass steps and unit requirements", () => {
    const q = {
      id: "q_chem_co2",
      subject: "Chemistry",
      q: "Calculate the relative molecular mass of CO2 (C=12, O=16)",
      ans: "44 g/mol",
    };

    const badAdd = universalEvaluationCoordinator.evaluate({
      submission: { submissionId: "sub_chem_1", answer: "45", work: "12 + 16 * 2 = 45" },
      question: q,
    });
    expect(badAdd.evaluatorId).toBe("chem_deterministic_v1");
    expect(badAdd.isCorrect).toBe(false);
    expect(badAdd.firstInvalidStepIndex).toBe(0);
    expect(badAdd.requirementsViolated).toContain("required_unit");
  });

  it("D. Physics adapter accepts equivalent units, rejects missing units, and detects partial explanation", () => {
    const qSpeed = {
      id: "q_phys_1",
      subject: "Physics",
      q: "Calculate speed of 36 km in 1 hour in m/s",
      ans: "10 m/s",
    };

    const equiv = universalEvaluationCoordinator.evaluate({
      submission: { submissionId: "sub_phys_1", answer: "36 km/h" },
      question: qSpeed,
    });
    expect(equiv.evaluatorId).toBe("phys_deterministic_v1");
    expect(equiv.isCorrect).toBe(true);
    expect(equiv.requirementsSatisfied).toContain("required_unit");

    const missingUnit = universalEvaluationCoordinator.evaluate({
      submission: { submissionId: "sub_phys_2", answer: "10" },
      question: qSpeed,
    });
    expect(missingUnit.isCorrect).toBe(false);
    expect(missingUnit.missingRequirements).toContain("required_unit");

    const partialExplain = universalEvaluationCoordinator.evaluate({
      submission: { submissionId: "sub_phys_3", answer: "10 m/s", work: "speed = 10 m/s" },
      question: { ...qSpeed, requiredConcepts: ["distance", "time"] },
    });
    expect(partialExplain.evaluationState).toBe("partially_correct");
    expect(partialExplain.missingRequirements).toEqual(["distance", "time"]);
  });

  it("E. English adapter enforces explicit grammar/punctuation criteria and stays honest on subjective prompts", () => {
    const qGram = {
      id: "q_eng_1",
      subject: "English",
      q: "Rewrite in past tense",
      ans: "She went home.",
      acceptedAnswers: ["She went home.", "She walked home."],
      requireCapitalization: true,
      requireEndPunctuation: true,
    };

    const missingPunct = universalEvaluationCoordinator.evaluate({
      submission: { submissionId: "sub_eng_1", answer: "she went home" },
      question: qGram,
    });
    expect(missingPunct.evaluatorId).toBe("eng_deterministic_v1");
    expect(missingPunct.isCorrect).toBe(false);
    expect(missingPunct.missingRequirements).toEqual(["capitalization", "end_punctuation"]);

    const subj = universalEvaluationCoordinator.evaluate({
      submission: { submissionId: "sub_eng_2", answer: "I believe the author uses irony effectively." },
      question: { id: "q_eng_essay", subject: "English", q: "Discuss the author's tone.", subjective: true },
    });
    expect(subj.evaluationState).toBe("insufficient_evidence");
    expect(subj.evidenceSufficient).toBe(false);
  });

  it("F. Biology adapter evaluates process sequences and partial terminology coverage", () => {
    const qMitosis = {
      id: "q_bio_seq",
      subject: "Biology",
      q: "Order the stages of mitosis",
      expectedSequence: ["Prophase", "Metaphase", "Anaphase", "Telophase"],
    };

    const badSeq = universalEvaluationCoordinator.evaluate({
      submission: { submissionId: "sub_bio_1", answer: "Prophase -> Anaphase -> Metaphase -> Telophase" },
      question: qMitosis,
    });
    expect(badSeq.evaluatorId).toBe("bio_deterministic_v1");
    expect(badSeq.isCorrect).toBe(false);
    expect(badSeq.requirementsViolated).toContain("process_sequence");

    const partialTerm = universalEvaluationCoordinator.evaluate({
      submission: { submissionId: "sub_bio_2", answer: "Plants use chlorophyll and sunlight" },
      question: {
        id: "q_bio_photo",
        subject: "Biology",
        q: "Explain photosynthesis",
        requiredConcepts: ["chlorophyll", "sunlight", "carbon dioxide", "glucose"],
      },
    });
    expect(partialTerm.evaluationState).toBe("partially_correct");
    expect(partialTerm.matchedConcepts).toEqual(["chlorophyll", "sunlight"]);
    expect(partialTerm.missingConcepts).toEqual(["carbon dioxide", "glucose"]);
  });

  it("G. SubmitAnswerUseCase integrates coordinator metadata without breaking DiagnosticEngine", async () => {
    const bioQuestion = {
      id: "q_bio_u1",
      subject: "Biology",
      q: "Order mitosis",
      expectedSequence: ["Prophase", "Metaphase", "Anaphase", "Telophase"],
      skillId: "bio-mitosis-sequence",
    };
    const useCase = new SubmitAnswerUseCase(
      new AttemptRepository(null),
      { async saveMistake() { return { saved: true }; } },
      createTestBackendAuthorityTransport({ [bioQuestion.id]: bioQuestion })
    );

    const res = await useCase.execute({
      submissionId: "sub_usecase_bio",
      userId: "user_1",
      subjectId: "Biology",
      topicId: "cell-division",
      chapterId: "ch1",
      question: bioQuestion,
      answer: "Prophase -> Metaphase -> Anaphase -> Telophase",
    });

    expect(res.isCorrect).toBe(true);
    expect(res.diagnosis.state).toBe("CORRECT");
  }, 15000);

  it("H. Phase 2.1 authority & provenance: eliminates rawRes/coordinator grade conflict and persists evaluator provenance", async () => {
    const outbox = [];
    const evidenceRows = [];
    const mockDb = {
      local_attempts: {
        async put() { return 1; },
        where() { return { equals() { return { async first() { return { id: 1 }; }, async modify() { return 1; } }; } }; },
      },
      local_attempt_evidence: {
        where() { return { equals() { return { async toArray() { return []; } }; } }; },
        async put(row) { evidenceRows.push(row); return evidenceRows.length; },
      },
      sync_outbox: {
        async put(item) { outbox.push(item); },
      },
      async transaction(_m, _s, fn) { return await fn(); },
    };

    const physQuestion = {
      id: "q_phys_auth",
      subject: "Physics",
      q: "Calculate speed of 36 km in 1 hour in m/s",
      ans: "10 m/s",
      skillId: "phys-kinematics-speed",
    };
    const useCase = new SubmitAnswerUseCase(
      new AttemptRepository(mockDb),
      { async saveMistake() { return { saved: true }; } },
      createTestBackendAuthorityTransport({ [physQuestion.id]: physQuestion })
    );

    const res = await useCase.execute({
      submissionId: "sub_auth_phys",
      userId: "user_1",
      subjectId: "Physics",
      topicId: "kinematics",
      chapterId: "ch1",
      question: physQuestion,
      answer: "36 km/h",
    });

    // No conflict between isCorrect, grade, and evaluationState
    expect(res.isCorrect).toBe(true);
    expect(res.grade).toBe("correct");
    expect(res.evaluationState).toBe("correct");
    expect(res.evaluatorId).toBe("phys_deterministic_v1");
    expect(evidenceRows.length).toBe(1);
    expect(evidenceRows[0].evaluator_id).toBe("phys_deterministic_v1");
    expect(evidenceRows[0].evaluator_version).toBe("1.0.0");
    expect(evidenceRows[0].requirements_satisfied).toContain("required_unit");
    expect(outbox[0].payload.evaluator_id).toBe("phys_deterministic_v1");
  });
});
