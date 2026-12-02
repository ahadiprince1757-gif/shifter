import { db } from "../db/db";
import staticCurriculum from "./curriculum.json";
import { ACTIVE_SUBJECT_IDS } from "./subjectRegistry";
import { curriculumRepo } from "../repository/curriculumRepo";

export const CONTENT_VERSION = 21;

const LOADED_SUBJECT_CACHE = new Map();

export const SUBJECT_TOPIC_LOADERS = {
  math: () => import("./math.js").then((m) => m.mathTopics),
  physics: () => import("./physics.js").then((m) => m.physicsTopics),
  chemistry: () => import("./chemistry.js").then((m) => m.chemistryTopics),
  biology: () => import("./biology.js").then((m) => m.biologyTopics),
  english: () => import("./english.js").then((m) => m.englishTopics),
  computer: () => import("./computer.js").then((m) => m.computerTopics),
};

export async function loadSubjectTopics(subjectId) {
  const sid = String(subjectId || "").toLowerCase().trim();
  if (LOADED_SUBJECT_CACHE.has(sid)) {
    return LOADED_SUBJECT_CACHE.get(sid);
  }
  const loader = SUBJECT_TOPIC_LOADERS[sid];
  if (!loader) return null;
  const topics = await loader();
  if (Array.isArray(topics)) {
    LOADED_SUBJECT_CACHE.set(sid, topics);
    return topics;
  }
  return null;
}

/**
 * Normalizes a topic string for loose comparison (handles dashes and whitespace).
 */
function normalizeTopicString(str) {
  return String(str || "")
    .replace(/[\u2010-\u2015]/g, "-")
    .replace(/\s+/g, " ")
    .toLowerCase()
    .trim();
}

/**
 * Retrieve a specific topic from the bundled static chunks.
 * Synchronously checks memory with zero network dependencies so offline notes always load.
 */
export async function getBundledTopic(subjectId, chapterId, topicId) {
  const sid = String(subjectId || "").toLowerCase().trim();
  const chid = String(chapterId || "").trim();
  const tid = String(topicId || "").trim();
  const topics = await loadSubjectTopics(sid);
  if (!topics || !Array.isArray(topics)) return null;

  try {
    const exactId = `${sid}|${chid}|${tid}`;
    let match = topics.find((t) => t.id === exactId);
    if (match) return match;

    // Direct match with un-trimmed topicId if different
    if (topicId !== tid) {
      match = topics.find((t) => t.id === `${sid}|${chid}|${topicId}`);
      if (match) return match;
    }

    // Fallback: loose comparison for punctuation/spacing differences
    const normTopic = normalizeTopicString(tid);
    match = topics.find(
      (t) =>
        t.curriculum_id === sid &&
        t.chapter_id === chid &&
        normalizeTopicString(t.topic) === normTopic
    );
    if (!match) {
      match = topics.find(
        (t) =>
          t.curriculum_id === sid &&
          normalizeTopicString(t.topic) === normTopic
      );
    }
    if (!match) {
      const topicAsChapter = normTopic.replace(/\s+/g, "_");
      match = topics.find(
        (t) =>
          t.curriculum_id === sid &&
          (t.chapter_id === topicAsChapter ||
           t.chapter_id.includes(topicAsChapter) ||
           topicAsChapter.includes(t.chapter_id))
      );
    }

    return match || null;
  } catch (err) {
    console.debug(`[ContentLoader] Note during bundled lookup for ${sid}:`, err);
    return null;
  }
}

export async function seedSubjectTopics(subjectId) {
  const topics = await loadSubjectTopics(subjectId);
  if (Array.isArray(topics) && topics.length > 0) {
    await db.topics.bulkPut(topics);
    return { count: topics.length };
  }
  return { count: 0 };
}

/**
 * Idempotently seeds curriculum metadata immediately and loads subject topics on demand.
 * Only writes when the stored content version differs or if the database is unseeded.
 */
export async function seedBundledTopics(force = false) {
  try {
    const meta = await db.sync_metadata.get("content_version").catch(() => null);
    const existingCount = await db.topics.count().catch(() => 0);

    // Keep Dexie curriculum table aligned with canonical subjects and chapters on startup
    const canonical = staticCurriculum.filter((s) => ACTIVE_SUBJECT_IDS.includes(s.id));
    await curriculumRepo.upsertBatch(canonical.map((c) => ({ ...c, is_deleted: false }))).catch(() => {});

    // If already seeded at current content version and has content, skip
    if (!force && meta?.version === CONTENT_VERSION && existingCount >= 390) {
      return { skipped: true, count: existingCount };
    }

    const loadedArrays = await Promise.all(
      Object.keys(SUBJECT_TOPIC_LOADERS).map((sid) => loadSubjectTopics(sid))
    );
    const allTopics = loadedArrays.flat().filter(Boolean);

    if (allTopics.length > 0) {
      // Remove any deprecated/orphan topics no longer in the static bundle
      const validIds = new Set(allTopics.map((t) => t.id));
      const currentStored = await db.topics.toArray().catch(() => []);
      const orphans = currentStored.filter((t) => !validIds.has(t.id));
      if (orphans.length > 0) {
        await db.topics.bulkDelete(orphans.map((t) => t.id)).catch(() => {});
      }

      await db.topics.bulkPut(allTopics);

      await db.sync_metadata.put({
        table_name: "content_version",
        version: CONTENT_VERSION,
        last_synced_at: Date.now(),
      });
    }

    return { skipped: false, count: allTopics.length };
  } catch (err) {
    console.debug("[ContentLoader] Seeding note:", err.message || err);
    return { error: err };
  }
}
