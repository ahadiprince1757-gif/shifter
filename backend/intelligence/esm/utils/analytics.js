import { getActiveSession, getActiveUserId } from "../supabase";
import { getScopedStorageKey } from "./userDataScope";

const QUEUE_BASE_KEY = "tixar_learning_events";
const MAX_QUEUE_SIZE = 5000;
export const MAX_TELEMETRY_BATCH_SIZE = 100; // Matches backend /api/learning-events max batch limit (P1-3 fix)
const DUP_WINDOW_MS = 2000; // 2-second deduplication window for identical event payloads
const recentEventsCache = new Map();
const activeSyncs = new Set();

/**
 * Standardized Learning Event Vocabulary for Tixar's Student Brain
 */
export const LEARNING_EVENTS = {
  // Content interaction
  LESSON_OPENED: "lesson_opened",
  LESSON_COMPLETED: "lesson_completed",

  // Questions & Exercises
  QUESTION_STARTED: "question_started",
  QUESTION_ANSWERED: "question_answered",
  QUESTION_CORRECT: "question_correct",
  QUESTION_INCORRECT: "question_incorrect",

  // Learning Support & Scaffolding
  HINT_REQUESTED: "hint_requested",
  EXPLANATION_VIEWED: "explanation_viewed",

  // Assessment & Evaluation
  ASSESSMENT_STARTED: "assessment_started",
  ASSESSMENT_COMPLETED: "assessment_completed",

  // Revision & Retention
  TOPIC_REVIEWED: "topic_reviewed",
};

/**
 * Only navigation and scaffolding events are throttled.
 * Genuine learning assessment evidence is NEVER suppressed by UI deduplication.
 */
const DEDUPLICATED_EVENT_TYPES = new Set([
  LEARNING_EVENTS.LESSON_OPENED,
  LEARNING_EVENTS.LESSON_COMPLETED,
  LEARNING_EVENTS.QUESTION_STARTED,
  LEARNING_EVENTS.HINT_REQUESTED,
  LEARNING_EVENTS.EXPLANATION_VIEWED,
]);

/**
 * Checks whether an event is a rapid duplicate recorded within DUP_WINDOW_MS.
 * Includes optional actionId/questionId to distinguish legitimate rapid answers across distinct questions.
 */
function isRapidDuplicate(userId, type, subjectId, chapterId, topic, actionId = "") {
  const key = [
    userId || "guest",
    type,
    subjectId,
    chapterId || "general",
    topic || "general",
    actionId || ""
  ].join(":");

  const now = Date.now();
  const lastTimestamp = recentEventsCache.get(key);

  if (lastTimestamp && (now - lastTimestamp < DUP_WINDOW_MS)) {
    return true; // Suppress rapid duplicate within 2s
  }

  recentEventsCache.set(key, now);

  // Periodically remove stale deduplication entries
  if (recentEventsCache.size > 200) {
    for (const [k, time] of recentEventsCache.entries()) {
      if (now - time > DUP_WINDOW_MS * 5) {
        recentEventsCache.delete(k);
      }
    }
  }

  return false;
}

/**
 * Helper to generate a random unique UUID for event deduplication
 */
function generateId() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `${Date.now()}_${Math.random().toString(36).substring(2, 11)}`;
}

/**
 * Calculates storage key scoped strictly to userId
 */
function getQueueStorageKey(userId) {
  return getScopedStorageKey(QUEUE_BASE_KEY, userId || getActiveUserId());
}

/**
 * Retrieve all queued events for a specific user from local storage
 */
export function getQueuedEvents(userId = null) {
  try {
    const activeUserId = userId || getActiveUserId();
    const key = getQueueStorageKey(activeUserId);
    const data = localStorage.getItem(key);
    const events = data ? JSON.parse(data) : [];

    // Defensive filtering: ensure only events belonging to target userId are returned
    return events.filter((evt) => (evt.user_id || null) === (activeUserId || null));
  } catch (e) {
    console.error("[Telemetry] Failed to read event queue from localStorage", e);
    return [];
  }
}

/**
 * Overwrite/save the queue for a specific user to local storage
 */
export function saveQueuedEvents(userId, events) {
  try {
    const targetUserId = userId || getActiveUserId();
    const key = getQueueStorageKey(targetUserId);
    const safeEvents = events.filter((evt) => (evt.user_id || null) === (targetUserId || null));
    localStorage.setItem(key, JSON.stringify(safeEvents));
  } catch (e) {
    console.error("[Telemetry] Failed to save event queue to localStorage", e);
  }
}

/**
 * Halt background sync for a specific user
 */
export function haltSyncForUser(userId) {
  if (userId) {
    activeSyncs.delete(userId);
  }
}

