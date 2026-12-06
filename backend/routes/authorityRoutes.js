/**
 * Authoritative Trust-Boundary Routes (Phases 2–4)
 *
 * - POST /api/authority/attempt
 * - POST /api/authority/mistake
 * - POST /api/authority/verify-repair
 * - POST /api/authority/reconcile-mastery
 * - POST /api/authority/achievements
 */

const express = require("express");
const { authenticateWritableRequest } = require("../middleware/security");
const { evaluateAuthoritativeAttempt } = require("../services/attemptAuthorityService");
const {
  evaluateAuthoritativeMistake,
  evaluateAuthoritativeRepairVerification,
} = require("../services/diagnosticAuthorityService");
const { deriveAndPersistTopicMastery } = require("../services/masteryService");
const { evaluateAndMintAchievements } = require("../services/achievementService");

function createAuthorityRouter({
  getSupabase,
  resolveCanonicalQuestion,
  gradeLimiter,
  progressLimiter,
  logger,
}) {
  const router = express.Router();

  // Phase 2: Authoritative Attempt Submission
  router.post("/attempt", gradeLimiter, async (req, res) => {
    const activeSupabase = getSupabase();
    const { user, error: authError, status: authStatus, code: authCode } =
      await authenticateWritableRequest(req, activeSupabase);
    if (!user) {
      return res.status(authStatus || 401).json({
        error: authError || "Unauthorized",
        ...(authCode ? { code: authCode } : {}),
      });
    }

    try {
      const result = await evaluateAuthoritativeAttempt({
        payload: req.body || {},
        userId: user.id,
        resolveQuestion: (parsed) => resolveCanonicalQuestion(parsed),
        supabase: activeSupabase,
      });

      if (activeSupabase && (req.body?.topic_key || req.body?.topic_id)) {
        Promise.resolve()
          .then(() =>
            deriveAndPersistTopicMastery({
              supabase: activeSupabase,
              userId: user.id,
              topicKey: req.body?.topic_key || null,
              topicId: req.body?.topic_id || null,
              subjectId: req.body?.subject_id || null,
              chapterKey: req.body?.chapter_key || null,
              topicTitle: req.body?.topic_title || "",
            })
          )
          .then(() => evaluateAndMintAchievements({ supabase: activeSupabase, userId: user.id }))
          .catch((err) =>
            logger.action("POST_ATTEMPT_MASTERY_WARN", "warn", { error: err.message })
          );
      }

      return res.status(200).json(result);
    } catch (err) {
      if (err?.status === 400 || err?.status === 409 || err?.status === 422) {
        return res.status(err.status).json({
          error: err.message,
          code: err.code || "AUTHORITY_ATTEMPT_REJECTED",
        });
      }
      logger.error("AUTHORITY_ATTEMPT_ERROR", err);
      return res.status(500).json({ error: "Internal server error" });
    }
  });

  // Phase 3: Authoritative Mistake Diagnosis
  router.post("/mistake", gradeLimiter, async (req, res) => {
    const activeSupabase = getSupabase();
    const { user, error: authError, status: authStatus, code: authCode } =
      await authenticateWritableRequest(req, activeSupabase);
    if (!user) {
      return res.status(authStatus || 401).json({
        error: authError || "Unauthorized",
        ...(authCode ? { code: authCode } : {}),
      });
    }

    try {
      const result = await evaluateAuthoritativeMistake({
        payload: req.body || {},
        userId: user.id,
        resolveQuestion: (parsed) => resolveCanonicalQuestion(parsed),
        supabase: activeSupabase,
      });
      return res.status(200).json(result);
    } catch (err) {
      if (err?.status === 400 || err?.status === 409 || err?.status === 422) {
        return res.status(err.status).json({
          error: err.message,
          code: err.code || "AUTHORITY_MISTAKE_REJECTED",
        });
      }
      logger.error("AUTHORITY_MISTAKE_ERROR", err);
      return res.status(500).json({ error: "Internal server error" });
    }
  });

  // Phase 3: Authoritative Repair Verification
  router.post("/verify-repair", gradeLimiter, async (req, res) => {
    const activeSupabase = getSupabase();
    const { user, error: authError, status: authStatus, code: authCode } =
      await authenticateWritableRequest(req, activeSupabase);
    if (!user) {
      return res.status(authStatus || 401).json({
        error: authError || "Unauthorized",
        ...(authCode ? { code: authCode } : {}),
      });
    }

    try {
      const result = await evaluateAuthoritativeRepairVerification({
        payload: req.body || {},
        userId: user.id,
        supabase: activeSupabase,
      });

      if (activeSupabase && result?.status === "TRANSITIONED" && req.body?.topic_key) {
        Promise.resolve()
          .then(() =>
            deriveAndPersistTopicMastery({
              supabase: activeSupabase,
              userId: user.id,
              topicKey: req.body.topic_key,
            })
          )
          .then(() => evaluateAndMintAchievements({ supabase: activeSupabase, userId: user.id }))
          .catch((err) =>
            logger.action("POST_REPAIR_MASTERY_WARN", "warn", { error: err.message })
          );
      }

      return res.status(200).json(result);
    } catch (err) {
      if (err?.status === 400 || err?.status === 409 || err?.status === 422) {
        return res.status(err.status).json({
          error: err.message,
          code: err.code || "AUTHORITY_REPAIR_REJECTED",
        });
      }
      logger.error("AUTHORITY_REPAIR_ERROR", err);
      return res.status(500).json({ error: "Internal server error" });
    }
  });

  // Phase 4: Server-Derived Mastery & Achievement Reconciliation
  router.post("/reconcile-mastery", progressLimiter, async (req, res) => {
    const activeSupabase = getSupabase();
    const { user, error: authError, status: authStatus, code: authCode } =
      await authenticateWritableRequest(req, activeSupabase);
    if (!user) {
      return res.status(authStatus || 401).json({
        error: authError || "Unauthorized",
        ...(authCode ? { code: authCode } : {}),
      });
    }

    try {
      const { topic_key, topic_id, subject_id, chapter_key, topic_title } = req.body || {};
      if (!topic_key && !topic_id) {
        return res.status(400).json({ error: "topic_key or topic_id is required" });
      }
      const derived = await deriveAndPersistTopicMastery({
        supabase: activeSupabase,
        userId: user.id,
        topicKey: topic_key || null,
        topicId: topic_id || null,
        subjectId: subject_id || null,
        chapterKey: chapter_key || null,
        topicTitle: topic_title || "",
      });
      const achievements = await evaluateAndMintAchievements({
        supabase: activeSupabase,
        userId: user.id,
      });
      return res.status(200).json({ ok: true, progress: derived, achievements });
    } catch (err) {
      logger.error("AUTHORITY_MASTERY_ERROR", err);
      return res.status(500).json({ error: "Internal server error" });
    }
  });

  // Phase 4: Server-Derived Achievement Evaluation
  router.post("/achievements", progressLimiter, async (req, res) => {
    const activeSupabase = getSupabase();
    const { user, error: authError, status: authStatus, code: authCode } =
      await authenticateWritableRequest(req, activeSupabase);
    if (!user) {
      return res.status(authStatus || 401).json({
        error: authError || "Unauthorized",
        ...(authCode ? { code: authCode } : {}),
      });
    }

    try {
      const result = await evaluateAndMintAchievements({
        supabase: activeSupabase,
        userId: user.id,
      });
      return res.status(200).json({ ok: true, ...result });
    } catch (err) {
      logger.error("AUTHORITY_ACHIEVEMENTS_ERROR", err);
      return res.status(500).json({ error: "Internal server error" });
    }
  });

  return router;
}

module.exports = { createAuthorityRouter };
