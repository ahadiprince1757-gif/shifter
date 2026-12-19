/**
 * useSessionLoop.js
 *
 * Single-responsibility Orchestrator for Tixar's Singular Learning Loop:
 *
 * TEST ──► CLASSIFY ERROR ──► DIAGNOSE ──► SELECT REPAIR ──► RETEST ──► UPDATE MEMORY
 *
 * Invariant:
 * Diagnosed Skill ≡ Repair Skill ≡ Retest Skill
 */

import { useState, useEffect, useCallback, useRef, useMemo } from "react";
import { spacedRepo } from "../repository/spacedRepo";
import { progressRepo } from "../repository/progressRepo";
import { achievementRepo } from "../repository/achievementRepo";
import { getVerifiedQuestionWithOptions } from "../utils/mcqVerifier";
import { recordErrorAndGetRecurrence } from "../utils/studentMemoryModel";
import {
  createRepairPlan as buildRepairPlan,
  selectRepairIntervention,
  INTERVENTION_TYPES,
} from "../utils/repairInterventionSelector";
import { buildWeaknessMap } from "../utils/weaknessMap";
import { getTransferQuestion } from "../utils/transferQuestion";
import { recordLearningEvent, LEARNING_EVENTS } from "../utils/analytics";
import { submitAnswerUseCase } from "../application/use-cases/SubmitAnswer.js";
import { verifyRepairUseCase } from "../application/use-cases/VerifyRepair.js";
import {
  UniversalSessionOrchestrator,
  UNIVERSAL_SESSION_STAGES,
} from "../domain/session/UniversalSessionOrchestrator.js";
import { extractCurriculumContextFromQuestion } from "../domain/contracts/CurriculumContext.js";

export const SESSION_PHASES = {
  NOTES: 0,
  QUIZ: 1,
  MASTERY: 2,
};