/**
 * Clear queued events for a specific user
 */
export function clearQueuedEventsForUser(userId = null) {
  try {
    const activeUserId = userId || getActiveUserId();
    const key = getQueueStorageKey(activeUserId);
    localStorage.removeItem(key);
    console.log(`[Telemetry] Cleared telemetry event queue for ${activeUserId || "guest"}`);
  } catch (e) {
    console.error("[Telemetry] Failed to clear telemetry event queue", e);
  }
}

/**
 * Backward compatible clearQueuedEvents (clears guest and active session events)
 */
export function clearQueuedEvents() {
  const userId = getActiveUserId();
  clearQueuedEventsForUser(userId);
  clearQueuedEventsForUser(null);
}

/**
 * Flexible Educational Learning Event Recorder
 * Captures student action, CBC curriculum mapping, performance, and context.
 */
export function recordLearningEvent({
  subjectId,
  chapterId = null,
  topic = null,
  type,
  userId = null,

  // CBC curriculum mapping
  strand = null,
  subStrand = null,
  learningOutcomeId = null,

  // Performance & Assessment
  correct = null,
  score = null,
  questionId = null,
  questionType = null,

  // Behavior
  timeSpentSeconds = null,
  attempts = null,
  hintsUsed = 0,

  metadata = {},
}) {
  if (!subjectId || !type) {
    console.warn("[Telemetry] Skipping event record: subjectId and type are required.");
    return;
  }

  const activeUserId = userId || getActiveUserId();

  if (!activeUserId) {
    console.warn(`[Telemetry] Skipping ${type}: no authenticated user available.`);
    return;
  }

  const actionId = questionId || metadata?.questionId || metadata?.actionId || "";

  // Defense-in-depth: Suppress rapid duplicate event recordings for UI/scaffolding events
  if (
    DEDUPLICATED_EVENT_TYPES.has(type) &&
    isRapidDuplicate(activeUserId, type, subjectId, chapterId, topic, actionId)
  ) {
    console.warn(`[Telemetry] Suppressed rapid duplicate event (${type}) within ${DUP_WINDOW_MS}ms window.`);
    return;
  }

  const events = getQueuedEvents(activeUserId);

  const eventId = generateId();
  const newEvent = {
    id: eventId,
    client_event_id: eventId,
    user_id: activeUserId,
    subject_id: subjectId,
    chapter_id: chapterId || null,
    sid: subjectId,
    cid: chapterId || null,
    topic: topic || null,

    strand: strand || null,
    sub_strand: subStrand || null,
    learning_outcome_id: learningOutcomeId || null,

    event_type: type,

    correct: correct ?? null,
    score: score ?? null,

    question_id: questionId || null,
    question_type: questionType || null,

    time_spent_seconds: timeSpentSeconds ?? null,
    attempts: attempts ?? null,
    hints_used: hintsUsed ?? 0,

    metadata: metadata || {},

    created_at: new Date().toISOString(),
  };

  events.push(newEvent);

  if (events.length > MAX_QUEUE_SIZE) {
    events.splice(0, events.length - MAX_QUEUE_SIZE);
  }

  saveQueuedEvents(activeUserId, events);
  console.log(
    `[Telemetry] Recorded learning event: ${type} -> ${subjectId}/${chapterId || "general"}/${topic || "general"} [${activeUserId || "guest"}]`
  );

  // Trigger sync asynchronously in the background
  triggerSync(activeUserId);
}

/**
 * Backward-compatible legacy recordEvent wrapper
 */
export function recordEvent(sid, cid, topic, type, userId = null) {
  const mappedType =
    type === "pass"
      ? LEARNING_EVENTS.QUESTION_CORRECT
      : type === "fail"
      ? LEARNING_EVENTS.QUESTION_INCORRECT
      : type === "visit"
      ? LEARNING_EVENTS.LESSON_OPENED
      : type;

  recordLearningEvent({
    subjectId: sid,
    chapterId: cid,
    topic,
    type: mappedType,
    userId,
    correct: type === "pass" ? true : type === "fail" ? false : null,
  });
}

/**
 * Sync queued events to backend with identity validation & double-check safety
 */
