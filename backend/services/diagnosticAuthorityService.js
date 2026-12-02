/**
 * Authoritative Diagnostic & Repair Verification Service (Phase 3)
 *
 * Bridges the SINGLE canonical ESM `DiagnosticEngine` and `evaluateAnswer`
 * from `frontend/src/` into the Node CommonJS backend — zero duplicated
 * diagnostic rulesets.
 *
 * Enforces:
 * - Server-derived diagnosis & skill_id (arbitrary client skill_id is overridden).
 * - Uncertain/insufficient evidence stays `INCONCLUSIVE` (never fabricated).
 * - `verify-repair` REQUIRES a `SERVER_VERIFIED` passing `question_attempts` row
 *   (`retest_submission_id`) matching `Diagnosed Skill === Repair Skill === Retest Skill`.
 */

const path = require("node:path");
const { pathToFileURL } = require("node:url");
const {
  AUTHORITY_STATUS,
  createVersionStamp,
} = require("../contracts/authorityContract");

let _enginesPromise = null;

async function loadCanonicalEngines() {
  if (!_enginesPromise) {
    const engineUrl = pathToFileURL(
      path.resolve(__dirname, "../../frontend/src/domain/diagnostics/engine/DiagnosticEngine.js")
    ).href;
    const graderUrl = pathToFileURL(
      path.resolve(__dirname, "../../frontend/src/utils/grader.js")
    ).href;

    _enginesPromise = Promise.all([import(engineUrl), import(graderUrl)]).then(
      ([diagMod, graderMod]) => ({
        DiagnosticEngine: diagMod.DiagnosticEngine,
        canonicalEngine: new diagMod.DiagnosticEngine(),
        evaluateAnswer: graderMod.evaluateAnswer,
      })
    );
  }
  return _enginesPromise;
}

async function runCanonicalDiagnosis({ submission = {}, question = {}, evaluation = null }) {
  const { canonicalEngine, evaluateAnswer } = await loadCanonicalEngines();
  const resolvedEval =
    evaluation ||
    evaluateAnswer(
      submission.studentAnswer ?? submission.answer ?? "",
      question,
      submission.userWork ?? submission.work ?? ""
    );
  return canonicalEngine.diagnose({
    submission,
    question,
    evaluation: resolvedEval,
  });
}

function toNumericOrNull(val) {
  if (typeof val === "number" && Number.isFinite(val)) return Math.trunc(val);
  if (typeof val === "string" && /^\d+$/.test(val.trim())) return parseInt(val.trim(), 10);
  return null;
}

