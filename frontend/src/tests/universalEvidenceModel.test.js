import { describe, it, expect } from "vitest";
import { createSubmissionEntity } from "../domain/contracts/SubmissionEntity.js";
import {
  createLearnerAction,
  createAssistanceEvent,
  createEvidenceBundle,
} from "../domain/contracts/EvidenceBundleContract.js";
import { createEvaluationResult } from "../domain/contracts/EvaluationResultContract.js";
import { createRepairVerification } from "../domain/contracts/RepairVerificationContract.js";
import { AttemptRepository } from "../infrastructure/repositories/AttemptRepository.js";
import { SubmitAnswerUseCase } from "../application/use-cases/SubmitAnswer.js";
import { purgeLocalAccountState } from "../services/accountService.js";

function createInMemoryV24Db(seed = {}) {
  const tables = {
    local_attempts: [...(seed.local_attempts || [])],
    local_attempt_evidence: [...(seed.local_attempt_evidence || [])],
    user_mistakes: [...(seed.user_mistakes || [])],
    sync_outbox: [...(seed.sync_outbox || [])],
    user_progress: [],
    user_notes: [],
    spaced_reviews: [],
    user_achievements: [],
    local_learner_skill_state: [],
    local_repair_events: [],
    pending_mistake_sync: [],
    pending_attempts_sync: [],
    quarantined_sync_items: [],
    sync_checkpoints: [],
    user_note_revisions: [],
  };
  let nextAutoId = 100;

  function makeTable(name, pkField = "id") {
    const rows = tables[name];
    return {
      rows,
      async put(item) {
        const record = { ...item };
        if (pkField === "id" && !record.id) {
          record.id = nextAutoId++;
        }
        const key = record[pkField];
        const idx = rows.findIndex((r) => r[pkField] === key);
        if (idx >= 0) rows[idx] = record;
        else rows.push(record);
        return record[pkField];
      },
      async toArray() {
        return [...rows];
      },
      async bulkDelete(ids) {
        const set = new Set(ids);
        for (let i = rows.length - 1; i >= 0; i--) {
          if (set.has(rows[i][pkField])) rows.splice(i, 1);
        }
      },
      where(field) {
        return {
          equals(value) {
            const matched = () => rows.filter((r) => r[field] === value);
            return {
              async first() {
                return matched()[0] || null;
              },
              async toArray() {
                return matched();
              },
              async modify(updates) {
                for (const r of matched()) Object.assign(r, updates);
                return matched().length;
              },
              async delete() {
                const toDel = new Set(matched());
                for (let i = rows.length - 1; i >= 0; i--) {
                  if (toDel.has(rows[i])) rows.splice(i, 1);
                }
                return toDel.size;
              },
            };
          },
        };
      },
    };
  }

  return {
    tables,
    local_attempts: makeTable("local_attempts", "id"),
    local_attempt_evidence: makeTable("local_attempt_evidence", "id"),
    user_mistakes: makeTable("user_mistakes", "id"),
    sync_outbox: makeTable("sync_outbox", "idempotency_key"),
    user_progress: makeTable("user_progress", "id"),
    user_notes: makeTable("user_notes", "id"),
    spaced_reviews: makeTable("spaced_reviews", "id"),
    user_achievements: makeTable("user_achievements", "id"),
    local_learner_skill_state: makeTable("local_learner_skill_state", "id"),
    local_repair_events: makeTable("local_repair_events", "id"),
    pending_mistake_sync: makeTable("pending_mistake_sync", "id"),
    pending_attempts_sync: makeTable("pending_attempts_sync", "id"),
    quarantined_sync_items: makeTable("quarantined_sync_items", "id"),
    sync_checkpoints: makeTable("sync_checkpoints", "id"),
    user_note_revisions: makeTable("user_note_revisions", "id"),
    async transaction(_mode, _stores, fn) {
      return await fn();
    },
  };
}