export async function triggerSync(
  targetUserId = null,
  {
    fetchFn = typeof fetch === "function" ? fetch : null,
    getSessionFn = getActiveSession,
  } = {}
) {
  const session = typeof getSessionFn === "function" ? getSessionFn() : null;
  const activeUserId = targetUserId || session?.user?.id || session?.user_id || null;

  if (!activeUserId || typeof fetchFn !== "function") return { syncedCount: 0, remainingCount: 0 };
  if (activeSyncs.has(activeUserId)) return { syncedCount: 0, alreadyRunning: true };

  const events = getQueuedEvents(activeUserId);
  if (events.length === 0) return { syncedCount: 0, remainingCount: 0 };

  activeSyncs.add(activeUserId);
  const _analyticsBase = import.meta.env.PROD
    ? ((import.meta.env.VITE_API_URL && !import.meta.env.VITE_API_URL.includes("localhost"))
        ? import.meta.env.VITE_API_URL
        : "https://shifter-i49i.onrender.com")
    : (import.meta.env.VITE_API_URL || "http://localhost:3001");
  const syncUrl = `${_analyticsBase.replace(/\/$/, "")}/api/learning-events`;

  const safeEvents = events.filter((e) => e.user_id === activeUserId);
  if (safeEvents.length === 0) {
    activeSyncs.delete(activeUserId);
    return { syncedCount: 0, remainingCount: 0 };
  }

  let totalSynced = 0;

  try {
    const headers = {
      "Content-Type": "application/json",
    };
    if (session?.access_token) {
      headers["Authorization"] = `Bearer ${session.access_token}`;
    }

    // Drain in chunks <= MAX_TELEMETRY_BATCH_SIZE (100) so large offline queues never deadlock on HTTP 400
    for (let i = 0; i < safeEvents.length; i += MAX_TELEMETRY_BATCH_SIZE) {
      // Re-verify session identity before each chunk
      const preSession = typeof getSessionFn === "function" ? getSessionFn() : null;
      const preUserId = preSession?.user?.id || preSession?.user_id || null;
      if (preUserId !== activeUserId) {
        console.warn(`[Telemetry] User changed during chunked sync (${activeUserId} -> ${preUserId}). Stopping.`);
        break;
      }

      const chunk = safeEvents.slice(i, i + MAX_TELEMETRY_BATCH_SIZE);

      const res = await fetchFn(syncUrl, {
        method: "POST",
        headers,
        body: JSON.stringify({ events: chunk }),
      });

      if (res.ok) {
        const latestSession = typeof getSessionFn === "function" ? getSessionFn() : null;
        const latestUserId = latestSession?.user?.id || latestSession?.user_id || null;

        if (latestUserId !== activeUserId) {
          console.warn(`[Telemetry] User changed during sync (${activeUserId} -> ${latestUserId}). Preserving queue.`);
          break;
        }

        let body = null;
        try {
          if (typeof res.json === "function") {
            body = await res.json();
          }
        } catch {
          body = null;
        }

        // Condition F: On partial acknowledgment, remove ONLY explicitly acknowledged
        // (and permanently schema-rejected) IDs — NEVER discard unacknowledged events!
        let removableIds;
        let wasPartialFailure = false;

        if (body && Array.isArray(body.acknowledgedIds)) {
          const ackSet = new Set(body.acknowledgedIds);
          const rejSet = new Set(Array.isArray(body.rejectedIds) ? body.rejectedIds : []);
          removableIds = new Set([...ackSet, ...rejSet]);
          wasPartialFailure = removableIds.size < chunk.length;
        } else {
          removableIds = new Set(chunk.map((e) => e.client_event_id || e.id));
        }

        if (removableIds.size > 0) {
          console.log(`[Telemetry] Synced ${removableIds.size}/${chunk.length} events for user ${activeUserId}.`);
          const currentEvents = getQueuedEvents(activeUserId);
          const remainingEvents = currentEvents.filter(
            (e) => !removableIds.has(e.client_event_id || e.id) && !removableIds.has(e.id)
          );
          saveQueuedEvents(activeUserId, remainingEvents);
          totalSynced += removableIds.size;
        }

        if (wasPartialFailure) {
          console.warn("[Telemetry] Partial chunk acknowledgment — keeping unacknowledged events queued.");
          break;
        }
      } else {
        console.debug(`[Telemetry] Sync skipped or failed with status: ${res.status}`);
        break; // Keep failed chunk and subsequent chunks queued
      }
    }
  } catch (err) {
    console.debug("[Telemetry] Sync deferred (offline mode):", err.message);
  } finally {
    activeSyncs.delete(activeUserId);
  }

  return { syncedCount: totalSynced, remainingCount: getQueuedEvents(activeUserId).length };
}

// Retry sync on reconnection
if (typeof window !== "undefined") {
  window.addEventListener("online", () => {
    const session = getActiveSession();
    const activeUserId = session?.user?.id || session?.user_id || null;
    if (activeUserId) {
      triggerSync(activeUserId);
    }
  });

  setTimeout(() => {
    if (typeof navigator !== "undefined" && !navigator.onLine) return;
    const session = getActiveSession();
    const activeUserId = session?.user?.id || session?.user_id || null;
    if (activeUserId) triggerSync(activeUserId);
  }, 1500);
}
