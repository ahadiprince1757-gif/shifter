// @ts-nocheck
const express = require('express');
const cors = require('cors');
const { createClient } = require('@supabase/supabase-js');
const logger = require('./logger');
const { validateEventsBatch } = require('./validators/telemetryValidator');
const intelligenceService = require('./services/intelligenceService');
const { gradeCanonicalQuestion } = require('./services/attemptAuthorityService');
const { deriveAndPersistTopicMastery } = require('./services/masteryService');
const { evaluateAndMintAchievements } = require('./services/achievementService');
const { getCanonicalFrontendTopic } = require('./services/canonicalContentService');
const { createAuthorityRouter } = require('./routes/authorityRoutes');
const {
  executeAccountDeletion,
  isAccountDeletionLocked,
} = require("./services/accountDeletionService");
const {
  initiateExternalDeletion,
  confirmExternalDeletion,
  getExternalDeletionStatus,
} = require("./services/externalDeletionService");
const {
  createCorsOptions,
  authenticateRequest,
  authenticateWritableRequest,
  requireAdminAuth,
  createRateLimiter,
} = require('./middleware/security');

const app = express();

// Trust exactly 1 proxy hop (Render reverse proxy) so req.ip reflects the real client IP
// without allowing clients to spoof earlier X-Forwarded-For entries.
app.set("trust proxy", 1);

// Endpoint-specific rate limiters
const adminLimiter = createRateLimiter({ windowMs: 60_000, max: 30, message: "Too many administrative requests." });
const gradeLimiter = createRateLimiter({ windowMs: 60_000, max: 60, message: "Too many grading requests." });
const eventsLimiter = createRateLimiter({ windowMs: 60_000, max: 60, message: "Too many learning-event batches." });
const logsLimiter = createRateLimiter({ windowMs: 60_000, max: 20, message: "Too many log submissions." });
const progressLimiter = createRateLimiter({ windowMs: 60_000, max: 120, message: "Too many progress updates." });
const externalDeleteLimiter = createRateLimiter({ windowMs: 60_000, max: 10, message: "Too many deletion verification requests." });

app.use(cors(createCorsOptions()));
app.use(express.json({ limit: "100kb" }));

// Structured logging middleware
app.use(logger.middleware());

// Content Security Policy to allow blob workers (for PDF rendering or other workers)
app.use((req, res, next) => {
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval' blob:; worker-src 'self' blob:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data: blob:;",
  );
  next();
});

// Helper to normalize question objects from different schemas
function normalizeQ(q) {
  if (!q) return q;
  const qStr =
    q.q ||
    q.Question ||
    q.question ||
    q.Q1 ||
    q.Q ||
    "Explain the core concept of this topic.";
  const ansStr =
    q.ans ||
    q.Answer ||
    q.answer ||
    q.A1 ||
    q.A ||
    q.a ||
    "Understanding of the concept.";
  const hintStr = q.hint || q.Hint || q.HINT || "Review the notes above.";
  const whyStr =
    q.why ||
    q.Reason ||
    q.mark ||
    q.reason ||
    q.Explanation ||
    q.explain ||
    q.explanation ||
    "Demonstrate clear step-by-step reasoning.";
  let solStr = q.sol || q.Solution || q.soln;
  // steps may be a string (prose) or an array — handle both safely
  const rawSteps = q.steps;
  const stepsArray = Array.isArray(rawSteps)
    ? rawSteps
    : typeof rawSteps === "string" && rawSteps.trim()
    ? [rawSteps]
    : null;
  if (!solStr && stepsArray) solStr = stepsArray.join("\n");
  if (!solStr) solStr = ansStr;

  return {
    q: qStr,
    hint: hintStr,
    ans: ansStr,
    why: whyStr,
    mark: whyStr,
    sol: solStr,
    steps: stepsArray,
    type: q.type || null,
  };
}

// Initialize Supabase Client (safe conditional initialization)
const supabaseUrl = process.env.SUPABASE_URL;
const supabaseKey =
  process.env.SUPABASE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;

let supabase = null;
if (supabaseUrl && supabaseKey) {
  try {
    supabase = createClient(supabaseUrl, supabaseKey, {
      auth: { persistSession: false },
    });
    logger.debug("SUPABASE_INIT", { supabaseUrl });
  } catch (err) {
    logger.error("SUPABASE_INIT_ERROR", err);
    supabase = null;
  }
} else {
  logger.action("SUPABASE_INIT_SKIPPED", "warn", {
    reason: "SUPABASE_URL or SUPABASE_KEY missing",
  });
  console.warn("⚠️ Supabase not configured; using local content fallback.");
}

// Endpoint: Ping
app.get("/api/ping", (req, res) => {
  logger.action("PING");
  res.send("pong");
});

// Health check for platform providers (Render, Heroku, etc.)
app.get("/health", (req, res) => {
  res.status(200).json({ ok: true });
});

// Endpoint: Receive logs from frontend (validated & rate-limited; pre-auth client diagnostics allowed)
app.post("/api/logs", logsLimiter, (req, res) => {
  const { logs } = req.body || {};
  if (!Array.isArray(logs)) {
    return res.status(400).json({ error: "logs array is required" });
  }
  if (logs.length > 20) {
    return res.status(400).json({ error: "Maximum 20 log entries per request" });
  }
  logs.forEach((log) => {
    if (log && typeof log === "object") {
      logger.debug("FRONTEND_LOG", {
        level: String(log.level || "info").slice(0, 20),
        message: String(log.message || "").slice(0, 500),
        source: "frontend",
      });
    }
  });
  return res.status(204).send();
});

// Canonical subject whitelist — the ONLY six subjects Tixar serves.
// Any subject not in this set is strictly excluded from curriculum and content responses.
const CANONICAL_SUBJECT_IDS = new Set([
  "math",
  "physics",
  "chemistry",
  "biology",
  "english",
  "computer",
]);

// Static fallback curriculum — used when Supabase is unavailable or returns nothing.
// Only the 6 canonical subjects are exported from this file.
const STATIC_CURRICULUM = (() => {
  try {
    const raw = require("./data/curriculum.json");
    return raw.filter((s) => CANONICAL_SUBJECT_IDS.has(s.id));
  } catch (e) {
    return [];
  }
})();

function normalizeTopicKey(str) {
  return String(str || "")
    .replace(/[\u2010-\u2015]/g, "-")
    .replace(/\s+/g, " ")
    .toLowerCase()
    .trim();
}