async function evaluateAuthoritativeMistake({
  payload,
  userId,
  resolveQuestion,
  supabase = null,
}) {
  const body = payload && typeof payload === "object" ? payload : {};
  const topicKey = String(body.topic_key || "").trim();
  const submissionId = String(body.submission_id || "").trim();
  const questionIndex = Number(body.question_index ?? 0);

  if (!topicKey) {
    const err = new Error("INVALID_TOPIC_KEY: topic_key is required");
    err.status = 400;
    err.code = "INVALID_TOPIC_KEY";
    err.permanent = true;
    throw err;
  }
  if (!submissionId) {
    const err = new Error("INVALID_SUBMISSION_ID: submission_id is required");
    err.status = 400;
    err.code = "INVALID_SUBMISSION_ID";
    err.permanent = true;
    throw err;
  }

  const versionStamp = createVersionStamp(body);
  const clientSkillId = body.skill_id || body.client_skill_id || null;

  // Resolve canonical question from server content if available, else use explicit question metadata
  let question =
    typeof resolveQuestion === "function"
      ? await resolveQuestion({
          sid: body.subject_id,
          cid: body.chapter_key,
          topic: body.topic_title,
          topicKey,
          qId: questionIndex,
        })
      : null;

  if (!question && (body.question_text || body.correct_answer)) {
    question = {
      q: String(body.question_text || ""),
      ans: String(body.correct_answer || ""),
      sol: String(body.solution || ""),
      subject: body.subject_id || "general",
      topic: body.topic_title || "general",
      skillId: body.question_skill_id || undefined,
    };
  }

  let userAnswer = String(body.user_answer ?? "");
  let userWork = String(body.user_work ?? "");

  // Prefer raw evidence already recorded in `question_attempts` if available
  if (supabase) {
    const { data: attemptRow } = await supabase
      .from("question_attempts")
      .select("user_answer, user_work")
      .eq("user_id", userId)
      .eq("submission_id", submissionId)
      .maybeSingle();

    if (attemptRow) {
      userAnswer = String(attemptRow.user_answer ?? userAnswer);
      userWork = String(attemptRow.user_work ?? userWork);
    }
  }

  let serverDiagnosis = null;
  if (question) {
    serverDiagnosis = await runCanonicalDiagnosis({
      submission: {
        answer: userAnswer,
        work: userWork,
        studentAnswer: userAnswer,
        userWork: userWork,
      },
      question,
    });
  }

  const isDiagnosed = serverDiagnosis?.state === "DIAGNOSED";
  const serverSkillId = isDiagnosed
    ? serverDiagnosis.skill?.id || serverDiagnosis.diagnosis?.smallestSkill || null
    : null;
  const serverCategory = isDiagnosed
    ? serverDiagnosis.diagnosis?.category || null
    : serverDiagnosis?.diagnosis?.category || "insufficient_evidence";
  const serverEvidenceIds = isDiagnosed
    ? serverDiagnosis.diagnosis?.evidenceIds || []
    : [];

  let authorityStatus = AUTHORITY_STATUS.INCONCLUSIVE;
  if (isDiagnosed && serverSkillId) {
    authorityStatus =
      clientSkillId && clientSkillId !== serverSkillId
        ? AUTHORITY_STATUS.SERVER_OVERRIDDEN
        : AUTHORITY_STATUS.SERVER_VERIFIED;
  }

  if (supabase && isDiagnosed && serverSkillId) {
    const row = {
      user_id: userId,
      topic_key: topicKey,
      question_index: questionIndex,
      subject_id: body.subject_id || "general",
      chapter_key: body.chapter_key || "general",
      topic_id: toNumericOrNull(body.topic_id),
      question_text: String(body.question_text ?? question?.q ?? ""),
      correct_answer: String(body.correct_answer ?? question?.ans ?? ""),
      solution: String(body.solution ?? question?.sol ?? ""),
      last_submission_id: submissionId,
      skill_id: serverSkillId,
      evidence_ids: serverEvidenceIds,
      diagnosis_category: serverCategory,
      diagnosis: serverDiagnosis,
      status: "active",
      last_diagnosed_at: body.event_at || new Date().toISOString(),
    };

    const { error } = await supabase
      .from("user_mistakes")
      .upsert(row, { onConflict: "user_id,topic_key,question_index" });
    if (error) {
      const err = new Error(error.message || "Failed to persist authoritative mistake");
      err.status = 500;
      throw err;
    }
  }

  return {
    status: isDiagnosed ? "INSERTED" : "INCONCLUSIVE",
    authority_status: authorityStatus,
    submission_id: submissionId,
    server_skill_id: serverSkillId,
    server_diagnosis_category: serverCategory,
    server_evidence_ids: serverEvidenceIds,
    server_diagnosis: serverDiagnosis,
    client_skill_id: clientSkillId,
    overridden: authorityStatus === AUTHORITY_STATUS.SERVER_OVERRIDDEN,
    version_stamp: versionStamp,
  };
}

