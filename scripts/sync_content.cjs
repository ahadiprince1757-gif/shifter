/**
 * Canonical Content Pipeline & Parity Verifier (Phase 6)
 *
 * - Assigns deterministic `canonicalTopicId`, `questionId`, `questionVersion`,
 *   and `contentVersion` independent of display titles.
 * - Detects legacy `topic_key` alias collisions.
 * - Verifies frontend (`frontend/src/data/`) and backend (`backend/data/`)
 *   topic & question parity across all active subjects.
 */

const path = require("node:path");
const crypto = require("node:crypto");
const { pathToFileURL } = require("node:url");

const CONTENT_VERSION = "21.0.0";
const ACTIVE_SUBJECTS = [
  "math",
  "physics",
  "chemistry",
  "biology",
  "english",
  "computer",
];

function normalizeTopicKeyPart(str) {
  return String(str || "")
    .replace(/[\u2010-\u2015]/g, "-")
    .replace(/\s+/g, " ")
    .toLowerCase()
    .trim();
}

function buildCanonicalTopicId(sid, cid, topicTitle) {
  const key = `${normalizeTopicKeyPart(sid)}|${normalizeTopicKeyPart(cid)}|${normalizeTopicKeyPart(topicTitle)}`;
  const hash = crypto.createHash("sha256").update(key).digest("hex").slice(0, 12);
  return `tixar_topic_${hash}`;
}

function computeQuestionVersion(question) {
  const payload = JSON.stringify({
    q: String(question?.q || question?.question || "").trim(),
    ans: question?.ans ?? question?.answer ?? "",
  });
  return crypto.createHash("sha256").update(payload).digest("hex").slice(0, 12);
}

function stampTopicQuestions(topic, sid) {
  const canonicalTopicId =
    topic.canonicalTopicId ||
    buildCanonicalTopicId(sid, topic.chapter_id || topic.cid, topic.topic || topic.id);
  const questions = Array.isArray(topic.qs) ? topic.qs : [];
  return {
    ...topic,
    canonicalTopicId,
    contentVersion: CONTENT_VERSION,
    qs: questions.map((q, idx) => ({
      ...q,
      questionId: q.questionId || `${canonicalTopicId}_q${idx}`,
      questionVersion: q.questionVersion || computeQuestionVersion(q),
    })),
  };
}

function detectTopicKeyCollisions(topics = []) {
  const seen = new Map();
  const collisions = [];
  for (const t of topics) {
    const sid = normalizeTopicKeyPart(t.curriculum_id || t.sid);
    const cid = normalizeTopicKeyPart(t.chapter_id || t.cid);
    const title = normalizeTopicKeyPart(t.topic || t.title);
    const normKey = `${sid}|${cid}|${title}`;
    if (seen.has(normKey)) {
      collisions.push({ normKey, firstId: seen.get(normKey), duplicateId: t.id });
    } else {
      seen.set(normKey, t.id);
    }
  }
  return collisions;
}

async function loadFrontendSubjectTopics(repoRoot, sid) {
  const fileUrl = pathToFileURL(path.join(repoRoot, "frontend", "src", "data", `${sid}.js`)).href;
  const mod = await import(fileUrl);
  const exportName = `${sid}Topics`;
  return Array.isArray(mod[exportName]) ? mod[exportName] : [];
}