// In-memory local content cache for zero-downtime offline fallback
const LOCAL_CONTENT_MAP = (() => {
  const contentMap = new Map();
  const prevAdd = global.add;
  global.add = (...args) => {
    const sid = String(args[0] || "").toLowerCase().trim();
    if (!CANONICAL_SUBJECT_IDS.has(sid)) return;
    let cid, topic, topicSlug = null, notes, qs, topicGroup;

    if (sid === "math" || sid === "biology") {
      const rawQs = args[args.length - 1];
      const rawNotes = args[args.length - 2];
      const pathParts = args.slice(1, args.length - 2).map((s) => String(s).trim());

      cid = (pathParts[0] || "").toLowerCase();
      if (cid === "calculus" || cid === "limits") {
        cid = "calculus";
        if (pathParts[0] === "limits") {
          topicGroup = "Limits";
          topic = pathParts[1];
        } else {
          topicGroup = pathParts[1];
          topic = pathParts[2];
        }
      } else if (pathParts.length === 2) {
        topic = pathParts[1];
        topicGroup = pathParts[1];
      } else if (pathParts.length === 3) {
        topicGroup = pathParts[1];
        topic = pathParts[2];
      } else if (pathParts.length >= 4) {
        topicGroup = pathParts[1];
        topic = pathParts[pathParts.length - 1];
      }

      notes = typeof rawNotes === "string" ? rawNotes : "";
      qs = Array.isArray(rawQs) ? rawQs : (rawQs ? [rawQs] : []);
    } else if (args.length >= 6) {
      // Format: add(sid, cid, topicSlug, topicTitle, notes, qs)
      cid = String(args[1] || "").trim().toLowerCase();
      topicSlug = String(args[2] || "").trim();
      topic = String(args[3] || "").trim();
      topicGroup = topic;
      notes = typeof args[4] === "string" ? args[4] : (Array.isArray(args[4]) ? args[4].join("\n") : String(args[4] || ""));
      let rawQs = args[5] || [];
      if (!Array.isArray(rawQs) && rawQs) rawQs = [rawQs];
      qs = rawQs;
    } else {
      cid = String(args[1] || "").trim().toLowerCase();
      topic = String(args[2] || "").trim();
      topicGroup = topic;
      notes = typeof args[3] === "string" ? args[3] : (Array.isArray(args[3]) ? args[3].join("\n") : String(args[3] || ""));
      let rawQs = args[4] || [];
      if (!Array.isArray(rawQs) && rawQs) rawQs = [rawQs];
      if (Array.isArray(args[5])) {
        rawQs = rawQs.concat(args[5]);
      }
      qs = rawQs;
    }

    const normalizedQs = qs.map(normalizeQ).map((q) => ({
      q: q.q,
      hint: q.hint || "",
      ans: q.ans,
      explain: q.why || "",
      why: q.why || "",
      sol: q.sol || q.why || "",
      steps: Array.isArray(q.steps) ? q.steps : [],
      type: q.type || null,
      mark: q.mark || "",
    }));

    const registerKey = (k) => {
      if (!k) return;
      const existing = contentMap.get(k);
      if (existing) {
        existing.notes = existing.notes + "\n<hr>\n" + notes;
        existing.qs = existing.qs.concat(normalizedQs);
      } else {
        contentMap.set(k, { notes, qs: [...normalizedQs] });
      }
    };

    const rawKey = `${sid}|${cid}|${String(topic || "").toLowerCase().trim()}`;
    const normKey = `${sid}|${cid}|${normalizeTopicKey(topic)}`;
    registerKey(rawKey);
    if (normKey !== rawKey) registerKey(normKey);
    if (topicSlug && topicSlug.toLowerCase() !== String(topic || "").toLowerCase().trim()) {
      registerKey(`${sid}|${cid}|${topicSlug.toLowerCase()}`);
    }
    if (topicGroup && topicGroup !== topic) {
      registerKey(`${sid}|${cid}|${String(topicGroup).toLowerCase().trim()}|${String(topic).toLowerCase().trim()}`);
    }
  };

  const path = require("path");
  const fs = require("fs");
  const dataDir = path.join(__dirname, "data");
  const files = [
    "math.js",
    "physics.js",
    "chemistry.js",
    "biology.js",
    "english.js",
    "computer.js",
  ];
  for (const file of files) {
    const fullPath = path.join(dataDir, file);
    if (fs.existsSync(fullPath)) {
      try {
        require(fullPath);
      } catch (err) {
        console.warn(`[LocalContent] Error loading ${file}:`, err.message);
      }
    }
  }
  global.add = prevAdd;
  return contentMap;
})();

// Endpoint: Get Curriculum Structure
app.get("/api/curriculum", async (req, res) => {
  try {
    if (!supabase) {
      logger.action("CURRICULUM_LOADED", "success", {
        subjectCount: STATIC_CURRICULUM.length,
        source: "static_no_supabase",
      });
      return res.json(STATIC_CURRICULUM);
    }

    const { data, error } = await supabase.from("subjects").select(`
        id,
        label:name,
        chapters (
          id:chapter_key,
          label:title,
          position,
          topics (
            title,
            position
          )
        )
      `);
    if (error) {
      logger.db("SELECT", "subjects", "error", {
        error: error.message,
      });
      logger.action("CURRICULUM_STATIC_FALLBACK", "warn", { reason: error.message });
      return res.json(STATIC_CURRICULUM);
    }
    logger.db("SELECT", "subjects", "success", {
      affectedRows: (data || []).length,
    });
    const formatted = (data || [])
      // Enforce the whitelist: never return a subject not in CANONICAL_SUBJECT_IDS
      .filter((subj) => CANONICAL_SUBJECT_IDS.has(subj.id))
      .map((subj) => {
        const sortedChapters = (subj.chapters || []).sort(
          (a, b) => a.position - b.position,
        );
        return {
          id: subj.id,
          icon: "",
          label: subj.label,
          chapters: sortedChapters.map((chap) => {
            const sortedTopics = (chap.topics || []).sort(
              (a, b) => a.position - b.position,
            );
            return {
              id: chap.id,
              label: chap.label,
              topics: sortedTopics.map((t) => t.title),
            };
          }),
        };
      });

    // If Supabase returned data but none matched our whitelist (or empty topics),
    // return the static curriculum so the app is always usable.
    const result = formatted.length > 0 ? formatted : STATIC_CURRICULUM;

    logger.action("CURRICULUM_LOADED", "success", {
      subjectCount: result.length,
      source: formatted.length > 0 ? "supabase" : "static",
    });
    res.json(result);
  } catch (err) {
    logger.error("CURRICULUM_LOAD", err);
    res.json(STATIC_CURRICULUM);
  }
});

// Endpoint: Get Content (Notes + Questions without answers)
app.get("/api/content/:sid/:cid/:topic", async (req, res) => {
  const { sid, cid, topic } = req.params;

  // 1. Strict validation of canonical subjects
  if (!CANONICAL_SUBJECT_IDS.has(sid)) {
    return res.status(404).json({ error: "Subject not recognized" });
  }

  const normKey = `${sid}|${cid}|${normalizeTopicKey(topic)}`;
  const rawKey = `${sid}|${cid}|${String(topic || "").toLowerCase().trim()}`;
  const localContent = LOCAL_CONTENT_MAP.get(normKey) || LOCAL_CONTENT_MAP.get(rawKey);

  // 2. If Supabase is configured, attempt remote query
  if (supabase) {
    try {
      let { data: contentRow, error: contentErr } = await supabase
        .from("content_view")
        .select("topic_id, notes")
        .eq("sid", sid)
        .eq("cid", cid)
        .eq("topic", topic)
        .maybeSingle();

      // If not found with exact string, try with dash variations (hyphen vs em-dash)
      if (!contentRow && !contentErr) {
        const altTopic = topic.includes("-")
          ? topic.replace(/-/g, "—")
          : topic.replace(/[\u2010-\u2015]/g, "-");
        const altRes = await supabase
          .from("content_view")
          .select("topic_id, notes")
          .eq("sid", sid)
          .eq("cid", cid)
          .eq("topic", altTopic)
          .maybeSingle();
        if (altRes.data) {
          contentRow = altRes.data;
        }
      }

      if (!contentErr && contentRow) {
        const { data: quizData, error: quizErr } = await supabase
          .from("quizzes")
          .select(
            `
            id,
            questions (
              id,
              question,
              type,
              points,
              hint,
              explain,
              position,
              answers (
                answer_text,
                is_correct
              )
            )
          `,
          )
          .eq("topic_id", contentRow.topic_id)
          .maybeSingle();

        if (!quizErr) {
          const qs = [];
          if (quizData && quizData.questions) {
            const sortedQuestions = quizData.questions.sort(
              (a, b) => a.position - b.position,
            );
            sortedQuestions.forEach((qObj) => {
              const answers = qObj.answers || [];
              const correctAnswers = answers
                .filter((a) => a.is_correct)
                .map((a) => a.answer_text);

              let why = qObj.explain || "";
              let sol = qObj.explain || "";
              let steps = [];
              let options = [];
              let conceptId = null;
              let skillId = null;
              let subskillId = null;

              if (qObj.explain && typeof qObj.explain === "string" && qObj.explain.trim().startsWith("{")) {
                try {
                  const meta = JSON.parse(qObj.explain);
                  if (meta && typeof meta === "object") {
                    why = meta.why || why;
                    sol = meta.sol || meta.solution || sol;
                    if (Array.isArray(meta.steps) && meta.steps.length > 0) {
                      steps = meta.steps;
                    }
                    if (Array.isArray(meta.options) && meta.options.length > 0) {
                      options = meta.options.map((o) => (typeof o === "object" ? o.text : String(o)));
                    }
                    conceptId = meta.conceptId || null;
                    skillId = meta.skillId || null;
                    subskillId = meta.subskillId || null;
                  }
                } catch (e) {}
              }

              if (options.length === 0 && answers.length > 1) {
                options = answers.map((a) => a.answer_text);
              }

              const resolvedAns = correctAnswers.length === 1
                ? correctAnswers[0]
                : (correctAnswers.length > 1 ? correctAnswers : (answers[0]?.answer_text || ""));

              qs.push({
                id: qObj.id,
                q: qObj.question,
                hint: qObj.hint || "",
                ans: resolvedAns,
                explain: why,
                why: why,
                sol: sol,
                steps: steps,
                type: qObj.type || (options.length > 1 ? "mcq" : "text"),
                options: options,
                conceptId,
                skillId,
                subskillId,
              });
            });
          }

          // CRITICAL: If Supabase has 0 questions for this topic, fallback to local questions!
          if (qs.length === 0 && localContent && Array.isArray(localContent.qs) && localContent.qs.length > 0) {
            qs.push(...localContent.qs);
          }

          const notes = contentRow.notes || localContent?.notes || "";

          logger.action("CONTENT_SERVED", "success", {
            source: qs.length > 0 && (!quizData || !quizData.questions?.length) ? "supabase_hybrid_local" : "supabase",
            subject: sid,
            chapter: cid,
            topic,
          });

          return res.json({
            notes,
            qs,
          });
        }
      }
    } catch (err) {
      logger.error("SUPABASE_CONTENT_FETCH_FAILED", err, { subject: sid, chapter: cid, topic });
    }
  }

  // 3. Supabase unavailable or content not found in Supabase -> Try local fallback
  if (localContent) {
    logger.action("CONTENT_SERVED", "success", {
      source: "local_fallback",
      subject: sid,
      chapter: cid,
      topic,
    });
    return res.json(localContent);
  }

  // 4. Content not found anywhere
  logger.action("CONTENT_NOT_FOUND", "failed", {
    subject: sid,
    chapter: cid,
    topic,
  });
  return res.status(404).json({ error: "Content not found" });
});