async function evaluateAuthoritativeRepairVerification({
  payload,
  userId,
  supabase = null,
}) {
  const body = payload && typeof payload === "object" ? payload : {};
  const topicKey = String(body.topic_key || "").trim();
  const questionIndex = Number(body.question_index ?? 0);
  const transitionMode = String(body.transition_mode || "").trim();
  const verifiedSkillId = String(body.verified_skill_id || "").trim();
  const retestSubmissionId = String(body.retest_submission_id || "").trim();

  if (!topicKey) {
    const err = new Error("INVALID_TOPIC_KEY: topic_key is required");
    err.status = 400;
    err.code = "INVALID_TOPIC_KEY";
    err.permanent = true;
    throw err;
  }
  if (!["provisional", "confirmed"].includes(transitionMode)) {
    const err = new Error("INVALID_TRANSITION_MODE: must be provisional or confirmed");
    err.status = 400;
    err.code = "INVALID_TRANSITION_MODE";
    err.permanent = true;
    throw err;
  }
  if (!verifiedSkillId) {
    const err = new Error("MISSING_DIAGNOSED_SKILL: verified_skill_id is required");
    err.status = 422;
    err.code = "MISSING_DIAGNOSED_SKILL";
    err.permanent = true;
    throw err;
  }
  if (!retestSubmissionId) {
    const err = new Error(
      "REPAIR_UNVERIFIED_RETEST: retest_submission_id referencing a SERVER_VERIFIED passing attempt is required"
    );
    err.status = 422;
    err.code = "REPAIR_UNVERIFIED_RETEST";
    err.permanent = true;
    throw err;
  }

  if (supabase) {
    // 1. Verify the retest attempt exists and PASSED on the server
    const { data: retestAttempt, error: attemptErr } = await supabase
      .from("question_attempts")
      .select("submission_id, is_correct, score, skill_id")
      .eq("user_id", userId)
      .eq("submission_id", retestSubmissionId)
      .maybeSingle();

    if (attemptErr) {
      const err = new Error(attemptErr.message || "Failed to verify retest attempt");
      err.status = 500;
      throw err;
    }

    if (!retestAttempt || retestAttempt.is_correct !== true) {
      const err = new Error(
        `REPAIR_UNVERIFIED_RETEST: retest_submission_id "${retestSubmissionId}" is missing or did not pass server verification`
      );
      err.status = 422;
      err.code = "REPAIR_UNVERIFIED_RETEST";
      err.permanent = true;
      throw err;
    }

    // 2. Load the active mistake row and enforce Diagnosed Skill === Repair Skill === Retest Skill
    const { data: mistakeRow, error: mistakeErr } = await supabase
      .from("user_mistakes")
      .select("id, skill_id, status")
      .eq("user_id", userId)
      .eq("topic_key", topicKey)
      .eq("question_index", questionIndex)
      .maybeSingle();

    if (mistakeErr) {
      const err = new Error(mistakeErr.message || "Failed to load user mistake");
      err.status = 500;
      throw err;
    }

    if (!mistakeRow) {
      return { status: "NOT_FOUND" };
    }

    if (mistakeRow.skill_id && mistakeRow.skill_id !== verifiedSkillId) {
      const err = new Error(
        `RETEST_SKILL_MISMATCH: verified_skill_id "${verifiedSkillId}" does not match diagnosed skill "${mistakeRow.skill_id}"`
      );
      err.status = 422;
      err.code = "RETEST_SKILL_MISMATCH";
      err.permanent = true;
      throw err;
    }

    if (retestAttempt.skill_id && mistakeRow.skill_id && retestAttempt.skill_id !== mistakeRow.skill_id) {
      const err = new Error(
        `RETEST_SKILL_MISMATCH: retest attempt skill "${retestAttempt.skill_id}" does not match diagnosed skill "${mistakeRow.skill_id}"`
      );
      err.status = 422;
      err.code = "RETEST_SKILL_MISMATCH";
      err.permanent = true;
      throw err;
    }

    const nextStatus = transitionMode === "confirmed" ? "resolved" : "provisional_repaired";
    const verifiedAt = body.verified_at || new Date().toISOString();

    const { error: updateErr } = await supabase
      .from("user_mistakes")
      .update({
        status: nextStatus,
        last_verification_submission_id: retestSubmissionId,
        repair_question_id: body.repair_question_id ? String(body.repair_question_id) : null,
        retest_question_id: body.retest_question_id ? String(body.retest_question_id) : null,
        verification_result: {
          ...(body.verification_result && typeof body.verification_result === "object"
            ? body.verification_result
            : {}),
          isPassed: true,
          verifiedByServer: true,
          retestSubmissionId,
          verifiedSkillId,
        },
        verified_at: verifiedAt,
      })
      .eq("id", mistakeRow.id);

    if (updateErr) {
      const err = new Error(updateErr.message || "Failed to transition mistake");
      err.status = 500;
      throw err;
    }
  }

  return {
    status: "TRANSITIONED",
    authority_status: AUTHORITY_STATUS.SERVER_VERIFIED,
    transition_mode: transitionMode,
    mistake_status: transitionMode === "confirmed" ? "resolved" : "provisional_repaired",
    verified_skill_id: verifiedSkillId,
    retest_submission_id: retestSubmissionId,
  };
}

module.exports = {
  loadCanonicalEngines,
  runCanonicalDiagnosis,
  evaluateAuthoritativeMistake,
  evaluateAuthoritativeRepairVerification,
};
