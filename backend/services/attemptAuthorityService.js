/**
 * Authoritative Attempt Service (Phase 2)
 *
 * Implements: RAW EVIDENCE -> SERVER GRADING -> AUTHORITATIVE ATTEMPT
 * - Never trusts client-supplied `is_correct` or `score`.
 * - Grades `user_answer` against the canonical question on the server.
 * - Marks mismatches as `SERVER_OVERRIDDEN`, matches as `SERVER_VERIFIED`,
 *   and unresolvable questions as `INCONCLUSIVE` (never fabricated passes).
 */

const {
  AUTHORITY_STATUS,
  createVersionStamp,
  extractClientObservations,
} = require("../contracts/authorityContract");
const backendIntelligence = require("../intelligence");
const { sanitizeEvaluationResultForClient, sanitizeLearningDiagnosisForClient, buildAuthoritativeFeedbackDto } = require("../contracts/safeDtoSanitizer");
const { validateZeroContradiction } = require("../intelligence/zeroContradictionGate");
const { resolveAuthoritativeQuestion } = require("./curriculumProtectionService");

function normalizeAnswerText(s) {
  return String(s || "")
    .toLowerCase()
    .replace(/[\u2018\u2019\u201C\u201D]/g, "")
    .replace(/[^a-z0-9\s.-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Canonical server-side grading for a resolved question object.
 * Shared by `/api/grade` and `/api/authority/attempt`.
 */
function gradeCanonicalQuestion(question, answer) {
  const qText = String(question?.q || "").toLowerCase();
  let rawAns =
    question?.ans !== undefined && question?.ans !== null
      ? question.ans
      : question?.a || question?.answer || question?.Answer || question?.sol || "";

  const rectMatch =
    qText.match(
      /(?:length|l)\s+(?:of|is|=)?\s*(\d+(?:\.\d+)?)\s*(?:units?|cm|m|km|mm|ft|in)?\s+(?:and|,)?\s+(?:width|w|breadth)\s+(?:of|is|=)?\s*(\d+(?:\.\d+)?)/i
    ) ||
    qText.match(
      /(?:width|w|breadth)\s+(?:of|is|=)?\s*(\d+(?:\.\d+)?)\s*(?:units?|cm|m|km|mm|ft|in)?\s+(?:and|,)?\s+(?:length|l)\s+(?:of|is|=)?\s*(\d+(?:\.\d+)?)/i
    );

  if (rectMatch && /area/i.test(qText)) {
    const a = parseFloat(rectMatch[1]);
    const b = parseFloat(rectMatch[2]);
    rawAns = String(a * b);
  }

  const correctAnswer = rawAns;
  const uAns = normalizeAnswerText(answer);

  const studentNumMatch = uAns.match(/-?\d+(?:\.\d+)?/);
  const studentNum = studentNumMatch ? parseFloat(studentNumMatch[0]) : null;
  const targetNum = !isNaN(parseFloat(String(correctAnswer)))
    ? parseFloat(String(correctAnswer))
    : null;

  let isCorrect = false;
  if (
    uAns.length > 0 &&
    studentNum !== null &&
    targetNum !== null &&
    Math.abs(studentNum - targetNum) < 1e-5
  ) {
    isCorrect = true;
  } else if (Array.isArray(correctAnswer)) {
    isCorrect = correctAnswer.some((v) => normalizeAnswerText(v) === uAns);
  } else {
    isCorrect = uAns.length > 0 && normalizeAnswerText(correctAnswer) === uAns;
  }

  const mainCorrectAnswerStr = Array.isArray(correctAnswer)
    ? correctAnswer
        .filter((c) => c !== undefined && c !== null && String(c).toLowerCase() !== "undefined")
        .join(" • ")
    : correctAnswer !== undefined &&
      correctAnswer !== null &&
      String(correctAnswer).toLowerCase() !== "undefined"
    ? String(correctAnswer)
    : "";

  return {
    isCorrect,
    score: isCorrect ? 100 : 0,
    grade: isCorrect ? "correct" : "incorrect",
    correctAnswer: mainCorrectAnswerStr,
  };
}

function parseTopicAndQuestionIndex({
  sid,
  cid,
  topic,
  topicKey,
  qId,
  questionKey,
  questionId,
}) {
  let resolvedSid = sid || null;
  let resolvedCid = cid || null;
  let resolvedTopic = topic || null;

  if ((!resolvedSid || !resolvedCid || !resolvedTopic) && typeof topicKey === "string") {
    const parts = topicKey.split("|");
    if (parts.length >= 3) {
      resolvedSid = resolvedSid || parts[0];
      resolvedCid = resolvedCid || parts[1];
      resolvedTopic = resolvedTopic || parts.slice(2).join("|");
    }
  }

  let resolvedQId = qId;
  if (resolvedQId == null && questionId != null && /^\d+$/.test(String(questionId))) {
    resolvedQId = Number(questionId);
  }
  if (resolvedQId == null && typeof questionKey === "string") {
    if (/^\d+$/.test(questionKey.trim())) {
      resolvedQId = Number(questionKey.trim());
    } else {
      const suffixMatch = questionKey.match(/_(\d+)$/);
      if (suffixMatch) resolvedQId = Number(suffixMatch[1]);
    }
  }

  return {
    sid: resolvedSid,
    cid: resolvedCid,
    topic: resolvedTopic,
    qId: resolvedQId,
  };
}

function toNumericOrNull(val) {
  if (typeof val === "number" && Number.isFinite(val)) return Math.trunc(val);
  if (typeof val === "string" && /^\d+$/.test(val.trim())) return parseInt(val.trim(), 10);
  return null;
}

/**
 * Evaluates raw attempt evidence on the server and persists an authoritative
 * `question_attempts` row (when `supabase` is available).
 */
async function evaluateAuthoritativeAttempt({
  payload,
  userId,
  resolveQuestion,
  supabase = null,
}) {
  const body = payload && typeof payload === "object" ? payload : {};
  const submissionId = String(body.submission_id || body.submissionId || "").trim();
  const questionKey = String(body.question_key ?? body.question_id ?? body.questionId ?? "").trim();

  if (!submissionId) {
    const err = new Error("INVALID_SUBMISSION_ID: submission_id is required");
    err.status = 400;
    err.code = "INVALID_SUBMISSION_ID";
    throw err;
  }
  if (!questionKey) {
    const err = new Error("INVALID_QUESTION_KEY: question_key is required");
    err.status = 400;
    err.code = "INVALID_QUESTION_KEY";
    throw err;
  }

  const userAnswer = String(body.user_answer ?? body.answer ?? "");
  const userWork = String(body.user_work ?? body.work ?? "");
  const versionStamp = createVersionStamp(body);
  const clientObs = extractClientObservations(body);

  const parsed = parseTopicAndQuestionIndex({
    sid: body.subject_id || body.sid,
    cid: body.chapter_key || body.chapter_id || body.cid,
    topic: body.topic_title || body.topic,
    topicKey: body.topic_key,
    qId: body.qId ?? body.question_index,
    questionKey,
    questionId: body.question_id,
  });

  const resolvedAuth = await resolveAuthoritativeQuestion({
    parsed,
    body,
    resolveQuestion,
  });
  const question = resolvedAuth.question;

  let serverIsCorrect = false;
  let serverScore = 0;
  let serverGrade = "inconclusive";
  let authorityStatus = AUTHORITY_STATUS.INCONCLUSIVE;
  let safeEvaluation = null;
  let safeDiagnosis = null;
  let feedbackDto = null;
  let rawEvalResult = null;
  let rawDiagResult = null;

  if (question) {
    const evalResult = await backendIntelligence.evaluateSubmission({
      submission: {
        submissionId,
        answer: userAnswer,
        work: userWork,
        subjectId: parsed.sid || question.subject || "general",
        topicId: parsed.topic || question.topic || null,
      },
      question: {
        ...question,
        subject: question.subject || parsed.sid || "general",
      },
      // Server enforces authoritative evaluator version; client cannot downgrade it
      evaluatorVersion: "1.0.0",
    });
    rawEvalResult = evalResult;

    serverIsCorrect = Boolean(evalResult?.isCorrect);
    serverGrade = evalResult?.grade || (serverIsCorrect ? "correct" : "incorrect");
    serverScore = serverIsCorrect ? 100 : serverGrade === "partial" ? 50 : 0;
    safeEvaluation = sanitizeEvaluationResultForClient(evalResult);

    const clientDisagrees =
      (typeof clientObs.client_is_correct === "boolean" &&
        clientObs.client_is_correct !== serverIsCorrect) ||
      (typeof clientObs.client_score === "number" && clientObs.client_score !== serverScore);

    authorityStatus = clientDisagrees
      ? AUTHORITY_STATUS.SERVER_OVERRIDDEN
      : AUTHORITY_STATUS.SERVER_VERIFIED;

    let diagResult = null;
    let repairPlan = null;
    try {
      diagResult = await backendIntelligence.diagnoseSubmission({
        submission: {
          submissionId,
          answer: userAnswer,
          work: userWork,
          studentAnswer: userAnswer,
          userWork,
          subjectId: parsed.sid || question.subject || "general",
          topicId: parsed.topic || question.topic || null,
        },
        question: {
          ...question,
          subject: question.subject || parsed.sid || "general",
        },
        evaluation: evalResult,
      });

      if (!serverIsCorrect && diagResult) {
        try {
          repairPlan = await backendIntelligence.createRepairPlan({
            question,
            diagnosis: diagResult,
            studentAnswer: userAnswer,
            subject: parsed.sid || question.subject || "general",
            chapter: parsed.cid || null,
            topic: parsed.topic || question.topic || null,
          });
        } catch {
          repairPlan = null;
        }
      }
    } catch {
      diagResult = null;
    }

    let historyRecords = Array.isArray(body.history_records) ? body.history_records : [];
    const targetSkillId = diagResult?.skill?.id || diagResult?.diagnosedSkillId || question?.skillId || null;
    if (supabase && userId && targetSkillId && historyRecords.length === 0) {
      try {
        const { data: histRows } = await supabase
          .from("user_mistakes")
          .select("user_id, skill_id, diagnosis_category, diagnosis, status, last_submission_id, last_diagnosed_at")
          .eq("user_id", userId)
          .eq("skill_id", targetSkillId)
          .limit(20);
        if (Array.isArray(histRows)) historyRecords = histRows;
      } catch {
        historyRecords = [];
      }
    }

    let understanding = null;
    let minimalIntervention = null;
    let multiErrorPlan = null;
    let historyContext = null;
    let instructionalSolution = null;
    let correctiveInstruction = null;
    try {
      const planOut = await backendIntelligence.buildUnderstandingAndMinimalIntervention({
        diagnosis: diagResult,
        evaluation: evalResult,
        evidence: diagResult?.evidence || null,
        repairPlan,
        question: {
          ...question,
          subject: question.subject || parsed.sid || "general",
        },
        studentAnswer: userAnswer,
        userWork,
        userId,
        submissionId,
        historyRecords,
      });
      understanding = planOut.understanding;
      minimalIntervention = planOut.minimalIntervention;
      multiErrorPlan = planOut.multiErrorPlan;
      historyContext = planOut.historyContext;
      instructionalSolution = planOut.instructionalSolution;
      correctiveInstruction = planOut.correctiveInstruction;
    } catch {
      understanding = null;
      minimalIntervention = null;
      multiErrorPlan = null;
      historyContext = null;
      instructionalSolution = null;
      correctiveInstruction = null;
    }

    rawDiagResult = diagResult;
    safeDiagnosis = diagResult
      ? sanitizeLearningDiagnosisForClient(diagResult, authorityStatus)
      : null;
    feedbackDto = buildAuthoritativeFeedbackDto({
      submissionId,
      authorityStatus,
      evalResult,
      diagResult,
      repairPlan,
      understanding,
      minimalIntervention,
      multiErrorPlan,
      historyContext,
      instructionalSolution,
      correctiveInstruction,
    });
    const gate = validateZeroContradiction({
      submissionId,
      evalResult: rawEvalResult,
      diagResult: rawDiagResult,
      feedbackDto,
    });
    feedbackDto = gate.feedbackDto;
  } else {
    feedbackDto = buildAuthoritativeFeedbackDto({
      submissionId,
      authorityStatus: AUTHORITY_STATUS.INCONCLUSIVE,
      evalResult: {
        submissionId,
        isCorrect: false,
        evaluationState: "unsupported_evaluation",
      },
      diagResult: null,
      repairPlan: null,
      understanding: null,
      minimalIntervention: {
        interventionType: "unsupported_no_repair",
        repairSkillId: null,
        retestSkillId: null,
        demonstratedSkills: [],
        preservedUnderstanding: [],
        repairObjective: "Evaluation is not supported for this response format.",
        explanationRequired: false,
        fullConceptReteaching: false,
        retestRequired: false,
        certainty: "unsupported",
      },
      instructionalSolution: {
        contentFormat: "general",
        completenessStatus: "unavailable",
        approach: null,
        steps: [],
        formulas: [],
        units: null,
        terminology: [],
        finalResult: null,
        limitationNote: "Verified worked solution steps are not available for this item.",
      },
    });
  }

  let persistenceStatus = "INSERTED";

  if (supabase) {
    const { data: existing, error: fetchErr } = await supabase
      .from("question_attempts")
      .select("id, user_id, submission_id, question_key, user_answer, is_correct, score")
      .eq("user_id", userId)
      .eq("submission_id", submissionId)
      .maybeSingle();

    if (fetchErr) {
      const err = new Error(fetchErr.message || "Failed to check existing attempt");
      err.status = 500;
      throw err;
    }

    if (existing) {
      if (
        String(existing.user_answer ?? "") !== userAnswer ||
        (existing.question_key && String(existing.question_key) !== questionKey)
      ) {
        const err = new Error(
          `ATTEMPT_PAYLOAD_CONFLICT: submission_id "${submissionId}" already exists with a different payload`
        );
        err.status = 409;
        err.code = "ATTEMPT_PAYLOAD_CONFLICT";
        err.permanent = true;
        throw err;
      }

      persistenceStatus = "IDEMPOTENT_REPLAY";
      return {
        status: persistenceStatus,
        submission_id: submissionId,
        authority_status: authorityStatus,
        server_is_correct: Boolean(existing.is_correct),
        server_score: Number(existing.score ?? serverScore),
        server_grade: existing.is_correct ? "correct" : "incorrect",
        client_is_correct: clientObs.client_is_correct,
        client_score: clientObs.client_score,
        overridden:
          typeof clientObs.client_is_correct === "boolean" &&
          clientObs.client_is_correct !== Boolean(existing.is_correct),
        evaluation: safeEvaluation,
        diagnosis: safeDiagnosis,
        feedbackDto,
        version_stamp: versionStamp,
      };
    }

    const row = {
      user_id: userId,
      submission_id: submissionId,
      question_key: questionKey,
      topic_key: body.topic_key || null,
      subject_id: parsed.sid || null,
      chapter_key: parsed.cid || null,
      question_id: toNumericOrNull(body.question_id),
      topic_id: toNumericOrNull(body.topic_id),
      user_answer: userAnswer,
      user_work: userWork,
      is_correct: serverIsCorrect,
      grade: serverGrade,
      score: serverScore,
      time_spent_seconds: Math.max(0, Math.trunc(Number(body.time_spent_seconds ?? 0) || 0)),
      is_repair_attempt: Boolean(body.is_repair_attempt),
      attempted_at: body.client_timestamp || new Date().toISOString(),
    };

    const { error: insertErr } = await supabase.from("question_attempts").insert(row);
    if (insertErr) {
      const err = new Error(insertErr.message || "Failed to persist authoritative attempt");
      err.status = 500;
      throw err;
    }
  }

  return {
    status: persistenceStatus,
    submission_id: submissionId,
    authority_status: authorityStatus,
    server_is_correct: serverIsCorrect,
    server_score: serverScore,
    server_grade: serverGrade,
    client_is_correct: clientObs.client_is_correct,
    client_score: clientObs.client_score,
    overridden: authorityStatus === AUTHORITY_STATUS.SERVER_OVERRIDDEN,
    evaluator_version: resolvedAuth.evaluator_version,
    curriculum_version: resolvedAuth.curriculum_version,
    version_mismatch: resolvedAuth.version_mismatch,
    evaluation: safeEvaluation,
    diagnosis: safeDiagnosis,
    feedbackDto,
    version_stamp: versionStamp,
  };
}

module.exports = {
  normalizeAnswerText,
  gradeCanonicalQuestion,
  parseTopicAndQuestionIndex,
  evaluateAuthoritativeAttempt,
};