// Endpoint: Grade Answer
// Public curriculum grading endpoint (does not access user-private records; rate-limited & schema-validated)
app.post("/api/grade", gradeLimiter, async (req, res) => {
  const { sid, cid, topic, qId, answer } = req.body || {};
  if (!sid || !cid || !topic || qId == null || typeof answer === "undefined") {
    return res.status(400).json({ error: "sid, cid, topic, qId, and answer are required" });
  }
  try {
    if (!CANONICAL_SUBJECT_IDS.has(sid)) {
      return res.status(404).json({ error: "Subject not recognized" });
    }

    const rawKey = `${sid}|${cid}|${String(topic || "").toLowerCase().trim()}`;
    const normKey = `${sid}|${cid}|${normalizeTopicKey(topic)}`;
    const topicKey = rawKey;
    let question = null;

  if (supabase) {
    try {
      let { data: contentRow, error: contentErr } = await supabase
        .from("content_view")
        .select("topic_id")
        .eq("sid", sid)
        .eq("cid", cid)
        .eq("topic", topic)
        .maybeSingle();

      if (!contentRow && !contentErr) {
        const altTopic = topic.includes("-")
          ? topic.replace(/-/g, "—")
          : topic.replace(/[\u2010-\u2015]/g, "-");
        const altRes = await supabase
          .from("content_view")
          .select("topic_id")
          .eq("sid", sid)
          .eq("cid", cid)
          .eq("topic", altTopic)
          .maybeSingle();
        if (altRes.data) {
          contentRow = altRes.data;
        }
      }

      if (!contentErr && contentRow) {
        const { data: quizData, error: quizErr } = await supabase
          .from("quizzes")
          .select(
            `
            id,
            questions (
              id,
              question,
              type,
              points,
              hint,
              explain,
              position,
              answers (
                answer_text,
                is_correct
              )
            )
          `,
          )
          .eq("topic_id", contentRow.topic_id)
          .maybeSingle();

        if (!quizErr && quizData && quizData.questions) {
          const sortedQuestions = quizData.questions.sort(
            (a, b) => a.position - b.position,
          );
          if (sortedQuestions[qId]) {
            const questionObj = sortedQuestions[qId];
            const answers = questionObj.answers || [];
            const correctAnswers = answers
              .filter((a) => a.is_correct)
              .map((a) => a.answer_text);

            let why = questionObj.explain || "Demonstrate clear step-by-step reasoning.";
            let sol = questionObj.explain || "Demonstrate clear step-by-step reasoning.";
            let steps = [];
            let options = [];
            let conceptId = null;
            let skillId = null;
            let subskillId = null;

            if (questionObj.explain && typeof questionObj.explain === "string" && questionObj.explain.trim().startsWith("{")) {
              try {
                const meta = JSON.parse(questionObj.explain);
                if (meta && typeof meta === "object") {
                  why = meta.why || why;
                  sol = meta.sol || meta.solution || sol;
                  if (Array.isArray(meta.steps) && meta.steps.length > 0) {
                    steps = meta.steps;
                  }
                  if (Array.isArray(meta.options) && meta.options.length > 0) {
                    options = meta.options.map((o) => (typeof o === "object" ? o.text : String(o)));
                  }
                  conceptId = meta.conceptId || null;
                  skillId = meta.skillId || null;
                  subskillId = meta.subskillId || null;
                }
              } catch (e) {}
            }

            if (options.length === 0 && answers.length > 1) {
              options = answers.map((a) => a.answer_text);
            }

            const resolvedAns = correctAnswers.length === 1
              ? correctAnswers[0]
              : (correctAnswers.length > 1 ? correctAnswers : (answers[0]?.answer_text || ""));

            question = {
              id: questionObj.id,
              q: questionObj.question,
              hint: questionObj.hint || "",
              ans: resolvedAns,
              explain: why,
              why: why,
              sol: sol,
              mark: why,
              steps: steps,
              type: questionObj.type || (options.length > 1 ? "mcq" : "text"),
              options: options,
              conceptId,
              skillId,
              subskillId,
            };
          }
        }
      }
    } catch (err) {
      logger.error("SUPABASE_GRADE_FETCH_FAILED", err, { subject: sid, chapter: cid, topic });
    }
  }

  // Fallback to local content questions if Supabase question not found
  if (!question) {
    const local = LOCAL_CONTENT_MAP.get(normKey) || LOCAL_CONTENT_MAP.get(topicKey);
    if (local && local.qs && local.qs[qId]) {
      question = local.qs[qId];
    }
  }

  if (!question) {
    return res.status(404).json({ error: "Question not found for grading" });
  }

  const graded = gradeCanonicalQuestion(question, answer);
  logger.action("GRADE_ANSWER", "success", {
    isCorrect: graded.isCorrect,
    questionIndex: qId,
  });
  res.json({
    isCorrect: graded.isCorrect,
    correctAnswer: graded.correctAnswer,
    solution: question.sol || question.why || question.explain || "",
    steps: Array.isArray(question.steps) ? question.steps : [],
    mark: question.mark || "",
  });
  } catch (err) {
    logger.error("GRADE_ANSWER", err);
    res.status(500).json({ error: "Internal server error" });
  }
});

/**
 * Helper: Resolve a canonical question from Supabase or LOCAL_CONTENT_MAP.
 */
async function resolveCanonicalQuestion({ sid, cid, topic, qId }) {
  if (!sid || !cid || !topic || qId == null) return null;
  const activeSupabase = app.locals.supabase || supabase;
  const rawKey = `${sid}|${cid}|${String(topic || "").toLowerCase().trim()}`;
  const normKey = `${sid}|${cid}|${normalizeTopicKey(topic)}`;

  if (activeSupabase && typeof activeSupabase.from === "function") {
    try {
      let { data: contentRow, error: contentErr } = await activeSupabase
        .from("content_view")
        .select("topic_id")
        .eq("sid", sid)
        .eq("cid", cid)
        .eq("topic", topic)
        .maybeSingle();

      if (!contentRow && !contentErr) {
        const altTopic = topic.includes("-")
          ? topic.replace(/-/g, "—")
          : topic.replace(/[\u2010-\u2015]/g, "-");
        const altRes = await activeSupabase
          .from("content_view")
          .select("topic_id")
          .eq("sid", sid)
          .eq("cid", cid)
          .eq("topic", altTopic)
          .maybeSingle();
        if (altRes.data) contentRow = altRes.data;
      }

      if (!contentErr && contentRow) {
        const { data: quizData, error: quizErr } = await activeSupabase
          .from("quizzes")
          .select("id, questions (id, question, type, points, hint, explain, position, answers (answer_text, is_correct))")
          .eq("topic_id", contentRow.topic_id)
          .maybeSingle();

        if (!quizErr && quizData?.questions) {
          const sorted = quizData.questions.sort((a, b) => a.position - b.position);
          if (sorted[qId]) {
            const qObj = sorted[qId];
            const answers = qObj.answers || [];
            const correctAnswers = answers.filter((a) => a.is_correct).map((a) => a.answer_text);
            const resolvedAns =
              correctAnswers.length === 1
                ? correctAnswers[0]
                : correctAnswers.length > 1
                ? correctAnswers
                : answers[0]?.answer_text || "";
            return {
              id: qObj.id,
              q: qObj.question,
              ans: resolvedAns,
              type: qObj.type || "text",
            };
          }
        }
      }
    } catch (err) {
      logger.warn("AUTHORITY_QUESTION_LOOKUP_WARN", { error: err.message });
    }
  }

  const canonicalTopic = await getCanonicalFrontendTopic(sid, cid, topic);
  const canonicalQs = canonicalTopic?.data?.qs || canonicalTopic?.qs;
  if (Array.isArray(canonicalQs) && canonicalQs[qId]) {
    return canonicalQs[qId];
  }

  const local = LOCAL_CONTENT_MAP.get(normKey) || LOCAL_CONTENT_MAP.get(rawKey);
  if (local && Array.isArray(local.qs) && local.qs[qId]) {
    return local.qs[qId];
  }
  return null;
}

