/**
 * Option A Direct-Supabase Outbox Transport (Phase 3C)
 *
 * Delivers user-scoped `sync_outbox` operations directly to Supabase under
 * strict `auth.uid() = user_id` RLS using Phase 3B canonical RPCs and
 * deterministic `topic_key` upserts.
 *
 * Error classification contract:
 * - Auth errors (401/403/UNAUTHENTICATED/42501) -> pause flush without burning retries.
 * - Permanent integrity/contract errors (`ATTEMPT_PAYLOAD_CONFLICT`,
 *   `MISSING_DIAGNOSED_SKILL`, `REPAIR_SKILL_MISMATCH`, `INVALID_*`) -> tagged
 *   `permanent: true` so OutboxWorker quarantines immediately without blocking queue.
 * - Transient network / 5xx errors -> thrown as retryable for exponential backoff.
 */

import { supabase, getActiveSession } from "../../supabase.js";
import { PERMANENT_ERROR_CODES } from "./OutboxWorker.js";

function resolveApiBase() {
  const env = typeof import.meta !== "undefined" && import.meta.env ? import.meta.env : {};
  const rawBase = env.PROD
    ? env.VITE_API_URL &&
      !env.VITE_API_URL.includes("localhost") &&
      !env.VITE_API_URL.includes("vercel.app") &&
      env.VITE_API_URL.startsWith("http")
      ? env.VITE_API_URL
      : "https://shifter-i49i.onrender.com"
    : env.VITE_API_URL || "http://localhost:3001";
  return rawBase.replace(/\/$/, "") + "/api";
}

function toNumericOrNull(val) {
  if (typeof val === "number" && Number.isFinite(val)) return Math.trunc(val);
  if (typeof val === "string" && /^\d+$/.test(val.trim())) return parseInt(val.trim(), 10);
  return null;
}

function classifySupabaseError(error) {
  const message = String(error?.message || error?.details || "Supabase operation failed");
  const details = String(error?.details || "");
  const combined = `${message} ${details}`;

  for (const code of PERMANENT_ERROR_CODES) {
    if (combined.includes(code)) {
      const err = new Error(message);
      err.code = code;
      err.permanent = true;
      return err;
    }
  }

  const err = new Error(message);
  err.code = error?.code || null;
  err.status = error?.status || error?.statusCode || null;
  if (err.code === "22023" || err.code === "22P02" || err.status === 400 || err.status === 422) {
    err.permanent = true;
  }
  return err;
}

export class SupabaseOutboxTransport {
  constructor(supabaseClient = supabase, options = {}) {
    this.supabase = supabaseClient;
    this.options = options || {};
  }

  async deliver(item) {
    const { entity_type: entityType, operation, payload = {}, user_id: userId } = item || {};

    if (entityType === "attempt" && operation === "CREATE") {
      return this._deliverAttempt(payload);
    }

    if (!this.supabase) {
      throw new Error("Supabase client unavailable");
    }

    if (entityType === "mistake" && operation === "UPSERT_DIAGNOSED") {
      return this._deliverDiagnosedMistake(payload);
    }

    if (entityType === "mistake" && operation === "VERIFY_REPAIR") {
      return this._deliverVerifiedRepair(payload);
    }

    if (entityType === "progress" && operation === "UPSERT") {
      return this._deliverProgress(userId, payload);
    }

    if (entityType === "spaced_review" && operation === "UPSERT") {
      return this._deliverSpacedReview(userId, payload);
    }

    if (entityType === "user_note" && operation === "UPSERT") {
      return this._deliverUserNote(userId, payload);
    }

    if (entityType === "achievement" && operation === "UPSERT") {
      return this._deliverAchievement(userId, payload);
    }

    const err = new Error(`Unsupported outbox operation: ${entityType}/${operation}`);
    err.code = "UNSUPPORTED_OPERATION";
    err.permanent = true;
    throw err;
  }