describe("Phase 1: Universal Learner Evidence Model", () => {
  it("preserves immutable originalResponse on SubmissionEntity and action/assistance contracts", () => {
    const sub = createSubmissionEntity({
      submissionId: "sub_test_1",
      userId: "user_1",
      questionId: "q_chem_co2",
      skillId: "chem-molar-mass",
      subskillId: "co2-sum",
      sessionId: "sess_1",
      answer: "45",
      work: "12 + 16 * 2\n12 + 32\n45",
    });

    expect(sub.originalResponse.answer).toBe("45");
    expect(sub.originalResponse.work).toBe("12 + 16 * 2\n12 + 32\n45");
    expect(Object.isFrozen(sub.originalResponse)).toBe(true);
    expect(sub.skillId).toBe("chem-molar-mass");
    expect(sub.sessionId).toBe("sess_1");

    const act = createLearnerAction({
      submissionId: sub.submissionId,
      sequenceNo: 1,
      actionType: "step_entry",
      content: "12 + 16 * 2",
    });
    const ast = createAssistanceEvent({
      submissionId: sub.submissionId,
      actionId: act.actionId,
      skillId: "chem-molar-mass",
      type: "targeted_hint",
      level: 1,
      contentRef: "hint_addition_check",
    });
    const bundle = createEvidenceBundle({
      studentAnswer: "45",
      working: sub.work,
      actions: [act],
      assistanceEvents: [ast],
    });

    expect(bundle.actions.length).toBe(1);
    expect(bundle.assistanceEvents.length).toBe(1);
    expect(bundle.completeness).toBe("complete");

    const evalRes = createEvaluationResult({
      isCorrect: false,
      studentAnswer: "45",
      userWork: sub.work,
      actionId: act.actionId,
      requirementEvaluated: "arithmetic_accuracy",
    });
    expect(evalRes.actionId).toBe(act.actionId);
    expect(evalRes.evidenceSufficient).toBe(true);

    const ver = createRepairVerification({
      repairPlan: { diagnosedSkillId: "chem-molar-mass", originalQuestion: { id: "q_chem_co2" } },
      retestQuestion: { id: "q_chem_co2_retest", skillId: "chem-molar-mass" },
      isPassed: true,
      studentAnswer: "44",
      evidenceContext: { isOriginal: false, isCorrection: true, wasAssisted: true, assistanceLevel: 1 },
    });
    expect(ver.evidenceContext.isCorrection).toBe(true);
    expect(ver.evidenceContext.wasAssisted).toBe(true);
  });

  it("enforces unique action sequence_no, keeps assistance out of action sequence, and preserves original mistakes on correction", async () => {
    const db = createInMemoryV24Db();
    const repo = new AttemptRepository(db);

    await repo.saveAttemptLocally(
      createSubmissionEntity({
        submissionId: "sub_seq_1",
        userId: "user_1",
        questionId: "q_1",
        answer: "45",
        work: "12 + 32 = 45",
      })
    );

    await repo.recordEvidenceRecords("sub_seq_1", {
      userId: "user_1",
      skillId: "chem-molar-mass",
      actions: [
        { actionId: "act_1", sequenceNo: 1, content: "12 + 16 * 2" },
        { actionId: "act_2", sequenceNo: 2, content: "12 + 32" },
        { actionId: "act_3", sequenceNo: 3, content: "45" },
      ],
    });

    // Assistance event must NOT consume sequence_no
    await repo.recordAssistanceEvent("sub_seq_1", {
      assistanceId: "ast_1",
      userId: "user_1",
      skillId: "chem-molar-mass",
      actionId: "act_3",
      type: "targeted_hint",
      level: 1,
      contentRef: "Check 12 + 32",
    });

    // Correction references act_3 and gets sequence_no = 4 without overwriting act_3
    await repo.recordCorrection("sub_seq_1", {
      actionId: "act_4_corr",
      parentActionId: "act_3",
      userId: "user_1",
      skillId: "chem-molar-mass",
      correctedContent: "44",
      assisted: true,
      assistanceHistory: ["ast_1"],
    });

    // Idempotent duplicate retry must NOT create duplicate rows
    await repo.recordEvidenceRecords("sub_seq_1", {
      userId: "user_1",
      actions: [{ actionId: "act_1", sequenceNo: 1, content: "12 + 16 * 2" }],
      assistanceEvents: [{ assistanceId: "ast_1", type: "targeted_hint", level: 1 }],
    });

    const history = await repo.getEvidenceHistory("sub_seq_1");
    expect(history.actions.map((a) => a.sequence_no)).toEqual([1, 2, 3]);
    expect(history.assistanceEvents.length).toBe(1);
    expect(history.assistanceEvents[0].sequence_no).toBe(null);
    expect(history.corrections.length).toBe(1);
    expect(history.corrections[0].sequence_no).toBe(4);
    expect(history.corrections[0].parent_action_id).toBe("act_3");
    expect(history.actions[2].content).toBe("45"); // Original mistake preserved!
    expect(history.corrections[0].attempt_id).toBe(history.actions[0].attempt_id);
  });

  it("preserves v23 records and deletes user evidence cleanly via accountService using attempt_id", async () => {
    const db = createInMemoryV24Db({
      local_attempts: [
        { id: 501, submission_id: "sub_u1", user_id: "user_A" },
        { id: 502, submission_id: "sub_u2", user_id: "user_B" },
      ],
      local_attempt_evidence: [
        // Legacy v23 row without submission_id or record_kind
        { id: 1, attempt_id: 501, skill_id: "math-bodmas", diagnostic_status: "DIAGNOSED" },
        { id: 2, attempt_id: 502, skill_id: "math-bodmas", diagnostic_status: "DIAGNOSED" },
      ],
    });

    const repo = new AttemptRepository(db);
    await repo.recordEvidenceRecords("sub_u1", {
      userId: "user_A",
      skillId: "math-bodmas",
      actions: [{ actionId: "act_u1", sequenceNo: 1, content: "14" }],
    });

    // Account deletion for user_A removes BOTH v23 legacy row and v24 row, leaving user_B intact
    await purgeLocalAccountState({ userId: "user_A", database: db });
    expect(db.tables.local_attempt_evidence.map((r) => r.attempt_id)).toEqual([502]);
  });

  it("captures ordered actions and outbox payload through SubmitAnswerUseCase offline", async () => {
    const db = createInMemoryV24Db();
    const repo = new AttemptRepository(db);
    const mistakeRepoMock = {
      async saveMistake() {
        return { saved: true };
      },
    };
    const useCase = new SubmitAnswerUseCase(repo, mistakeRepoMock, async () => {
      const err = new Error("OFFLINE_UNAVAILABLE");
      err.failureKind = "offline";
      err.isNetworkError = true;
      throw err;
    });

    const res = await useCase.execute({
      submissionId: "sub_e2e_1",
      userId: "user_1",
      question: {
        id: "q_frac_1",
        q: "Add 1/2 + 1/3",
        ans: "5/6",
        skillId: "math-fractions-addition",
      },
      answer: "2/5",
      work: "1/2 + 1/3 = 2/5",
      topicId: "fractions",
      subjectId: "math",
      chapterId: "ch1",
    });

    expect(res.evidenceHistory.actions.length).toBe(2);
    expect(res.evidenceHistory.actions.map((a) => a.sequenceNo)).toEqual([1, 2]);
    expect(db.tables.sync_outbox.length).toBe(1);
    expect(db.tables.sync_outbox[0].payload.evidence_actions.length).toBe(2);

    const stored = await repo.getEvidenceHistory("sub_e2e_1");
    expect(stored.actions.length).toBe(2);
    expect(stored.actions[0].content).toBe("1/2 + 1/3 = 2/5");
    expect(stored.actions[1].content).toBe("2/5");
  });
});