// Authoritative Trust-Boundary Routes (Phases 2–4)
app.use(
  "/api/authority",
  createAuthorityRouter({
    getSupabase: () => app.locals.supabase || supabase,
    resolveCanonicalQuestion,
    gradeLimiter,
    progressLimiter,
    logger,
  })
);

// Endpoint: Batch insert learning events with idempotency & bulk resolution
// /api/learning-events is primary (avoids browser privacy blockers on "/analytics/"); /api/analytics/events kept as alias.
app.post(["/api/learning-events", "/api/analytics/events"], eventsLimiter, async (req, res) => {
  const { events } = req.body || {};
  if (!Array.isArray(events) || events.length === 0) {
    return res.status(400).json({ error: "events array is required" });
  }
  if (events.length > 100) {
    return res.status(400).json({ error: "Maximum 100 events allowed per batch" });
  }
  try {
    const authUserId = await resolveUserId(req);
    if (!authUserId) {
      if (req.accountDeletionFrozen) {
        return res.status(403).json({
          error: "Account deletion is in progress",
          code: "ACCOUNT_DELETION_FROZEN",
        });
      }
      return res.status(401).json({ error: "Unauthorized" });
    }

    // 1. Strict Runtime Validation & Batch Deduplication (Tixar Intelligence Law)
    const { validEvents, rejectedEvents, duplicatesCount, stats } = validateEventsBatch(events);

    if (validEvents.length === 0) {
      try {
        await supabase.from("telemetry_health_logs").insert({
          batch_size: stats.total,
          valid_events_count: 0,
          rejected_events_count: stats.rejected,
          duplicates_suppressed: duplicatesCount,
          unresolved_topics_count: 0,
          user_id: authUserId,
          rejection_reasons: rejectedEvents.slice(0, 10).map((r) => r.error),
        });
      } catch (logErr) {
        logger.warn("TELEMETRY_HEALTH_LOG_WARN", { error: logErr.message });
      }

      return res.status(400).json({
        error: "All events in batch failed schema validation",
        rejectedCount: stats.rejected,
        reasons: rejectedEvents.map((r) => r.error),
      });
    }

    // 2. Bulk resolution: extract unique sid::cid::topic keys to prevent N+1 queries
    const keysToResolve = new Map();
    for (const evt of validEvents) {
      const sid = evt.sid || evt.subject_id;
      const cid = evt.cid || evt.chapter_id;
      const topic = evt.topic;
      if (sid && cid && topic) {
        const key = `${String(sid).toLowerCase().trim()}::${String(cid).toLowerCase().trim()}::${String(topic).toLowerCase().trim()}`;
        if (!keysToResolve.has(key)) {
          keysToResolve.set(key, { sid, cid, topic });
        }
      }
    }

    const topicIdLookup = new Map();
    if (keysToResolve.size > 0) {
      const sids = [...new Set([...keysToResolve.values()].map((k) => k.sid))];
      const { data: matchedRows, error: lookupErr } = await supabase
        .from("content_view")
        .select("topic_id, sid, cid, topic")
        .in("sid", sids);

      if (!lookupErr && matchedRows) {
        for (const row of matchedRows) {
          if (row.sid && row.cid && row.topic) {
            const sidKey = String(row.sid).toLowerCase().trim();
            const cidKey = String(row.cid).toLowerCase().trim();
            const topicKey = String(row.topic).toLowerCase().trim();

            topicIdLookup.set(`${sidKey}::${cidKey}::${topicKey}`, row.topic_id);
            topicIdLookup.set(`${sidKey}::${cidKey}::${topicKey.replace(/[^a-z0-9]+/g, "-")}`, row.topic_id);
            topicIdLookup.set(`${sidKey}::${cidKey}::${topicKey.replace(/[-_]/g, " ")}`, row.topic_id);
          }
        }
      }
    }

    // 3. Build rowsToInsert with server-enforced identity and idempotency key
    const rowsToInsert = [];
    let unresolvedTopicsCount = 0;

    for (const evt of validEvents) {
      const sid = evt.sid || evt.subject_id;
      const cid = evt.cid || evt.chapter_id;
      const topic = evt.topic;
      const event_type = evt.event_type || evt.type;

      if (!event_type) continue;

      let topic_id = null;
      if (evt.topic_id && (typeof evt.topic_id === "number" || /^\d+$/.test(evt.topic_id))) {
        topic_id = parseInt(evt.topic_id, 10);
      } else if (sid && cid && topic) {
        const sidKey = String(sid).toLowerCase().trim();
        const cidKey = String(cid).toLowerCase().trim();
        const topicKey = String(topic).toLowerCase().trim();

        topic_id =
          topicIdLookup.get(`${sidKey}::${cidKey}::${topicKey}`) ||
          topicIdLookup.get(`${sidKey}::${cidKey}::${topicKey.replace(/[^a-z0-9]+/g, "-")}`) ||
          topicIdLookup.get(`${sidKey}::${cidKey}::${topicKey.replace(/[-_]/g, " ")}`) ||
          null;
      }

      if (!topic_id) {
        unresolvedTopicsCount++;
      }

      const client_event_id = evt.client_event_id || evt.id || null;
      const topic_key =
        evt.topic_key ||
        (sid && cid && topic
          ? `${String(sid).trim().toLowerCase()}|${String(cid).trim().toLowerCase()}|${String(topic).trim().replace(/\s+/g, " ")}`
          : null);

      rowsToInsert.push({
        topic_id,
        topic_key,
        subject_id: sid || null,
        event_type,
        user_id: authUserId, // Server is the sole authority on identity
        client_event_id,
        metadata: evt.metadata && typeof evt.metadata === "object" ? evt.metadata : {},
        created_at: evt.created_at || new Date().toISOString(),
      });
    }

    // 4. Batch upsert with idempotency (NEVER fall back to stripping client_event_id into non-idempotent insert!)
    let totalInserted = 0;
    const acknowledgedIds = [];
    let failedChunks = 0;
    if (rowsToInsert.length > 0) {
      const batchSize = 100;
      for (let i = 0; i < rowsToInsert.length; i += batchSize) {
        const chunk = rowsToInsert.slice(i, i + batchSize);
        let { error: insertErr } = await supabase
          .from("learning_events")
          .upsert(chunk, { onConflict: "user_id,client_event_id", ignoreDuplicates: true });

        if (insertErr) {
          // Compatibility fallback for legacy single-column client_event_id index (still idempotent!)
          const retryRes = await supabase
            .from("learning_events")
            .upsert(chunk, { onConflict: "client_event_id", ignoreDuplicates: true });
          insertErr = retryRes.error;
        }

        if (insertErr) {
          failedChunks++;
          logger.db("UPSERT", "learning_events", "error", { error: insertErr.message });
          continue;
        }
        totalInserted += chunk.length;
        for (const row of chunk) {
          if (row.client_event_id) acknowledgedIds.push(row.client_event_id);
        }
      }
    }

    const rejectedIds = rejectedEvents
      .map((r) => r?.event?.client_event_id || r?.event?.id || null)
      .filter(Boolean);

    // Never return 200 OK if valid events were provided but ZERO persisted to storage!
    if (rowsToInsert.length > 0 && acknowledgedIds.length === 0 && totalInserted === 0) {
      return res.status(503).json({
        error: "Telemetry persistence temporarily unavailable",
        inserted: 0,
        accepted: 0,
        rejected: rejectedEvents.length,
        acknowledgedIds: [],
        rejectedIds,
        failedChunks,
      });
    }

    // 5. Telemetry Ingestion Observability Log
    try {
      await supabase.from("telemetry_health_logs").insert({
        batch_size: stats.total,
        valid_events_count: validEvents.length,
        rejected_events_count: rejectedEvents.length,
        duplicates_suppressed: duplicatesCount,
        unresolved_topics_count: unresolvedTopicsCount,
        user_id: authUserId,
        rejection_reasons: rejectedEvents.slice(0, 10).map((r) => r.error),
      });
    } catch (healthLogErr) {
      logger.warn("TELEMETRY_HEALTH_LOG_INSERT_FAILED", { error: healthLogErr.message });
    }

    // 6. Asynchronously trigger decision ledger update so intelligence_decisions is always updated
    if (totalInserted > 0) {
      (async () => {
        try {
          // Phase 4: Intelligence decisions derive strictly from server-verified question_attempts
          const { data: verifiedAttempts } = await supabase
            .from("question_attempts")
            .select("id, submission_id, topic_id, topic_key, is_correct, score, attempted_at")
            .eq("user_id", authUserId)
            .order("attempted_at", { ascending: true });

          const attempts = [];
          if (verifiedAttempts) {
            verifiedAttempts.forEach((a) => {
              attempts.push({
                id: a.id,
                client_event_id: a.submission_id || null,
                topic_id: a.topic_id,
                topic: a.topic_key || (a.topic_id ? `Topic #${a.topic_id}` : "General Mathematics"),
                correct: Boolean(a.is_correct),
                event_type: a.is_correct ? "question_correct" : "question_incorrect",
                cognitive_level: null,
                created_at: a.attempted_at,
              });
            });
          }

          const { data: spacedReviews } = await supabase
            .from("spaced_reviews")
            .select("id, user_id, topic_id, topic_title, next_review_at, interval_days, repetitions")
            .eq("user_id", authUserId);

          await intelligenceService.computeAndRecordDecision(
            supabase,
            authUserId,
            attempts,
            [],
            spacedReviews || []
          );
        } catch (decErr) {
          logger.warn("AUTO_DECISION_TRIGGER_WARN", { error: decErr.message });
        }
      })().catch(() => {});
    }

    logger.action("ANALYTICS_EVENTS_SYNCED", "success", {
      receivedCount: events.length,
      validCount: validEvents.length,
      rejectedCount: rejectedEvents.length,
      duplicatesSuppressed: duplicatesCount,
      insertedCount: totalInserted,
      userId: authUserId,
    });

    res.json({
      inserted: totalInserted,
      accepted: validEvents.length,
      rejected: rejectedEvents.length,
      duplicatesSuppressed: duplicatesCount,
      acknowledgedIds,
      rejectedIds,
      failedChunks,
    });
  } catch (err) {
    logger.error("ANALYTICS_EVENTS_SYNC", err);
    res.status(500).json({ error: "Internal server error" });
  }
});