export function useSessionLoop({
  subject,
  chapter,
  topic,
  content,
  userId,
  markMastered,
  initialPhase = SESSION_PHASES.NOTES,
}) {
  const questions = useMemo(
    () => (Array.isArray(content?.qs) ? content.qs : []),
    [content]
  );

  // ── Core State ─────────────────────────────────────────────────────────────
  const [phase, setPhase] = useState(initialPhase);
  const [qIdx, setQIdx] = useState(0);
  const [answer, setAnswer] = useState("");
  const [work, setWork] = useState("");
  const [grading, setGrading] = useState(false);
  const [feedback, setFeedback] = useState(null);
  const [showHint, setShowHint] = useState(false);
  const [confidence, setConfidence] = useState(null);
  const [validationError, setValidationError] = useState("");
  const [failedQuestions, setFailedQuestions] = useState([]);
  const [activeQuestion, setActiveQuestion] = useState(null);

  // ── Repair State ───────────────────────────────────────────────────────────
  const [isRepairing, setIsRepairing] = useState(false);
  const [currentRepairPlan, setCurrentRepairPlan] = useState(null);
  const [repairedConcepts, setRepairedConcepts] = useState(new Set());

  // ── Session & Mastery State ────────────────────────────────────────────────
  const [sessionScore, setSessionScore] = useState(0);
  const [weaknessMap, setWeaknessMap] = useState({});
  const [transferQuestion, setTransferQuestion] = useState(null);

  const usedIndicesRef = useRef(new Set());
  const questionStartTimeRef = useRef(Date.now());
  const orchestratorRef = useRef(null);
  if (!orchestratorRef.current) {
    orchestratorRef.current = new UniversalSessionOrchestrator({
      userId,
      curriculumContext: {
        subjectId: subject?.id || (typeof subject === "string" ? subject : null),
        chapterId: chapter?.id || (typeof chapter === "string" ? chapter : null),
        topicId: topic || null,
      },
    });
  }
  const [sessionStage, setSessionStage] = useState(orchestratorRef.current.stage);

  const syncStage = useCallback((nextStage, payload = {}) => {
    const orch = orchestratorRef.current;
    if (!orch) return;
    if (orch.canTransition(nextStage)) {
      orch.transition(nextStage, payload);
      setSessionStage(orch.stage);
    }
  }, []);

  // Track question start timestamp whenever question index or active question changes
  useEffect(() => {
    questionStartTimeRef.current = Date.now();
  }, [qIdx, activeQuestion]);

  // Reset state when topic changes
  const prevTopicRef = useRef(topic);
  useEffect(() => {
    if (topic === prevTopicRef.current) return;
    prevTopicRef.current = topic;

    setPhase(initialPhase);
    setQIdx(0);
    setAnswer("");
    setWork("");
    setGrading(false);
    setFeedback(null);
    setShowHint(false);
    setConfidence(null);
    setValidationError("");
    setFailedQuestions([]);
    setActiveQuestion(null);
    setIsRepairing(false);
    setCurrentRepairPlan(null);
    setRepairedConcepts(new Set());
    usedIndicesRef.current = new Set();
    setSessionScore(0);
    setWeaknessMap({});
    setTransferQuestion(null);
  }, [topic, initialPhase]);

  // Current question being answered
  const rawQuestion = activeQuestion || questions[qIdx] || null;
  const currentQuestion = useMemo(() => {
    return getVerifiedQuestionWithOptions(rawQuestion);
  }, [rawQuestion]);
  const isLastQuestion = qIdx >= questions.length - 1;

  // ── 1. startTest ───────────────────────────────────────────────────────────
  const startTest = useCallback(() => {
    syncStage(UNIVERSAL_SESSION_STAGES.ASSESSMENT);
    setPhase(SESSION_PHASES.QUIZ);
    setQIdx(0);
    setAnswer("");
    setWork("");
    setFeedback(null);
  }, [syncStage]);

  // ── 2. diagnoseFailure ─────────────────────────────────────────────────────
  const diagnoseFailure = useCallback(
    (evalResult, q) => {
      const cat = evalResult?.diagnosis?.type || evalResult?.analysis?.diagnosis?.type || "CONCEPTUAL_GAP";
      const recurrence = recordErrorAndGetRecurrence(topic, cat);

      return {
        ...evalResult,
        analysis: {
          ...(evalResult?.analysis || {}),
          diagnosisType: cat,
          recurrence,
        },
      };
    },
    [topic]
  );

  // ── 3. createRepairPlan ────────────────────────────────────────────────────
  const createRepairPlan = useCallback(
    (q, studentAns, evalResult) => {
      const plan = buildRepairPlan({
        question: q,
        feedback: evalResult,
        studentAnswer: studentAns,
        subject,
        chapter,
        topic,
      });
      setCurrentRepairPlan(plan);
      return plan;
    },
    [subject, chapter, topic]
  );

  // ── 4. recordMistake (Session UI state only; persistence owned by SubmitAnswerUseCase) ──
  const recordMistake = useCallback(
    (q, index, evalResult) => {
      setFailedQuestions((prev) => [
        ...prev,
        {
          qIdx: index,
          question: q.q || q.stem || "",
          correctAnswer: evalResult.correctAnswer,
          solution: evalResult.solution,
          mark: evalResult.mark,
          originalQ: q,
        },
      ]);
    },
    []
  );

  // ── 5. executeRepair / runRetest ───────────────────────────────────────────
  const executeRepair = useCallback(() => {
    const q = questions[qIdx];
    if (!q) return;

    // Use authoritative repair plan from SubmitAnswerUseCase or build fresh one
    const plan = currentRepairPlan || createRepairPlan(q, answer, feedback);

    try {
      const { probe } = selectRepairIntervention(plan, questions);
      syncStage(UNIVERSAL_SESSION_STAGES.PREREQUISITE_CHECK);
      syncStage(UNIVERSAL_SESSION_STAGES.REPAIR, { evidence: { plan } });
      setCurrentRepairPlan(plan);
      setActiveQuestion(probe);
      setIsRepairing(true);
    } catch (repairErr) {
      // Inconclusive diagnosis or missing canonical skill: allow unverified retry
      // without entering verified skill-repair mode or claiming skill resolution
      console.warn(
        "[useSessionLoop] Verified skill repair unavailable:",
        repairErr?.code || repairErr?.message
      );
      setActiveQuestion(null);
      setIsRepairing(false);
    }

    setAnswer("");
    setWork("");
    setFeedback(null);
    setShowHint(false);
  }, [questions, qIdx, currentRepairPlan, createRepairPlan, answer, feedback]);

  // ── 6. confirmRepair (Session UI state only; mistake transitions owned by VerifyRepairUseCase) ──
  const confirmRepair = useCallback(
    (verification) => {
      const conceptTag =
        verification?.diagnosedSkillId ||
        verification?.retestSkillId ||
        `q_${qIdx}`;
      setRepairedConcepts((prev) => new Set([...prev, conceptTag]));
    },
    [qIdx]
  );

  // ── 7. scheduleReview ──────────────────────────────────────────────────────
  const scheduleReview = useCallback(
    (score, total) => {
      const isCorrect = score >= 80;
      const finalConfidence = confidence || "medium";

      spacedRepo
        .updateReviewSchedule(topic, isCorrect, finalConfidence, {
          sid: subject?.id,
          cid: chapter?.id,
          userId,
        })
        .catch(() => {});

      if (subject?.id && chapter?.id) {
        const numericTopicId =
          content?.topic_id ||
          content?.id ||
          (typeof topic === "number" || /^\d+$/.test(topic) ? parseInt(topic, 10) : null);

        progressRepo
          .saveProgress({
            userId,
            sid: subject.id,
            cid: chapter.id,
            topicId: topic,
            numericTopicId,
            completed: true,
            score,
            mastered: failedQuestions.length === 0,
            confidenceLevel: finalConfidence,
          })
          .catch(() => {});

        if (failedQuestions.length === 0 && topic && userId) {
          achievementRepo
            .unlockAchievement(`Mastered: ${topic}`, { userId })
            .catch(() => {});
        }
      }

      if (score === 100 && markMastered) {
        markMastered(`${subject?.id}|${chapter?.id}|${topic}`);
      }
    },
    [confidence, topic, subject, chapter, userId, failedQuestions.length, markMastered]
  );

  // ── 8. submitAnswer ────────────────────────────────────────────────────────
  const submitAnswer = useCallback(() => {
    if (grading) return;
    if (!answer.trim()) {
      setValidationError("Please enter your answer before submitting.");
      return;
    }

    setValidationError("");
    setGrading(true);

    const q = currentQuestion;
    if (!q) {
      setGrading(false);
      return;
    }

    setTimeout(async () => {
      try {
        const qCtx = extractCurriculumContextFromQuestion(q, {
          subjectId: subject?.id || (typeof subject === "string" ? subject : null) || chapter?.subjectId || "general",
          chapterId: chapter?.id || (typeof chapter === "string" ? chapter : null) || "general",
          topicId: topic,
        });
        syncStage(
          isRepairing ? UNIVERSAL_SESSION_STAGES.INDEPENDENT_RETEST : UNIVERSAL_SESSION_STAGES.EVALUATION,
          { curriculumContext: qCtx }
        );
        const timeSpentSeconds = Math.max(1, Math.round((Date.now() - (questionStartTimeRef.current || Date.now())) / 1000));
        const resolvedQuestionId =
          q?.id ||
          (content?.qs && content.qs.indexOf(q) !== -1 ? content.qs.indexOf(q) + 1 : qIdx + 1);
        const resolvedTopicId =
          content?.topic_id ||
          content?.id ||
          (typeof topic === "number" || /^\d+$/.test(topic) ? parseInt(topic, 10) : null);

        // Execute unified 7-step recoverable submission lifecycle (captures attempt locally BEFORE evaluation)
        const feedbackRes = await submitAnswerUseCase.execute({
          answer,
          work,
          question: q,
          userId,
          topicId: topic,
          subjectId: subject?.id || (typeof subject === "string" ? subject : null) || chapter?.subjectId || "general",
          chapterId: chapter?.id || (typeof chapter === "string" ? chapter : null) || "general",
          qIdx,
          timeSpentSeconds,
          confidence,
          isRepairing,
        });

        const isCorrect = Boolean(feedbackRes.isCorrect);
        const isPartial = feedbackRes.grade === "partial" || feedbackRes.partialCredit === true;
        const attemptScore = isCorrect ? 100 : (isPartial ? 50 : 0);

        // Phase 2C: Authoritative repair verification on retest submissions
        let repairVerificationResult = null;
        let repairVerificationError = null;

        if (isRepairing) {
          try {
            repairVerificationResult = await verifyRepairUseCase.execute({
              repairPlan: currentRepairPlan,
              retestQuestion: q,
              originalDiagnosis: currentRepairPlan?.diagnosisObj || null,
              studentAnswer: answer,
              userWork: work,
              userId,
              topicId: topic,
              originalQuestionIndex: qIdx,
              retestSubmissionId: feedbackRes.submissionId,
              transitionMode: feedbackRes.pendingAuthority ? "provisional" : "confirmed",
              evalResult: feedbackRes,
            });

            if (repairVerificationResult?.isPassed) {
              confirmRepair(repairVerificationResult.verification);
            }
          } catch (verifyErr) {
            console.warn(
              "[useSessionLoop] Repair verification rejected:",
              verifyErr?.code,
              verifyErr?.message
            );
            repairVerificationError = {
              code: verifyErr?.code || "REPAIR_VERIFICATION_REJECTED",
              message:
                verifyErr?.message ||
                "Repair verification failed skill identity invariant.",
            };
          }
        }

        const isVerifiedRepaired = Boolean(
          isRepairing && repairVerificationResult?.isPassed
        );

        // Record learning event to telemetry queue / Supabase public.learning_events (non-blocking)
        recordLearningEvent({
          subjectId: subject?.id || "general",
          chapterId: chapter?.id || "general",
          topic: topic,
          type: isCorrect
            ? LEARNING_EVENTS.QUESTION_CORRECT
            : LEARNING_EVENTS.QUESTION_INCORRECT,
          userId,
          correct: isCorrect,
          score: attemptScore,
          questionId: resolvedQuestionId,
          timeSpentSeconds,
          attempts: (q?.attempts || 0) + 1,
          hintsUsed: showHint ? 1 : 0,
          metadata: {
            qIdx,
            isPartial,
            isRepaired: isVerifiedRepaired,
            verifiedSkillId:
              repairVerificationResult?.verification?.diagnosedSkillId || null,
            repairVerificationErrorCode: repairVerificationError?.code || null,
            confidence,
            questionText: q?.q || q?.stem || "",
          },
        });

        setFeedback({
          ...feedbackRes,
          userWork: work,
          studentAnswer: answer,
          userAnswer: answer,
          confidence,
          isRepaired: isVerifiedRepaired,
          repairVerification: repairVerificationResult?.verification || null,
          repairVerificationError,
        });
        setGrading(false);

        if (!isRepairing) {
          if (!isCorrect && !isPartial) {
            usedIndicesRef.current.add(qIdx);
            if (feedbackRes.repairPlan) {
              setCurrentRepairPlan(feedbackRes.repairPlan);
            }
            recordMistake(q, qIdx, feedbackRes);
          } else if (isCorrect) {
            usedIndicesRef.current.add(qIdx);
          }
        }
      } catch (err) {
        console.error("[useSessionLoop] Error during submitAnswer:", err);
        setGrading(false);
      }
    }, 150);
  }, [
    grading,
    answer,
    currentQuestion,
    work,
    confidence,
    diagnoseFailure,
    createRepairPlan,
    isRepairing,
    currentRepairPlan,
    qIdx,
    userId,
    topic,
    subject,
    chapter,
    content,
    showHint,
    recordMistake,
    confirmRepair,
  ]);

  // ── 9. finishQuiz ──────────────────────────────────────────────────────────
  const finishQuiz = useCallback(() => {
    const total = questions.length;
    const failedCount = failedQuestions.length;
    const score = total > 0 ? Math.round(((total - failedCount) / total) * 100) : 100;
    setSessionScore(score);

    scheduleReview(score, total);

    const map = buildWeaknessMap(failedQuestions, questions);
    setWeaknessMap(map);

    const tq = getTransferQuestion(questions, usedIndicesRef.current, topic, questions[0]);
    setTransferQuestion(tq);

    syncStage(UNIVERSAL_SESSION_STAGES.COMPLETION);
    setPhase(SESSION_PHASES.MASTERY);
  }, [questions, failedQuestions, topic, scheduleReview, syncStage]);

  // ── 10. nextQuestion ───────────────────────────────────────────────────────
  const nextQuestion = useCallback(() => {
    if (isRepairing) {
      setActiveQuestion(null);
      setIsRepairing(false);
      setCurrentRepairPlan(null);
    }

    const isLast = qIdx >= questions.length - 1;

    if (!isLast) {
      syncStage(UNIVERSAL_SESSION_STAGES.ASSESSMENT);
      setQIdx((prev) => prev + 1);
      setAnswer("");
      setWork("");
      setFeedback(null);
      setShowHint(false);
      setValidationError("");
      setConfidence(null);
      setActiveQuestion(null);
      setIsRepairing(false);
      setCurrentRepairPlan(null);
    } else {
      finishQuiz();
    }
  }, [isRepairing, qIdx, questions.length, finishQuiz]);

  const refineAnswer = useCallback(() => {
    setFeedback(null);
    setGrading(false);
    setValidationError("");
  }, []);

  return {
    phase,
    setPhase,
    sessionStage,
    sessionOrchestrator: orchestratorRef.current,

    // Orchestrator Actions
    startTest,
    submitAnswer,
    refineAnswer,
    executeRepair,
    startMutatedRepair: executeRepair, // Backwards-compatible alias
    nextQuestion,

    // Quiz Props
    qIdx,
    currentQuestion,
    isLastQuestion,
    totalQs: questions.length,
    answer,
    setAnswer,
    work,
    setWork,
    grading,
    feedback,
    showHint,
    setShowHint,
    confidence,
    setConfidence,
    validationError,

    // Repair & Gap State
    isRepairing,
    currentRepairPlan,
    repairedConcepts: Array.from(repairedConcepts),
    failedQuestions,

    // Mastery & Spaced Review
    sessionScore,
    weaknessMap,
    transferQuestion,
  };
}