function loadBackendSubjectTopics(repoRoot, sid) {
  const modPath = path.join(repoRoot, "backend", "data", `${sid}.js`);
  const resolved = require.resolve(modPath);
  delete require.cache[resolved];

  const topics = [];
  const prevAdd = global.add;
  global.add = (...args) => {
    const subj = String(args[0] || "").toLowerCase().trim();
    if (!subj) return;
    let cid = "";
    let topic = "";
    let qs = [];

    if (subj === "math" || subj === "biology") {
      const rawQs = args[args.length - 1];
      qs = Array.isArray(rawQs) ? rawQs : rawQs ? [rawQs] : [];
      const pathParts = args.slice(1, args.length - 2).map((s) => String(s).trim());
      cid = (pathParts[0] || "").toLowerCase();
      if (cid === "calculus" || cid === "limits") cid = "calculus";
      if (pathParts.length === 2) topic = pathParts[1];
      else if (pathParts.length >= 3) topic = pathParts[pathParts.length - 1];
    } else if (args.length >= 6) {
      cid = String(args[1] || "").trim().toLowerCase();
      topic = String(args[3] || "").trim();
      const rawQs = args[5] || [];
      qs = Array.isArray(rawQs) ? rawQs : rawQs ? [rawQs] : [];
    } else {
      cid = String(args[1] || "").trim().toLowerCase();
      topic = String(args[2] || "").trim();
      let rawQs = args[4] || [];
      if (!Array.isArray(rawQs) && rawQs) rawQs = [rawQs];
      if (Array.isArray(args[5])) rawQs = rawQs.concat(args[5]);
      qs = rawQs;
    }

    topics.push({
      id: `${subj}|${cid}|${topic}`,
      curriculum_id: subj,
      chapter_id: cid,
      topic,
      qs,
    });
  };

  try {
    require(resolved);
  } finally {
    global.add = prevAdd;
  }
  return topics;
}

async function verifyFrontendBackendContentParity(repoRoot = path.resolve(__dirname, "..")) {
  const report = {
    contentVersion: CONTENT_VERSION,
    subjects: {},
    totalTopicsChecked: 0,
    totalCollisions: 0,
    mismatches: [],
  };

  for (const sid of ACTIVE_SUBJECTS) {
    const feTopics = await loadFrontendSubjectTopics(repoRoot, sid);
    const beTopics = loadBackendSubjectTopics(repoRoot, sid);

    const collisions = detectTopicKeyCollisions(feTopics);
    report.totalCollisions += collisions.length;

    const beByNormKey = new Map(
      beTopics.map((t) => [
        `${normalizeTopicKeyPart(t.curriculum_id)}|${normalizeTopicKeyPart(t.chapter_id)}|${normalizeTopicKeyPart(t.topic)}`,
        t,
      ])
    );
    let matched = 0;

    for (const feT of feTopics) {
      const feNorm = `${normalizeTopicKeyPart(feT.curriculum_id)}|${normalizeTopicKeyPart(feT.chapter_id)}|${normalizeTopicKeyPart(feT.topic)}`;
      const beT = beTopics.find((t) => t.id === feT.id) || beByNormKey.get(feNorm);
      if (!beT) {
        report.mismatches.push({ sid, id: feT.id, reason: "MISSING_IN_BACKEND" });
        continue;
      }
      const feQs = Array.isArray(feT.data?.qs) ? feT.data.qs : Array.isArray(feT.qs) ? feT.qs : [];
      const beQs = Array.isArray(beT.qs) ? beT.qs : [];
      const feQCount = feQs.length;
      const beQCount = beQs.length;
      if (feQCount !== beQCount) {
        report.mismatches.push({
          sid,
          id: feT.id,
          reason: "QUESTION_COUNT_MISMATCH",
          feQCount,
          beQCount,
        });
        continue;
      }
      matched++;
    }

    report.totalTopicsChecked += feTopics.length;
    report.subjects[sid] = {
      frontendCount: feTopics.length,
      backendCount: beTopics.length,
      matched,
      collisions: collisions.length,
    };
  }

  return report;
}

if (require.main === module) {
  verifyFrontendBackendContentParity()
    .then((report) => {
      console.log(JSON.stringify(report, null, 2));
      if (report.mismatches.length > 0 || report.totalCollisions > 0) {
        process.exitCode = 1;
      }
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}

module.exports = {
  CONTENT_VERSION,
  ACTIVE_SUBJECTS,
  normalizeTopicKeyPart,
  buildCanonicalTopicId,
  computeQuestionVersion,
  stampTopicQuestions,
  detectTopicKeyCollisions,
  verifyFrontendBackendContentParity,
};