// Endpoint: Get aggregated canonical learning evidence for the current user
app.get(["/api/learning-summary", "/api/analytics"], async (req, res) => {
  try {
    const userId = await resolveUserId(req);

    if (!userId) {
      return res.json({
        authority: "LOCAL_PROVISIONAL",
        engineVersion: intelligenceService.ENGINE_VERSION,
        ruleVersion: intelligenceService.RULE_VERSION,
        schemaVersion: intelligenceService.SCHEMA_VERSION,
        decision: null,
        coldStart: true,
        intelligenceState: "no_evidence",
        evidence: {
          totalQuestionsAnswered: 0,
          totalVisits: 0,
          correctCount: 0,
          incorrectCount: 0,
          attempts: [],
        },
        topics: [],
        mostVisited: [],
        mostPassed: [],
        mostFailed: [],
        unvisited: [],
      });
    }

    // Fetch full topics list from content_view
    const { data: allTopics, error: topicErr } = await supabase
      .from("content_view")
      .select("topic_id, sid, cid, topic");

    if (topicErr) {
      logger.db("SELECT", "content_view", "error", { error: topicErr.message });
      return res.status(500).json({ error: "Database query failed fetching topics for analytics" });
    }

    const topicMap = new Map();
    const titleMap = new Map();

    (allTopics || []).forEach((t) => {
      const topicObj = {
        topic_id: t.topic_id,
        topic_title: t.topic,
        chapter_title: t.cid,
        subject_name: t.sid,
        subject_id: t.sid,
        chapter_id: t.cid,
        visit_count: 0,
        pass_count: 0,
        fail_count: 0,
      };
      if (t.topic_id != null) topicMap.set(t.topic_id, topicObj);
      if (t.topic) titleMap.set(t.topic.toLowerCase().trim(), topicObj);
    });

    const getTopicItem = (id, title) => {
      if (id != null && topicMap.has(id)) return topicMap.get(id);
      if (title && titleMap.has(title.toLowerCase().trim())) return titleMap.get(title.toLowerCase().trim());
      return null;
    };

    // 1. Fetch behavioral visits from learning_events + assessment evidence from server-verified question_attempts
    const { data: events, error: eventErr } = await supabase
      .from("learning_events")
      .select("id, client_event_id, topic_id, event_type, created_at, metadata")
      .eq("user_id", userId)
      .order("created_at", { ascending: true });

    if (eventErr) {
      logger.db("SELECT", "learning_events", "error", { error: eventErr.message });
    }

    const { data: verifiedAttempts, error: attemptsErr } = await supabase
      .from("question_attempts")
      .select("id, submission_id, topic_id, topic_key, is_correct, score, attempted_at")
      .eq("user_id", userId)
      .order("attempted_at", { ascending: true });

    if (attemptsErr) {
      logger.db("SELECT", "question_attempts", "error", { error: attemptsErr.message });
    }

    const attempts = [];
    let totalVisits = 0;
    let correctCount = 0;
    let incorrectCount = 0;

    if (events) {
      events.forEach((e) => {
        const isVisit = e.event_type === "visit" || e.event_type === "lesson_opened";
        const item = getTopicItem(e.topic_id, null);
        if (item && isVisit) {
          item.visit_count += 1;
          totalVisits += 1;
        }
      });
    }

    if (verifiedAttempts) {
      verifiedAttempts.forEach((a) => {
        const isPass = a.is_correct === true;
        const item = getTopicItem(a.topic_id, null);
        if (item) {
          if (isPass) {
            item.pass_count += 1;
            correctCount += 1;
          } else {
            item.fail_count += 1;
            incorrectCount += 1;
          }
          attempts.push({
            id: a.id,
            client_event_id: a.submission_id || null,
            topic_id: a.topic_id,
            topic: item.topic_title,
            subject_id: item.subject_id,
            chapter_id: item.chapter_id,
            correct: isPass,
            event_type: isPass ? "question_correct" : "question_incorrect",
            cognitive_level: null,
            created_at: a.attempted_at,
          });
        }
      });
    }

    // 2. User-specific progress (for backward compatibility)
    const { data: progressRows } = await supabase
      .from("progress")
      .select("topic_id, topic_title, completed, score")
      .eq("user_id", userId);

    if (progressRows) {
      progressRows.forEach((p) => {
        const item = getTopicItem(p.topic_id, p.topic_title);
        if (item) {
          if (p.completed && item.pass_count === 0) item.pass_count = 1;
          if (p.score != null && p.score < 50 && item.fail_count === 0) item.fail_count = 1;
        }
      });
    }

    const rows = Array.from(topicMap.values());
    const mostVisited = [...rows].filter((r) => r.visit_count > 0).sort((a, b) => b.visit_count - a.visit_count).slice(0, 10);
    const mostPassed = [...rows].filter((r) => r.pass_count > 0).sort((a, b) => b.pass_count - a.pass_count).slice(0, 10);
    const mostFailed = [...rows].filter((r) => r.fail_count > 0).sort((a, b) => b.fail_count - a.fail_count).slice(0, 10);
    const unvisited = rows.filter((r) => r.visit_count === 0 && r.pass_count === 0);

    const totalQuestionsAnswered = attempts.length;
    const hasAssessmentEvidence = totalQuestionsAnswered > 0;
    const isColdStart = !hasAssessmentEvidence;

    const intelligenceState =
      totalQuestionsAnswered === 0
        ? "no_evidence"
        : totalQuestionsAnswered < 5
        ? "early_evidence"
        : "established";

    // 3. Fetch Spaced Reviews for retention evaluation
    const { data: spacedReviews } = await supabase
      .from("spaced_reviews")
      .select("id, user_id, topic_id, topic_title, next_review_at, interval_days, repetitions")
      .eq("user_id", userId);

    // 4. Compute and record Authoritative Intelligence Decision (Immutable Ledger)
    const authoritativeDecision = await intelligenceService.computeAndRecordDecision(
      supabase,
      userId,
      attempts,
      rows,
      spacedReviews || []
    );

    logger.action("ANALYTICS_FETCHED", "success", {
      userId,
      totalTopics: rows.length,
      totalQuestionsAnswered,
      totalVisits,
      isColdStart,
      intelligenceState,
      decisionId: authoritativeDecision.decisionId,
      decisionType: authoritativeDecision.decisionType,
    });

    res.json({
      authority: "SERVER_VERIFIED",
      engineVersion: authoritativeDecision.engineVersion,
      ruleVersion: authoritativeDecision.ruleVersion,
      schemaVersion: authoritativeDecision.schemaVersion,
      decision: authoritativeDecision,
      coldStart: isColdStart,
      intelligenceState,
      evidence: {
        totalQuestionsAnswered,
        totalVisits,
        correctCount,
        incorrectCount,
        attempts, // Canonical real assessment attempts (1:1 with learner actions)
      },
      topics: rows,
      mostVisited: isColdStart ? [] : mostVisited,
      mostPassed: isColdStart ? [] : mostPassed,
      mostFailed: isColdStart ? [] : mostFailed,
      unvisited,
    });
  } catch (err) {
    logger.error("ANALYTICS_FETCH", err);
    res.status(500).json({ error: "Internal server error" });
  }
});