  async _postAuthority(endpointPath, payload) {
    const session = getActiveSession();
    if (!session?.access_token || typeof fetch !== "function") {
      return null;
    }

    const apiBase = this.options.apiBase || resolveApiBase();
    const response = await fetch(`${apiBase}${endpointPath}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${session.access_token}`,
      },
      body: JSON.stringify(payload),
    });

    const body = await response.json().catch(() => ({}));
    if (!response.ok) {
      const err = new Error(body?.error || `HTTP ${response.status}`);
      err.status = response.status;
      err.code = body?.code || null;
      if (response.status === 400 || response.status === 409 || response.status === 422) {
        err.permanent = true;
      }
      throw err;
    }

    return body;
  }

  async _deliverAttempt(payload) {
    if (typeof this.options.submitAttemptAuthority === "function") {
      return await this.options.submitAttemptAuthority(payload);
    }

    const authorityRes = await this._postAuthority("/authority/attempt", payload);
    if (authorityRes) return authorityRes;

    if (!this.supabase) {
      throw new Error("Supabase client unavailable");
    }

    const { data, error } = await this.supabase.rpc("record_immutable_attempt", {
      p_submission_id: payload.submission_id,
      p_question_key: String(payload.question_key ?? payload.question_id ?? ""),
      p_topic_key: payload.topic_key || null,
      p_subject_id: payload.subject_id || null,
      p_chapter_key: payload.chapter_key || null,
      p_question_id: toNumericOrNull(payload.question_id),
      p_topic_id: toNumericOrNull(payload.topic_id),
      p_user_answer: String(payload.user_answer ?? ""),
      p_user_work: String(payload.user_work ?? ""),
      p_is_correct: Boolean(payload.is_correct),
      p_grade: payload.grade || null,
      p_score: Number(payload.score ?? 0),
      p_time_spent_seconds: Number(payload.time_spent_seconds ?? 0),
      p_skill_id: payload.skill_id || null,
      p_diagnosis_status: payload.diagnosis_status || null,
      p_diagnosis_data: payload.diagnosis || null,
      p_is_repair_attempt: Boolean(payload.is_repair_attempt),
      p_client_timestamp: payload.client_timestamp || new Date().toISOString(),
    });

    if (error) throw classifySupabaseError(error);
    return data || { status: "INSERTED" };
  }

  async _deliverDiagnosedMistake(payload) {
    if (typeof this.options.submitMistakeAuthority === "function") {
      return await this.options.submitMistakeAuthority(payload);
    }

    const authorityRes = await this._postAuthority("/authority/mistake", payload);
    if (authorityRes) return authorityRes;

    if (!this.supabase) {
      throw new Error("Supabase client unavailable");
    }

    const { data, error } = await this.supabase.rpc("upsert_diagnosed_mistake", {
      p_topic_key: payload.topic_key,
      p_question_index: Number(payload.question_index ?? 0),
      p_subject_id: payload.subject_id || "general",
      p_chapter_key: payload.chapter_key || "general",
      p_topic_title: payload.topic_title || "",
      p_question_text: String(payload.question_text ?? ""),
      p_correct_answer: String(payload.correct_answer ?? ""),
      p_solution: String(payload.solution ?? ""),
      p_submission_id: payload.submission_id,
      p_skill_id: payload.skill_id,
      p_evidence_ids: Array.isArray(payload.evidence_ids) ? payload.evidence_ids : [],
      p_diagnosis_category: payload.diagnosis_category || null,
      p_diagnosis: payload.diagnosis || null,
      p_topic_id: toNumericOrNull(payload.topic_id),
      p_event_at: payload.event_at || new Date().toISOString(),
    });

    if (error) throw classifySupabaseError(error);
    return data || { status: "INSERTED" };
  }

  async _deliverVerifiedRepair(payload) {
    if (typeof this.options.submitRepairAuthority === "function") {
      const data = await this.options.submitRepairAuthority(payload);
      if (data?.status === "NOT_FOUND") {
        const depErr = new Error(
          "MISTAKE_NOT_YET_SYNCED: waiting for diagnosed mistake before applying verification"
        );
        depErr.code = "MISTAKE_NOT_YET_SYNCED";
        throw depErr;
      }
      return data || { status: "TRANSITIONED" };
    }

    const authorityRes = await this._postAuthority("/authority/verify-repair", payload);
    if (authorityRes) {
      if (authorityRes?.status === "NOT_FOUND") {
        const depErr = new Error(
          "MISTAKE_NOT_YET_SYNCED: waiting for diagnosed mistake before applying verification"
        );
        depErr.code = "MISTAKE_NOT_YET_SYNCED";
        throw depErr;
      }
      return authorityRes;
    }

    if (!this.supabase) {
      throw new Error("Supabase client unavailable");
    }

    const { data, error } = await this.supabase.rpc("apply_verified_mistake_transition", {
      p_topic_key: payload.topic_key,
      p_question_index: Number(payload.question_index ?? 0),
      p_transition_mode: payload.transition_mode,
      p_retest_submission_id: payload.retest_submission_id || null,
      p_verified_skill_id: payload.verified_skill_id,
      p_repair_question_id: payload.repair_question_id ? String(payload.repair_question_id) : null,
      p_retest_question_id: payload.retest_question_id ? String(payload.retest_question_id) : null,
      p_verification_result: payload.verification_result || null,
      p_original_submission_id: payload.original_submission_id || null,
      p_verified_at: payload.verified_at || new Date().toISOString(),
    });

    if (error) throw classifySupabaseError(error);

    // Condition D: If VERIFY_REPAIR arrives before UPSERT_DIAGNOSED (out-of-order delivery),
    // treat NOT_FOUND as a retryable dependency error so verification is NEVER dropped!
    if (data?.status === "NOT_FOUND") {
      const depErr = new Error("MISTAKE_NOT_YET_SYNCED: waiting for diagnosed mistake before applying verification");
      depErr.code = "MISTAKE_NOT_YET_SYNCED";
      depErr.permanent = false;
      throw depErr;
    }

    return data || { status: "TRANSITIONED" };
  }

  async _deliverProgress(userId, payload) {
    if (typeof this.options.submitMasteryAuthority === "function") {
      return await this.options.submitMasteryAuthority(payload);
    }

    const authorityRes = await this._postAuthority("/authority/reconcile-mastery", payload);
    if (authorityRes) return authorityRes;

    const row = {
      user_id: userId || payload.user_id,
      topic_key: payload.topic_key,
      topic_title: payload.topic_title || "",
      subject_id: payload.subject_id || null,
      chapter_key: payload.chapter_key || null,
      completed: Boolean(payload.completed),
      mastered: Boolean(payload.mastered),
      mastered_at: payload.mastered ? payload.mastered_at || new Date().toISOString() : null,
      score: payload.score ?? null,
      mastery_score: Number(payload.mastery_score ?? payload.score ?? 0),
      confidence_level: payload.confidence_level || "medium",
      last_studied_at: payload.last_studied_at || new Date().toISOString(),
      client_updated_at: payload.client_updated_at || new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };

    const numericTopicId = toNumericOrNull(payload.topic_id);
    if (numericTopicId !== null) row.topic_id = numericTopicId;

    const { error } = await this.supabase
      .from("progress")
      .upsert(row, { onConflict: "user_id,topic_key" });

    if (error) throw classifySupabaseError(error);
    return { status: "UPSERTED" };
  }

  async _deliverSpacedReview(userId, payload) {
    const row = {
      user_id: userId || payload.user_id,
      topic_key: payload.topic_key,
      topic_title: payload.topic_title || "",
      subject_id: payload.subject_id || null,
      chapter_key: payload.chapter_key || null,
      next_review_at: payload.next_review_at,
      interval_days: Number(payload.interval_days ?? 1),
      repetitions: Number(payload.repetitions ?? 0),
      ease_factor: Number(payload.ease_factor ?? 2.5),
      last_reviewed_at: payload.last_reviewed_at || new Date().toISOString(),
      client_updated_at: payload.client_updated_at || new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };

    const numericTopicId = toNumericOrNull(payload.topic_id);
    if (numericTopicId !== null) row.topic_id = numericTopicId;

    const { error } = await this.supabase
      .from("spaced_reviews")
      .upsert(row, { onConflict: "user_id,topic_key" });

    if (error) throw classifySupabaseError(error);
    return { status: "UPSERTED" };
  }

  async _deliverUserNote(userId, payload) {
    const row = {
      user_id: userId || payload.user_id,
      topic_key: payload.topic_key,
      topic_title: payload.topic_title || "",
      subject_id: payload.subject_id || null,
      chapter_key: payload.chapter_key || null,
      note_text: String(payload.note_text ?? ""),
      client_updated_at: payload.client_updated_at || new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };

    const numericTopicId = toNumericOrNull(payload.topic_id);
    if (numericTopicId !== null) row.topic_id = numericTopicId;

    const { error } = await this.supabase
      .from("user_notes")
      .upsert(row, { onConflict: "user_id,topic_key" });

    if (error) throw classifySupabaseError(error);
    return { status: "UPSERTED" };
  }

  async _deliverAchievement(userId, payload) {
    if (typeof this.options.submitAchievementAuthority === "function") {
      return await this.options.submitAchievementAuthority(payload);
    }

    const authorityRes = await this._postAuthority("/authority/achievements", payload);
    if (authorityRes) return authorityRes;

    const row = {
      user_id: userId || payload.user_id,
      achievement_name: String(payload.achievement_name || ""),
      unlocked_at: payload.unlocked_at || new Date().toISOString(),
    };

    const { error } = await this.supabase
      .from("achievements")
      .upsert(row, { onConflict: "user_id,achievement_name", ignoreDuplicates: true });

    if (error) throw classifySupabaseError(error);
    return { status: "UPSERTED" };
  }
}

export const supabaseOutboxTransport = new SupabaseOutboxTransport();
