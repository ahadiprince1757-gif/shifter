/**
 * Canonical Content Service (Phase 6)
 *
 * Loads the canonical `frontend/src/data/<subject>.js` ESM modules on demand
 * in Node 24 so backend grading & diagnosis (`/api/authority/attempt`,
 * `/api/authority/mistake`, `/api/grade`) resolve the exact same questions
 * and indices as the offline frontend bundle (zero content drift).
 */

const path = require("node:path");
const { pathToFileURL } = require("node:url");

const SUBJECT_CACHE = new Map();

function normalizeTopicString(str) {
  return String(str || "")
    .replace(/[\u2010-\u2015]/g, "-")
    .replace(/\s+/g, " ")
    .toLowerCase()
    .trim();
}

async function loadCanonicalSubjectTopics(sid) {
  const cleanSid = String(sid || "").toLowerCase().trim();
  if (!cleanSid) return null;
  if (SUBJECT_CACHE.has(cleanSid)) {
    return SUBJECT_CACHE.get(cleanSid);
  }
  try {
    const fileUrl = pathToFileURL(
      path.resolve(__dirname, `../../frontend/src/data/${cleanSid}.js`)
    ).href;
    const mod = await import(fileUrl);
    const topics = mod[`${cleanSid}Topics`];
    if (Array.isArray(topics)) {
      SUBJECT_CACHE.set(cleanSid, topics);
      return topics;
    }
  } catch {
    return null;
  }
  return null;
}

async function getCanonicalFrontendTopic(sid, cid, topic) {
  const topics = await loadCanonicalSubjectTopics(sid);
  if (!topics) return null;

  const cleanSid = String(sid || "").toLowerCase().trim();
  const cleanCid = String(cid || "").trim();
  const cleanTopic = String(topic || "").trim();

  let match = topics.find((t) => t.id === `${cleanSid}|${cleanCid}|${cleanTopic}`);
  if (match) return match;

  const normTopic = normalizeTopicString(cleanTopic);
  match = topics.find(
    (t) =>
      t.curriculum_id === cleanSid &&
      normalizeTopicString(t.chapter_id) === normalizeTopicString(cleanCid) &&
      normalizeTopicString(t.topic) === normTopic
  );
  if (!match) {
    match = topics.find(
      (t) => t.curriculum_id === cleanSid && normalizeTopicString(t.topic) === normTopic
    );
  }
  return match || null;
}

module.exports = {
  loadCanonicalSubjectTopics,
  getCanonicalFrontendTopic,
};
