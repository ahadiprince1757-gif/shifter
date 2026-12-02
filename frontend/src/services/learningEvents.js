import { getActiveUserId, getActiveSession } from "../supabase";

const ASSESSMENT_EVENT_TYPES = new Set([
  "question_answered",
  "quiz_completed",
  "repair_verified",
  "topic_mastered",
]);

function resolveEventsEndpoint() {
  const env = typeof import.meta !== "undefined" && import.meta.env ? import.meta.env : {};
  const rawBase = env.PROD
    ? env.VITE_API_URL &&
      !env.VITE_API_URL.includes("localhost") &&
      !env.VITE_API_URL.includes("vercel.app") &&
      env.VITE_API_URL.startsWith("http")
      ? env.VITE_API_URL
      : "https://shifter-i49i.onrender.com"
    : env.VITE_API_URL || "http://localhost:3001";
  return rawBase.replace(/\/$/, "") + "/api/learning-events";
}

/**
 * Log a student behavioral learning event (lesson_started, hint_requested, explanation_viewed)
 * through the backend telemetry endpoint rather than direct Supabase table writes.
 */
export async function logLearningEvent({
  userId = null,
  eventType,
  subjectId = null,
  chapterId = null,
  topicId = null,
  questionId = null,
  metadata = {},
}) {
  if (!eventType || ASSESSMENT_EVENT_TYPES.has(String(eventType))) {
    return false;
  }
  return batchLogLearningEvents([
    {
      user_id: userId || getActiveUserId(),
      event_type: eventType,
      subject_id: subjectId,
      chapter_id: chapterId,
      topic_id: topicId,
      question_id: questionId,
      metadata,
      created_at: new Date().toISOString(),
    },
  ]);
}

/**
 * Batch send behavioral learning events to `/api/learning-events`.
 */
export async function batchLogLearningEvents(events = []) {
  const activeUserId = getActiveUserId();
  const session = getActiveSession();
  if (!activeUserId || !session?.access_token || !Array.isArray(events) || events.length === 0) {
    return false;
  }

  const behavioralEvents = events.filter(
    (evt) => evt && !ASSESSMENT_EVENT_TYPES.has(String(evt.event_type || evt.type || ""))
  );
  if (behavioralEvents.length === 0 || typeof fetch !== "function") {
    return false;
  }

  try {
    const res = await fetch(resolveEventsEndpoint(), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${session.access_token}`,
      },
      body: JSON.stringify({ events: behavioralEvents }),
    });
    return res.ok;
  } catch (err) {
    console.error("[learningEvents] Exception logging behavioral events:", err);
    return false;
  }
}