// Endpoint: Internal Intelligence & Telemetry Health Observability (Admin-Only)
app.get(
  "/api/admin/intelligence-health",
  adminLimiter,
  requireAdminAuth(() => app.locals.supabase || supabase),
  async (req, res) => {
  const activeSupabase = app.locals.supabase || supabase;
  try {
    const { data: healthLogs } = await activeSupabase
      .from("telemetry_health_logs")
      .select("*")
      .order("recorded_at", { ascending: false })
      .limit(50);

    const { data: decisions } = await activeSupabase
      .from("intelligence_decisions")
      .select("id, decision_type, action_type, engine_version, rule_version, created_at, supersedes_decision_id")
      .order("created_at", { ascending: false })
      .limit(50);

    const totalBatches = (healthLogs || []).length;
    const totalValid = (healthLogs || []).reduce((acc, h) => acc + (h.valid_events_count || 0), 0);
    const totalRejected = (healthLogs || []).reduce((acc, h) => acc + (h.rejected_events_count || 0), 0);
    const totalDuplicates = (healthLogs || []).reduce((acc, h) => acc + (h.duplicates_suppressed || 0), 0);

    res.json({
      status: "healthy",
      engineVersion: intelligenceService.ENGINE_VERSION,
      ruleVersion: intelligenceService.RULE_VERSION,
      schemaVersion: intelligenceService.SCHEMA_VERSION,
      telemetryObservability: {
        batchesObserved: totalBatches,
        totalValidEvents: totalValid,
        totalRejectedEvents: totalRejected,
        totalDuplicatesSuppressed: totalDuplicates,
        rejectionRatePct: totalValid + totalRejected > 0
          ? ((totalRejected / (totalValid + totalRejected)) * 100).toFixed(2)
          : "0.00",
        recentLogs: healthLogs || []
      },
      decisionsObservability: {
        recentDecisionsCount: (decisions || []).length,
        recentDecisions: decisions || []
      }
    });
  } catch (err) {
    logger.error("INTELLIGENCE_HEALTH_FETCH", err);
    res.status(500).json({ error: "Failed fetching intelligence health" });
  }
});

// Fix: Map /logs to /api/logs with same rate-limiting and payload validation
app.post("/logs", logsLimiter, (req, res) => {
  const { logs } = req.body || {};
  if (!Array.isArray(logs)) {
    return res.status(400).json({ error: "logs array is required" });
  }
  if (logs.length > 20) {
    return res.status(400).json({ error: "Maximum 20 log entries per request" });
  }
  logs.forEach((log) => {
    if (log && typeof log === "object") {
      logger.debug("FRONTEND_LOG", {
        level: String(log.level || "info").slice(0, 20),
        message: String(log.message || "").slice(0, 500),
        source: "frontend",
      });
    }
  });
  return res.status(204).send();
});

// ─────────────────────────────────────────────────────────────
// LEARNING FEATURE SYNC ENDPOINTS
// ─────────────────────────────────────────────────────────────

/**
 * Helper: resolve a topic_id from (subject_id, chapter_key, topic_title)
 * Returns null if not found.
 */
async function resolveTopicId(sid, cid, topicTitle) {
  const { data, error } = await supabase
    .from("content_view")
    .select("topic_id")
    .eq("sid", sid)
    .eq("cid", cid)
    .eq("topic", topicTitle)
    .limit(1);
  if (error || !data || data.length === 0) return null;
  return data[0].topic_id;
}

/**
 * Helper: resolve user_id from Authorization Bearer token.
 * Returns null if unauthenticated or token invalid.
 */
async function resolveUserId(req) {
  const activeSupabase = app.locals.supabase || supabase;
  if (!activeSupabase?.auth?.getUser) return null;
  const auth = req.headers.authorization || "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : null;
  if (!token) return null;
  const { data, error } = await activeSupabase.auth.getUser(token);
  const user = data?.user;
  if (error || !user) return null;
  const lockState = await isAccountDeletionLocked(activeSupabase, user.id);
  if (lockState.locked) {
    req.accountDeletionFrozen = true;
    return null;
  }
  return user.id;
}
const getUserId = resolveUserId;

// ── MISTAKES ─────────────────────────────────────────────────

// POST /api/mistakes — save or update a missed question
app.post("/api/mistakes", async (req, res) => {
  try {
    const userId = await resolveUserId(req);
    if (!userId) {
      if (req.accountDeletionFrozen) {
        return res.status(403).json({ error: "Account deletion is in progress", code: "ACCOUNT_DELETION_FROZEN" });
      }
      return res.status(401).json({ error: "Unauthenticated" });
    }

    const { sid, cid, topicTitle, questionIndex, questionText, correctAnswer, solution } = req.body || {};
    if (!sid || !cid || !topicTitle || questionIndex == null) {
      return res.status(400).json({ error: "sid, cid, topicTitle, questionIndex are required" });
    }

    const topicId = await resolveTopicId(sid, cid, topicTitle);
    if (!topicId) return res.status(404).json({ error: "Topic not found" });

    const { error } = await supabase
      .from("user_mistakes")
      .upsert({
        user_id: userId,
        topic_id: topicId,
        subject_id: sid,
        chapter_key: cid,
        question_index: questionIndex,
        question_text: questionText || "",
        correct_answer: correctAnswer || "",
        solution: solution || "",
        resolved: false,
        updated_at: new Date().toISOString(),
      }, { onConflict: "user_id,topic_id,question_index", ignoreDuplicates: false });

    if (error) {
      logger.db("UPSERT", "user_mistakes", "error", { error: error.message });
      return res.status(500).json({ error: "Failed to save mistake" });
    }

    logger.action("MISTAKE_SAVED", "success", { userId, topicId, questionIndex });
    res.json({ ok: true });
  } catch (err) {
    logger.error("MISTAKE_SAVE", err);
    res.status(500).json({ error: "Internal server error" });
  }
});

// PATCH /api/mistakes/resolve — mark a mistake as resolved
app.patch("/api/mistakes/resolve", async (req, res) => {
  try {
    const userId = await resolveUserId(req);
    if (!userId) {
      if (req.accountDeletionFrozen) {
        return res.status(403).json({ error: "Account deletion is in progress", code: "ACCOUNT_DELETION_FROZEN" });
      }
      return res.status(401).json({ error: "Unauthenticated" });
    }

    const { sid, cid, topicTitle, questionIndex } = req.body || {};
    if (!sid || !cid || !topicTitle || questionIndex == null) {
      return res.status(400).json({ error: "sid, cid, topicTitle, questionIndex are required" });
    }

    const topicId = await resolveTopicId(sid, cid, topicTitle);
    if (!topicId) return res.status(404).json({ error: "Topic not found" });

    const { error } = await supabase
      .from("user_mistakes")
      .update({ resolved: true, resolved_at: new Date().toISOString(), updated_at: new Date().toISOString() })
      .eq("user_id", userId)
      .eq("topic_id", topicId)
      .eq("question_index", questionIndex);

    if (error) {
      logger.db("UPDATE", "user_mistakes", "error", { error: error.message });
      return res.status(500).json({ error: "Failed to resolve mistake" });
    }

    logger.action("MISTAKE_RESOLVED", "success", { userId, topicId, questionIndex });
    res.json({ ok: true });
  } catch (err) {
    logger.error("MISTAKE_RESOLVE", err);
    res.status(500).json({ error: "Internal server error" });
  }
});

// GET /api/mistakes — fetch all unresolved mistakes for the user
app.get("/api/mistakes", async (req, res) => {
  try {
    const userId = await resolveUserId(req);
    if (!userId) {
      if (req.accountDeletionFrozen) {
        return res.status(403).json({ error: "Account deletion is in progress", code: "ACCOUNT_DELETION_FROZEN" });
      }
      return res.status(401).json({ error: "Unauthenticated" });
    }

    const { data, error } = await supabase
      .from("user_mistakes")
      .select(`
        id, topic_id, subject_id, chapter_key, question_index,
        question_text, correct_answer, solution,
        resolved, attempt_count, created_at, updated_at,
        topics ( title )
      `)
      .eq("user_id", userId)
      .eq("resolved", false)
      .order("updated_at", { ascending: false });

    if (error) {
      logger.db("SELECT", "user_mistakes", "error", { error: error.message });
      return res.status(500).json({ error: "Failed to fetch mistakes" });
    }

    res.json(data || []);
  } catch (err) {
    logger.error("MISTAKES_FETCH", err);
    res.status(500).json({ error: "Internal server error" });
  }
});

// ── SPACED REVIEWS ────────────────────────────────────────────

// POST /api/spaced-reviews — upsert a review schedule
app.post("/api/spaced-reviews", async (req, res) => {
  try {
    const userId = await resolveUserId(req);
    if (!userId) {
      if (req.accountDeletionFrozen) {
        return res.status(403).json({ error: "Account deletion is in progress", code: "ACCOUNT_DELETION_FROZEN" });
      }
      return res.status(401).json({ error: "Unauthenticated" });
    }

    const { sid, cid, topicTitle, nextReviewAt, intervalDays, easeFactor, repetitions } = req.body || {};
    if (!sid || !cid || !topicTitle || !nextReviewAt) {
      return res.status(400).json({ error: "sid, cid, topicTitle, nextReviewAt are required" });
    }

    const topicId = await resolveTopicId(sid, cid, topicTitle);
    if (!topicId) return res.status(404).json({ error: "Topic not found" });

    const { error } = await supabase
      .from("spaced_reviews")
      .upsert({
        user_id: userId,
        topic_id: topicId,
        next_review_at: nextReviewAt,
        interval_days: intervalDays || 1,
        ease_factor: easeFactor || 2.5,
        repetitions: repetitions || 0,
        updated_at: new Date().toISOString(),
      }, { onConflict: "user_id,topic_id", ignoreDuplicates: false });

    if (error) {
      logger.db("UPSERT", "spaced_reviews", "error", { error: error.message });
      return res.status(500).json({ error: "Failed to save spaced review" });
    }

    logger.action("SPACED_REVIEW_SAVED", "success", { userId, topicId });
    res.json({ ok: true });
  } catch (err) {
    logger.error("SPACED_REVIEW_SAVE", err);
    res.status(500).json({ error: "Internal server error" });
  }
});

// GET /api/spaced-reviews — fetch due reviews for the user
app.get("/api/spaced-reviews", async (req, res) => {
  try {
    const userId = await resolveUserId(req);
    if (!userId) {
      if (req.accountDeletionFrozen) {
        return res.status(403).json({ error: "Account deletion is in progress", code: "ACCOUNT_DELETION_FROZEN" });
      }
      return res.status(401).json({ error: "Unauthenticated" });
    }

    const { data, error } = await supabase
      .from("user_review_queue")
      .select("*")
      .eq("user_id", userId);

    if (error) {
      logger.db("SELECT", "user_review_queue", "error", { error: error.message });
      return res.status(500).json({ error: "Failed to fetch review queue" });
    }

    res.json(data || []);
  } catch (err) {
    logger.error("SPACED_REVIEWS_FETCH", err);
    res.status(500).json({ error: "Internal server error" });
  }
});

// ── USER NOTES ────────────────────────────────────────────────

// POST /api/notes — save personal synthesis note
app.post("/api/notes", async (req, res) => {
  try {
    const userId = await resolveUserId(req);
    if (!userId) {
      if (req.accountDeletionFrozen) {
        return res.status(403).json({ error: "Account deletion is in progress", code: "ACCOUNT_DELETION_FROZEN" });
      }
      return res.status(401).json({ error: "Unauthenticated" });
    }

    const { sid, cid, topicTitle, noteText } = req.body || {};
    if (!sid || !cid || !topicTitle) {
      return res.status(400).json({ error: "sid, cid, topicTitle are required" });
    }

    const topicId = await resolveTopicId(sid, cid, topicTitle);
    if (!topicId) return res.status(404).json({ error: "Topic not found" });

    const { error } = await supabase
      .from("user_notes")
      .upsert({
        user_id: userId,
        topic_id: topicId,
        note_text: noteText || "",
        updated_at: new Date().toISOString(),
      }, { onConflict: "user_id,topic_id", ignoreDuplicates: false });

    if (error) {
      logger.db("UPSERT", "user_notes", "error", { error: error.message });
      return res.status(500).json({ error: "Failed to save note" });
    }

    res.json({ ok: true });
  } catch (err) {
    logger.error("NOTE_SAVE", err);
    res.status(500).json({ error: "Internal server error" });
  }
});

// GET /api/notes/:sid/:cid/:topicTitle — fetch note for a topic
app.get("/api/notes/:sid/:cid/:topicTitle", async (req, res) => {
  try {
    const userId = await resolveUserId(req);
    if (!userId) {
      if (req.accountDeletionFrozen) {
        return res.status(403).json({ error: "Account deletion is in progress", code: "ACCOUNT_DELETION_FROZEN" });
      }
      return res.status(401).json({ note_text: "" });
    }

    const { sid, cid, topicTitle } = req.params;
    const topicId = await resolveTopicId(sid, cid, decodeURIComponent(topicTitle));
    if (!topicId) return res.json({ note_text: "" });

    const { data, error } = await supabase
      .from("user_notes")
      .select("note_text, updated_at")
      .eq("user_id", userId)
      .eq("topic_id", topicId)
      .maybeSingle();

    if (error) {
      logger.db("SELECT", "user_notes", "error", { error: error.message });
      return res.json({ note_text: "" });
    }

    res.json({ note_text: data?.note_text || "", updated_at: data?.updated_at });
  } catch (err) {
    logger.error("NOTE_FETCH", err);
    res.json({ note_text: "" });
  }
});

// ── ENROLLMENTS ───────────────────────────────────────────────

// POST /api/enroll — enroll user in a subject
app.post("/api/enroll", async (req, res) => {
  try {
    const userId = await resolveUserId(req);
    if (!userId) {
      if (req.accountDeletionFrozen) {
        return res.status(403).json({ error: "Account deletion is in progress", code: "ACCOUNT_DELETION_FROZEN" });
      }
      return res.status(401).json({ error: "Unauthenticated" });
    }

    const { subjectId } = req.body || {};
    if (!subjectId) return res.status(400).json({ error: "subjectId is required" });

    const { error } = await supabase
      .from("enrollments")
      .upsert({ user_id: userId, subject_id: subjectId }, { onConflict: "user_id,subject_id", ignoreDuplicates: true });

    if (error) {
      logger.db("UPSERT", "enrollments", "error", { error: error.message });
      return res.status(500).json({ error: "Failed to enroll" });
    }

    logger.action("ENROLLED", "success", { userId, subjectId });
    res.json({ ok: true });
  } catch (err) {
    logger.error("ENROLL", err);
    res.status(500).json({ error: "Internal server error" });
  }
});

// GET /api/enrollments — get all enrolled subjects for the user
app.get("/api/enrollments", async (req, res) => {
  try {
    const userId = await resolveUserId(req);
    if (!userId) {
      if (req.accountDeletionFrozen) {
        return res.status(403).json({ error: "Account deletion is in progress", code: "ACCOUNT_DELETION_FROZEN" });
      }
      return res.status(401).json({ error: "Unauthenticated" });
    }

    const { data, error } = await supabase
      .from("enrollments")
      .select("subject_id, enrolled_at, subjects(name)")
      .eq("user_id", userId);

    if (error) {
      logger.db("SELECT", "enrollments", "error", { error: error.message });
      return res.status(500).json({ error: "Failed to fetch enrollments" });
    }

    res.json(data || []);
  } catch (err) {
    logger.error("ENROLLMENTS_FETCH", err);
    res.status(500).json({ error: "Internal server error" });
  }
});

// POST /api/progress — server-derived mastery reconciliation (Phase 4: ignores client mastered/score claims)
app.post("/api/progress", progressLimiter, async (req, res) => {
  try {
    const activeSupabase = app.locals.supabase || supabase;
    const authRes = await authenticateWritableRequest(req, activeSupabase);
    if (!authRes.user) {
      return res.status(authRes.status || 401).json({
        error: authRes.error || "Unauthenticated",
        ...(authRes.code ? { code: authRes.code } : {}),
      });
    }
    const user = authRes.user;

    const { sid, cid, topicTitle } = req.body || {};
    if (!sid || !cid || !topicTitle) {
      return res.status(400).json({ error: "sid, cid, topicTitle are required" });
    }

    const topicId = await resolveTopicId(sid, cid, topicTitle);
    if (!topicId) return res.status(404).json({ error: "Topic not found" });

    const derived = await deriveAndPersistTopicMastery({
      supabase: activeSupabase,
      userId: user.id,
      topicId,
      subjectId: sid,
      chapterKey: cid,
      topicTitle,
    });

    logger.action("PROGRESS_SAVED", "success", { userId: user.id, topicId, mastered: derived?.mastered });
    res.json({ ok: true, progress: derived });
  } catch (err) {
    logger.error("PROGRESS_SAVE", err);
    res.status(500).json({ error: "Internal server error" });
  }
});

// GET /api/progress — fetch user-specific progress (mastered topics, scores, completion)
app.get("/api/progress", async (req, res) => {
  try {
    const userId = await resolveUserId(req);
    if (!userId) {
      if (req.accountDeletionFrozen) {
        return res.status(403).json({ error: "Account deletion is in progress", code: "ACCOUNT_DELETION_FROZEN" });
      }
      return res.status(401).json({ error: "Unauthenticated" });
    }

    const { data: progressRows, error } = await supabase
      .from("progress")
      .select("*")
      .eq("user_id", userId);

    if (error) {
      logger.db("SELECT", "progress", "error", { error: error.message });
      return res.status(500).json({ error: "Failed to fetch progress" });
    }

    if (!progressRows || progressRows.length === 0) {
      return res.json({ progress: [] });
    }

    const topicIds = progressRows.map((p) => p.topic_id);
    const { data: contentRows } = await supabase
      .from("content_view")
      .select("topic_id, sid, cid, topic")
      .in("topic_id", topicIds);

    const topicMap = new Map();
    if (contentRows) {
      contentRows.forEach((c) => topicMap.set(c.topic_id, c));
    }

    const result = progressRows.map((p) => {
      const topicInfo = topicMap.get(p.topic_id) || {};
      const sid = topicInfo.sid;
      const cid = topicInfo.cid;
      const topic = topicInfo.topic;
      return {
        topic_id: p.topic_id,
        sid,
        cid,
        topic,
        topicKey: sid && cid && topic ? `${sid}|${cid}|${topic}` : null,
        mastered: !!p.mastered,
        completed: !!p.completed,
        score: p.score,
        confidence_level: p.confidence_level,
        updated_at: p.updated_at,
      };
    });

    res.json({ progress: result });
  } catch (err) {
    logger.error("PROGRESS_GET", err);
    res.status(500).json({ error: "Internal server error" });
  }
});

// GET /api/achievements — Fetch user achievements
app.get('/api/achievements', async (req, res) => {
  try {
    const userId = await getUserId(req);
    if (!userId) {
      if (req.accountDeletionFrozen) {
        return res.status(403).json({ error: "Account deletion is in progress", code: "ACCOUNT_DELETION_FROZEN" });
      }
      return res.status(401).json({ error: "Unauthorized" });
    }

    const { data, error } = await supabase
      .from('achievements')
      .select('*')
      .eq('user_id', userId)
      .order('unlocked_at', { ascending: false });

    if (error) {
      logger.db('SELECT', 'achievements', 'error', { error: error.message });
      return res.status(500).json({ error: "Failed to fetch achievements" });
    }

    res.json({ achievements: data || [] });
  } catch (err) {
    logger.error("ACHIEVEMENTS_GET", err);
    res.status(500).json({ error: "Internal server error" });
  }
});

// POST /api/achievements — server-verified achievement minting (Phase 4: rejects unearned claims)
app.post('/api/achievements', async (req, res) => {
  try {
    const activeSupabase = app.locals.supabase || supabase;
    const authRes = await authenticateWritableRequest(req, activeSupabase);
    if (!authRes.user) {
      return res.status(authRes.status || 401).json({
        error: authRes.error || "Unauthorized",
        ...(authRes.code ? { code: authRes.code } : {}),
      });
    }
    const user = authRes.user;

    const { achievementName } = req.body || {};
    if (!achievementName) {
      return res.status(400).json({ error: "achievementName is required" });
    }

    const result = await evaluateAndMintAchievements({
      supabase: activeSupabase,
      userId: user.id,
    });

    if (!result.earned.includes(achievementName)) {
      return res.status(403).json({
        error: `ACHIEVEMENT_NOT_EARNED: "${achievementName}" is not supported by server-verified evidence`,
        code: "ACHIEVEMENT_NOT_EARNED",
      });
    }

    logger.action("ACHIEVEMENT_UNLOCKED", "success", { userId: user.id, achievementName });
    res.json({ ok: true, earned: result.earned, newlyMinted: result.newlyMinted });
  } catch (err) {
    logger.error("ACHIEVEMENT_POST", err);
    res.status(500).json({ error: "Internal server error" });
  }
});

// DELETE /api/account — Permanent Account Deletion Lifecycle (Phase 2)
// Derives userId strictly from verified JWT; freezes writes, deletes all
// approved user-associated data, deletes auth identity, and verifies completion.
app.delete("/api/account", progressLimiter, async (req, res) => {
  const activeSupabase = app.locals.supabase || supabase;
  const { user, error: authError } = await authenticateRequest(req, activeSupabase);
  if (!user) {
    return res.status(401).json({ error: authError || "Unauthorized" });
  }

  try {
    const result = await executeAccountDeletion({
      supabase: activeSupabase,
      userId: user.id,
      source: "in_app",
    });
    return res.status(200).json({
      ok: true,
      ...result,
    });
  } catch (err) {
    if (err?.status === 401 || err?.status === 409 || err?.status === 503) {
      return res.status(err.status).json({
        error: err.message,
        ...(err.code ? { code: err.code } : {}),
        ...(err.requestId ? { requestId: err.requestId } : {}),
      });
    }
    return res.status(500).json({
      error: "Failed to complete account deletion",
      ...(err?.code ? { code: err.code } : {}),
      ...(err?.deletionStatus ? { deletionStatus: err.deletionStatus } : {}),
      ...(err?.requestId ? { requestId: err.requestId } : {}),
    });
  }
});

// External Account Deletion API Contract (Phase 2.10)
app.post("/api/account/external-delete-request", externalDeleteLimiter, async (req, res) => {
  const activeSupabase = app.locals.supabase || supabase;
  try {
    const result = await initiateExternalDeletion({
      supabase: activeSupabase,
      email: req.body?.email,
      sendVerificationEmail: app.locals.externalDeletionMailer || null,
    });
    return res.status(202).json(result);
  } catch (err) {
    if (err?.status === 400 || err?.status === 503) {
      return res.status(err.status).json({ error: err.message });
    }
    logger.error("EXTERNAL_DELETE_INIT_ERROR", err);
    return res.status(500).json({ error: "Unable to process deletion request" });
  }
});

app.post("/api/account/external-delete-confirm", externalDeleteLimiter, async (req, res) => {
  const activeSupabase = app.locals.supabase || supabase;
  try {
    const result = await confirmExternalDeletion({
      supabase: activeSupabase,
      token: req.body?.token,
    });
    return res.status(200).json({ ok: true, ...result });
  } catch (err) {
    if (err?.status === 400 || err?.status === 409 || err?.status === 503) {
      return res.status(err.status).json({
        error: err.message,
        ...(err.code ? { code: err.code } : {}),
      });
    }
    logger.error("EXTERNAL_DELETE_CONFIRM_ERROR", err);
    return res.status(500).json({
      error: "Failed to verify account deletion",
      ...(err?.code ? { code: err.code } : {}),
    });
  }
});

app.get("/api/account/external-delete-status", externalDeleteLimiter, async (req, res) => {
  const activeSupabase = app.locals.supabase || supabase;
  try {
    const auth = req.headers.authorization || "";
    const bearerToken = auth.startsWith("Bearer ") ? auth.slice(7).trim() : null;
    const statusToken = bearerToken || req.query?.statusToken || null;

    const result = await getExternalDeletionStatus({
      supabase: activeSupabase,
      requestId: req.query?.requestId,
      statusToken,
    });
    return res.status(200).json(result);
  } catch (err) {
    if (err?.status === 400 || err?.status === 401 || err?.status === 503) {
      return res.status(err.status).json({
        error: err.message,
        ...(err.code ? { code: err.code } : {}),
      });
    }
    return res.status(500).json({ error: "Unable to check deletion status" });
  }
});

// Centralized safe error handler — never expose internal stack traces or DB secrets
app.use((err, req, res, _next) => {
  if (err?.code === "CORS_ORIGIN_REJECTED") {
    return res.status(403).json({ error: "Origin not allowed" });
  }
  if (err?.type === "entity.too.large" || err?.status === 413) {
    return res.status(413).json({ error: "Request payload too large" });
  }
  if (err instanceof SyntaxError && err.status === 400) {
    return res.status(400).json({ error: "Malformed JSON request body" });
  }
  logger.error("UNHANDLED_EXPRESS_ERROR", err);
  return res.status(500).json({ error: "Internal server error" });
});

app.locals.rateLimiters = {
  adminLimiter,
  gradeLimiter,
  eventsLimiter,
  logsLimiter,
  progressLimiter,
  externalDeleteLimiter,
};

module.exports = app;

