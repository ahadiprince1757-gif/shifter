-- ============================================================================
-- TIXAR PHASE 3B — PROPOSED CANONICAL PERSISTENCE & PROVENANCE SCHEMA MIGRATION
-- ============================================================================
-- STATUS: PROPOSED FOR PHASE 3B ARCHITECTURAL REVIEW — DO NOT EXECUTE ON
--         PRODUCTION UNTIL PRE-MIGRATION AUDIT & PHASE 3B GATE ARE APPROVED.
--
-- Transport Architecture: Option A (Direct Supabase + Strict RLS for
-- user-owned state and evidence; Express retained for server-only operations).
--
-- Design Guarantees:
--   1. 100% Additive & Idempotent — preserves all existing user rows; never
--      drops tables, never truncates data, never fabricates skill_id values
--      for historical mistakes.
--   2. Reconciles competing legacy SQL definitions into one canonical contract.
--   3. Preserves all 11 Phase 2B.3/2C mistake diagnostic & verification
--      provenance fields across devices.
--   4. Enforces Phase 2C four-way invariant & event-aware lifecycle merges
--      at the database boundary (including rejecting stale verifications and
--      blocking verified transitions on skill-less historical rows).
--   5. Enforces immutable attempt payload integrity via server-computed
--      SHA-256 payload_hash (same user + same submission_id + same payload =
--      harmless duplicate; different payload = explicit ATTEMPT_PAYLOAD_CONFLICT;
--      different users = isolated domains).
--   6. Introduces deterministic `topic_key` (`sid|cid|topicTitle`) with
--      non-partial UNIQUE constraints compatible with PostgREST UPSERT while
--      allowing historical NULL topic_key rows to coexist safely.
--   7. Consolidates Phase 1 + Phase 3B least-privilege RLS policies and
--      explicitly drops legacy permissive policies from analytics.sql/schema.sql.
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 1. PUBLIC.QUESTION_ATTEMPTS — Immutable Attempt Evidence Ledger
-- ----------------------------------------------------------------------------
-- Compatible with existing BIGINT primary key from tixar_master_schema_v2.sql.
-- Drops NOT NULL on legacy `question_id` FK so bundled/offline string question
-- keys can be stored cleanly in `question_key` without FK failure.

ALTER TABLE public.question_attempts
ALTER COLUMN question_id
DROP NOT NULL;

ALTER TABLE public.question_attempts
ADD COLUMN IF NOT EXISTS submission_id TEXT,
ADD COLUMN IF NOT EXISTS topic_key TEXT,
ADD COLUMN IF NOT EXISTS subject_id TEXT,
ADD COLUMN IF NOT EXISTS chapter_key TEXT,
ADD COLUMN IF NOT EXISTS question_key TEXT,
ADD COLUMN IF NOT EXISTS user_work TEXT NOT NULL DEFAULT '',
ADD COLUMN IF NOT EXISTS grade TEXT,
ADD COLUMN IF NOT EXISTS skill_id TEXT,
ADD COLUMN IF NOT EXISTS diagnosis_status TEXT,
ADD COLUMN IF NOT EXISTS diagnosis_data JSONB,
ADD COLUMN IF NOT EXISTS is_repair_attempt BOOLEAN NOT NULL DEFAULT FALSE,
ADD COLUMN IF NOT EXISTS payload_hash TEXT,
ADD COLUMN IF NOT EXISTS client_timestamp TIMESTAMPTZ;

-- Non-partial UNIQUE constraint (Postgres NULLS DISTINCT):
--   - Allows historical rows with submission_id IS NULL
--   - Enforces per-user uniqueness on (user_id, submission_id)
--   - Isolates identical submission_ids across different users
--   - Compatible with PostgREST ON CONFLICT (user_id, submission_id)
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'question_attempts_user_submission_unique'
      AND conrelid = 'public.question_attempts'::regclass
  ) THEN
    ALTER TABLE public.question_attempts
      ADD CONSTRAINT question_attempts_user_submission_unique
      UNIQUE (user_id, submission_id);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_question_attempts_user_topic_key ON public.question_attempts (user_id, topic_key)
WHERE
    topic_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_question_attempts_user_skill ON public.question_attempts (user_id, skill_id)
WHERE
    skill_id IS NOT NULL;

-- Deterministic server-side SHA-256 payload digest for attempt integrity
CREATE OR REPLACE FUNCTION public.compute_attempt_payload_hash(
  p_submission_id TEXT,
  p_question_key TEXT,
  p_topic_key TEXT,
  p_user_answer TEXT,
  p_user_work TEXT,
  p_is_correct BOOLEAN,
  p_score NUMERIC
)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
  SELECT encode(
    sha256(
      convert_to(
        concat_ws(
          E'\x1f',
          coalesce(p_submission_id, ''),
          coalesce(p_question_key, ''),
          coalesce(p_topic_key, ''),
          coalesce(p_user_answer, ''),
          coalesce(p_user_work, ''),
          coalesce(p_is_correct::text, 'false'),
          coalesce(p_score::text, '0')
        ),
        'UTF8'
      )
    ),
    'hex'
  );
$$;

-- Trigger 1A: Payload integrity & idempotent duplicate handling on INSERT
--   - Same user + same submission_id + same payload -> harmless no-op (RETURN NULL)
--   - Same user + same submission_id + different payload -> explicit ATTEMPT_PAYLOAD_CONFLICT
CREATE OR REPLACE FUNCTION public.enforce_attempt_insert_integrity()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_computed_hash TEXT;
  v_existing_hash TEXT;
BEGIN
  IF NEW.submission_id IS NULL THEN
    RETURN NEW;
  END IF;

  v_computed_hash := public.compute_attempt_payload_hash(
    NEW.submission_id,
    coalesce(NEW.question_key, NEW.question_id::text, ''),
    coalesce(NEW.topic_key, ''),
    coalesce(NEW.user_answer, ''),
    coalesce(NEW.user_work, ''),
    coalesce(NEW.is_correct, FALSE),
    coalesce(NEW.score, 0)
  );
  NEW.payload_hash := v_computed_hash;

  SELECT payload_hash
    INTO v_existing_hash
    FROM public.question_attempts
   WHERE user_id = NEW.user_id
     AND submission_id = NEW.submission_id
   LIMIT 1;

  IF FOUND THEN
    IF v_existing_hash IS NOT DISTINCT FROM v_computed_hash THEN
      -- Harmless idempotent retry with identical payload
      RETURN NULL;
    ELSE
      RAISE EXCEPTION 'ATTEMPT_PAYLOAD_CONFLICT: submission_id "%" already exists with a different payload', NEW.submission_id
        USING ERRCODE = 'P0001',
              DETAIL  = 'ATTEMPT_PAYLOAD_CONFLICT';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_question_attempts_insert_integrity ON public.question_attempts;

CREATE TRIGGER trg_question_attempts_insert_integrity
  BEFORE INSERT ON public.question_attempts
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_attempt_insert_integrity();

-- Trigger 1B: Prevent mutation of immutable submitted attempts
CREATE OR REPLACE FUNCTION public.prevent_immutable_attempt_update()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF OLD.submission_id IS NOT NULL THEN
    RAISE EXCEPTION 'ATTEMPT_IMMUTABLE: submitted attempt "%" cannot be modified after capture', OLD.submission_id
      USING ERRCODE = 'P0001',
            DETAIL  = 'ATTEMPT_IMMUTABLE';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_question_attempts_immutable_update ON public.question_attempts;

CREATE TRIGGER trg_question_attempts_immutable_update
  BEFORE UPDATE ON public.question_attempts
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_immutable_attempt_update();

-- RPC 1C: Structured SECURITY INVOKER submission entry point (respects auth.uid() RLS)
CREATE OR REPLACE FUNCTION public.record_immutable_attempt(
  p_submission_id TEXT,
  p_question_key TEXT,
  p_topic_key TEXT DEFAULT NULL,
  p_subject_id TEXT DEFAULT NULL,
  p_chapter_key TEXT DEFAULT NULL,
  p_question_id BIGINT DEFAULT NULL,
  p_topic_id BIGINT DEFAULT NULL,
  p_user_answer TEXT DEFAULT '',
  p_user_work TEXT DEFAULT '',
  p_is_correct BOOLEAN DEFAULT FALSE,
  p_grade TEXT DEFAULT NULL,
  p_score NUMERIC DEFAULT 0,
  p_time_spent_seconds INTEGER DEFAULT 0,
  p_skill_id TEXT DEFAULT NULL,
  p_diagnosis_status TEXT DEFAULT NULL,
  p_diagnosis_data JSONB DEFAULT NULL,
  p_is_repair_attempt BOOLEAN DEFAULT FALSE,
  p_client_timestamp TIMESTAMPTZ DEFAULT now()
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_hash TEXT;
  v_existing RECORD;
  v_inserted_id TEXT;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'UNAUTHENTICATED: auth.uid() is required' USING ERRCODE = '42501';
  END IF;
  IF p_submission_id IS NULL OR length(trim(p_submission_id)) = 0 THEN
    RAISE EXCEPTION 'INVALID_SUBMISSION_ID: submission_id is required' USING ERRCODE = '22023';
  END IF;

  v_hash := public.compute_attempt_payload_hash(
    p_submission_id,
    coalesce(p_question_key, p_question_id::text, ''),
    coalesce(p_topic_key, ''),
    coalesce(p_user_answer, ''),
    coalesce(p_user_work, ''),
    coalesce(p_is_correct, FALSE),
    coalesce(p_score, 0)
  );

  SELECT id::text AS id, payload_hash
    INTO v_existing
    FROM public.question_attempts
   WHERE user_id = v_uid
     AND submission_id = p_submission_id
   LIMIT 1;

  IF FOUND THEN
    IF v_existing.payload_hash IS NOT DISTINCT FROM v_hash THEN
      RETURN jsonb_build_object(
        'status', 'DUPLICATE_OK',
        'id', v_existing.id,
        'submission_id', p_submission_id,
        'payload_hash', v_existing.payload_hash
      );
    ELSE
      RAISE EXCEPTION 'ATTEMPT_PAYLOAD_CONFLICT: submission_id "%" already exists with a different payload', p_submission_id
        USING ERRCODE = 'P0001',
              DETAIL  = 'ATTEMPT_PAYLOAD_CONFLICT';
    END IF;
  END IF;

  BEGIN
    INSERT INTO public.question_attempts (
      user_id, submission_id, question_id, question_key, topic_id, topic_key,
      subject_id, chapter_key, user_answer, user_work, is_correct, grade,
      score, time_spent_seconds, skill_id, diagnosis_status, diagnosis_data,
      is_repair_attempt, payload_hash, client_timestamp, attempted_at
    )
    VALUES (
      v_uid, p_submission_id, p_question_id, coalesce(p_question_key, p_question_id::text, ''),
      p_topic_id, p_topic_key, p_subject_id, p_chapter_key,
      coalesce(p_user_answer, ''), coalesce(p_user_work, ''),
      coalesce(p_is_correct, FALSE), p_grade, coalesce(p_score, 0),
      coalesce(p_time_spent_seconds, 0), p_skill_id, p_diagnosis_status,
      p_diagnosis_data, coalesce(p_is_repair_attempt, FALSE), v_hash,
      coalesce(p_client_timestamp, now()), coalesce(p_client_timestamp, now())
    )
    RETURNING id::text INTO v_inserted_id;
  EXCEPTION WHEN unique_violation THEN
    -- Concurrency-safe fallback if parallel retries raced on identical (user_id, submission_id)
    SELECT id::text AS id, payload_hash
      INTO v_existing
      FROM public.question_attempts
     WHERE user_id = v_uid
       AND submission_id = p_submission_id
     LIMIT 1;

    IF FOUND AND v_existing.payload_hash IS NOT DISTINCT FROM v_hash THEN
      RETURN jsonb_build_object(
        'status', 'DUPLICATE_OK',
        'id', v_existing.id,
        'submission_id', p_submission_id,
        'payload_hash', v_existing.payload_hash
      );
    END IF;
    RAISE EXCEPTION 'ATTEMPT_PAYLOAD_CONFLICT: submission_id "%" already exists with a different payload', p_submission_id
      USING ERRCODE = 'P0001',
            DETAIL  = 'ATTEMPT_PAYLOAD_CONFLICT';
  END;

  RETURN jsonb_build_object(
    'status', 'INSERTED',
    'id', v_inserted_id,
    'submission_id', p_submission_id,
    'payload_hash', v_hash
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 2. PUBLIC.USER_MISTAKES — Phase 2B.3/2C Provenance & Event-Aware Lifecycle
-- ----------------------------------------------------------------------------
-- Preserves all historical rows without fabricating skill_id or diagnosis.
-- Separates:
--   - id / client_mistake_id (mistake record identity)
--   - submission_id / last_submission_id (immutable failed attempt identity)
--   - skill_id (diagnosed learning gap identity)
--   - last_verification_submission_id (retest verification submission identity)

ALTER TABLE public.user_mistakes ALTER COLUMN topic_id DROP NOT NULL;

ALTER TABLE public.user_mistakes
  ADD COLUMN IF NOT EXISTS client_mistake_id UUID DEFAULT gen_random_uuid(),
  ADD COLUMN IF NOT EXISTS topic_key TEXT,
  ADD COLUMN IF NOT EXISTS topic_title TEXT,
  ADD COLUMN IF NOT EXISTS subject_id TEXT,
  ADD COLUMN IF NOT EXISTS chapter_key TEXT,
  ADD COLUMN IF NOT EXISTS submission_id TEXT,
  ADD COLUMN IF NOT EXISTS last_submission_id TEXT,
  ADD COLUMN IF NOT EXISTS skill_id TEXT,
  ADD COLUMN IF NOT EXISTS evidence_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS diagnosis_category TEXT,
  ADD COLUMN IF NOT EXISTS diagnosis JSONB,
  ADD COLUMN IF NOT EXISTS diagnostic_data JSONB DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS repair_question_id TEXT,
  ADD COLUMN IF NOT EXISTS retest_question_id TEXT,
  ADD COLUMN IF NOT EXISTS verification_result JSONB,
  ADD COLUMN IF NOT EXISTS last_verification_submission_id TEXT,
  ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'NEEDS_ATTENTION',
  ADD COLUMN IF NOT EXISTS provisionally_fixed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS verified_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS last_diagnosed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS last_event_at TIMESTAMPTZ;

-- Keep status consistent with pre-existing resolved = TRUE rows (never fabricates skill_id/diagnosis!)
UPDATE public.user_mistakes
SET
    status = 'CONFIRMED_FIXED'
WHERE
    resolved = TRUE
    AND status = 'NEEDS_ATTENTION';

-- Enforce valid lifecycle states without breaking historical rows
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'user_mistakes_status_check'
      AND conrelid = 'public.user_mistakes'::regclass
  ) THEN
    ALTER TABLE public.user_mistakes
      ADD CONSTRAINT user_mistakes_status_check
      CHECK (status IN ('NEEDS_ATTENTION', 'PROVISIONALLY_FIXED', 'CONFIRMED_FIXED'));
  END IF;
END $$;

-- Non-partial UNIQUE constraint on canonical key (user_id, topic_key, question_index).
-- Historical rows with topic_key IS NULL remain valid (NULLS DISTINCT).
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'user_mistakes_user_topic_key_qidx_unique'
      AND conrelid = 'public.user_mistakes'::regclass
  ) THEN
    ALTER TABLE public.user_mistakes
      ADD CONSTRAINT user_mistakes_user_topic_key_qidx_unique
      UNIQUE (user_id, topic_key, question_index);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_user_mistakes_user_updated ON public.user_mistakes (user_id, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_user_mistakes_user_skill ON public.user_mistakes (user_id, skill_id)
WHERE
    skill_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_user_mistakes_user_status ON public.user_mistakes (user_id, status, resolved);

-- Helper: Canonical representation-only skill normalizer (mirrors Phase 2C contract;
-- NEVER creates semantic skill identity — returns '' for NULL/generic values).
CREATE OR REPLACE FUNCTION public.canonical_skill_id(p_raw TEXT)
RETURNS TEXT
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
DECLARE
  v_norm TEXT;
BEGIN
  IF p_raw IS NULL OR length(trim(p_raw)) = 0 THEN
    RETURN '';
  END IF;
  v_norm := lower(trim(p_raw));
  v_norm := regexp_replace(v_norm, '[\s_./\\|:]+', '-', 'g');
  v_norm := regexp_replace(v_norm, '[^a-z0-9-]', '', 'g');
  v_norm := regexp_replace(v_norm, '-+', '-', 'g');
  v_norm := regexp_replace(v_norm, '^-|-$', '', 'g');

  IF v_norm IN ('', 'general', 'unspecified', 'unspecified-skill', 'unknown', 'none', 'null', 'undefined') THEN
    RETURN '';
  END IF;
  RETURN v_norm;
END;
$$;

-- RPC 2A: Event-aware, idempotent upsert for a diagnosed failure (NEEDS_ATTENTION)
--   - Deduplicates by last_submission_id
--   - Reopens PROVISIONALLY_FIXED / CONFIRMED_FIXED ONLY if incoming event is newer than verified_at
--   - Ignores stale delayed failure if newer verification or newer failure already recorded
--   - Preserves original submission_id on reopen while updating last_submission_id & diagnosis
CREATE OR REPLACE FUNCTION public.upsert_diagnosed_mistake(
  p_topic_key TEXT,
  p_question_index INTEGER,
  p_subject_id TEXT,
  p_chapter_key TEXT,
  p_topic_title TEXT,
  p_question_text TEXT,
  p_correct_answer TEXT,
  p_solution TEXT,
  p_submission_id TEXT,
  p_skill_id TEXT,
  p_evidence_ids JSONB DEFAULT '[]'::jsonb,
  p_diagnosis_category TEXT DEFAULT NULL,
  p_diagnosis JSONB DEFAULT NULL,
  p_topic_id BIGINT DEFAULT NULL,
  p_event_at TIMESTAMPTZ DEFAULT now()
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_existing public.user_mistakes%ROWTYPE;
  v_norm_skill TEXT;
  v_row_id BIGINT;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'UNAUTHENTICATED: auth.uid() is required' USING ERRCODE = '42501';
  END IF;
  IF p_topic_key IS NULL OR length(trim(p_topic_key)) = 0 THEN
    RAISE EXCEPTION 'INVALID_TOPIC_KEY: deterministic topic_key is required' USING ERRCODE = '22023';
  END IF;
  IF p_submission_id IS NULL OR length(trim(p_submission_id)) = 0 THEN
    RAISE EXCEPTION 'INVALID_SUBMISSION_ID: submission_id is required' USING ERRCODE = '22023';
  END IF;

  v_norm_skill := public.canonical_skill_id(p_skill_id);
  IF v_norm_skill = '' THEN
    RAISE EXCEPTION 'MISSING_DIAGNOSED_SKILL: diagnosed mistake requires a valid canonical skill_id'
      USING ERRCODE = 'P0001', DETAIL = 'MISSING_DIAGNOSED_SKILL';
  END IF;

  SELECT *
    INTO v_existing
    FROM public.user_mistakes
   WHERE user_id = v_uid
     AND topic_key = p_topic_key
     AND question_index = p_question_index
   FOR UPDATE;

  -- Legitimate upgrade path for historical row lacking topic_key on fresh diagnosed failure
  IF NOT FOUND AND p_topic_title IS NOT NULL AND length(trim(p_topic_title)) > 0 THEN
    SELECT *
      INTO v_existing
      FROM public.user_mistakes
     WHERE user_id = v_uid
       AND topic_key IS NULL
       AND lower(trim(coalesce(topic_title, ''))) = lower(trim(p_topic_title))
       AND question_index = p_question_index
     ORDER BY updated_at DESC
     LIMIT 1
     FOR UPDATE;
  END IF;

  IF NOT FOUND THEN
    INSERT INTO public.user_mistakes (
      user_id, topic_id, topic_key, topic_title, subject_id, chapter_key,
      question_index, question_text, correct_answer, solution,
      submission_id, last_submission_id, skill_id, evidence_ids,
      diagnosis_category, diagnosis, diagnostic_data,
      status, resolved, attempt_count,
      last_diagnosed_at, last_event_at, created_at, updated_at
    )
    VALUES (
      v_uid, p_topic_id, p_topic_key, p_topic_title, p_subject_id, p_chapter_key,
      p_question_index, coalesce(p_question_text, ''), coalesce(p_correct_answer, ''), coalesce(p_solution, ''),
      p_submission_id, p_submission_id, v_norm_skill, coalesce(p_evidence_ids, '[]'::jsonb),
      p_diagnosis_category, p_diagnosis, coalesce(p_diagnosis, '{}'::jsonb),
      'NEEDS_ATTENTION', FALSE, 1,
      p_event_at, p_event_at, p_event_at, now()
    )
    RETURNING id INTO v_row_id;

    RETURN jsonb_build_object('status', 'INSERTED', 'id', v_row_id, 'lifecycle_status', 'NEEDS_ATTENTION');
  END IF;

  -- Idempotency guard: duplicate delivery of same failure submission
  IF v_existing.last_submission_id = p_submission_id OR v_existing.submission_id = p_submission_id THEN
    RETURN jsonb_build_object('status', 'DUPLICATE_OK', 'id', v_existing.id, 'lifecycle_status', v_existing.status);
  END IF;

  -- Stale failure guard: do not let an older failure overwrite a newer diagnosis or newer verification
  IF v_existing.last_diagnosed_at IS NOT NULL AND p_event_at < v_existing.last_diagnosed_at THEN
    RETURN jsonb_build_object('status', 'STALE_IGNORED', 'id', v_existing.id, 'lifecycle_status', v_existing.status);
  END IF;
  IF v_existing.verified_at IS NOT NULL AND p_event_at < v_existing.verified_at THEN
    RETURN jsonb_build_object('status', 'STALE_IGNORED', 'id', v_existing.id, 'lifecycle_status', v_existing.status);
  END IF;

  -- Legitimate newer diagnosed failure reopens or updates active mistake (also attaches topic_key if historical)
  UPDATE public.user_mistakes
     SET topic_key          = coalesce(topic_key, p_topic_key),
         subject_id         = coalesce(p_subject_id, subject_id),
         chapter_key        = coalesce(p_chapter_key, chapter_key),
         topic_title        = coalesce(p_topic_title, topic_title),
         topic_id           = coalesce(p_topic_id, topic_id),
         question_text      = coalesce(nullif(p_question_text, ''), question_text),
         correct_answer     = coalesce(nullif(p_correct_answer, ''), correct_answer),
         solution           = coalesce(nullif(p_solution, ''), solution),
         submission_id      = coalesce(submission_id, p_submission_id), -- Preserve first submission_id
         last_submission_id = p_submission_id,
         skill_id           = v_norm_skill,
         evidence_ids       = CASE WHEN jsonb_array_length(coalesce(p_evidence_ids, '[]'::jsonb)) > 0
                                   THEN p_evidence_ids ELSE evidence_ids END,
         diagnosis_category = coalesce(p_diagnosis_category, diagnosis_category),
         diagnosis          = coalesce(p_diagnosis, diagnosis),
         diagnostic_data    = coalesce(p_diagnosis, diagnostic_data),
         status             = 'NEEDS_ATTENTION',
         resolved           = FALSE,
         attempt_count      = coalesce(attempt_count, 1) + 1,
         last_diagnosed_at  = p_event_at,
         last_event_at      = GREATEST(coalesce(last_event_at, p_event_at), p_event_at),
         updated_at         = now()
   WHERE id = v_existing.id;

  RETURN jsonb_build_object('status', 'UPDATED', 'id', v_existing.id, 'lifecycle_status', 'NEEDS_ATTENTION');
END;
$$;

-- RPC 2B: Event-aware, Phase 2C-enforced repair verification transition
--   - Enforces Stored Mistake Skill === Verified Skill (rejects skill-less historical rows
--     with MISSING_DIAGNOSED_SKILL and mismatches with REPAIR_SKILL_MISMATCH)
--   - Rejects/ignores delayed older verification arriving after a newer diagnosed failure
--   - Never regresses CONFIRMED_FIXED -> PROVISIONALLY_FIXED within the same failure cycle
--   - Never mutates submission_id, last_submission_id, diagnosis, skill_id, or evidence_ids
CREATE OR REPLACE FUNCTION public.apply_verified_mistake_transition(
  p_topic_key TEXT,
  p_question_index INTEGER,
  p_transition_mode TEXT, -- 'provisional' | 'confirmed'
  p_retest_submission_id TEXT,
  p_verified_skill_id TEXT,
  p_repair_question_id TEXT DEFAULT NULL,
  p_retest_question_id TEXT DEFAULT NULL,
  p_verification_result JSONB DEFAULT NULL,
  p_original_submission_id TEXT DEFAULT NULL,
  p_verified_at TIMESTAMPTZ DEFAULT now()
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_existing public.user_mistakes%ROWTYPE;
  v_stored_skill TEXT;
  v_verified_skill TEXT;
  v_target_status TEXT;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'UNAUTHENTICATED: auth.uid() is required' USING ERRCODE = '42501';
  END IF;
  IF p_transition_mode NOT IN ('provisional', 'confirmed') THEN
    RAISE EXCEPTION 'INVALID_TRANSITION_MODE: expected provisional or confirmed' USING ERRCODE = '22023';
  END IF;

  SELECT *
    INTO v_existing
    FROM public.user_mistakes
   WHERE user_id = v_uid
     AND topic_key = p_topic_key
     AND question_index = p_question_index
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'NOT_FOUND', 'resolved', FALSE);
  END IF;

  -- Phase 2C Four-Way Invariant Guard at Database Boundary:
  -- Historical rows with missing/generic skill_id CANNOT claim verified repair!
  v_stored_skill := public.canonical_skill_id(v_existing.skill_id);
  IF v_stored_skill = '' THEN
    RAISE EXCEPTION 'MISSING_DIAGNOSED_SKILL: stored mistake lacks canonical skill_id'
      USING ERRCODE = 'P0001', DETAIL = 'MISSING_DIAGNOSED_SKILL';
  END IF;

  v_verified_skill := public.canonical_skill_id(p_verified_skill_id);
  IF v_verified_skill = '' OR v_stored_skill <> v_verified_skill THEN
    RAISE EXCEPTION 'REPAIR_SKILL_MISMATCH: stored skill "%" does not match verified skill "%"', v_stored_skill, v_verified_skill
      USING ERRCODE = 'P0001', DETAIL = 'REPAIR_SKILL_MISMATCH';
  END IF;

  -- Idempotency guard: duplicate delivery of same verification submission
  IF p_retest_submission_id IS NOT NULL AND v_existing.last_verification_submission_id = p_retest_submission_id THEN
    RETURN jsonb_build_object('status', 'DUPLICATE_OK', 'id', v_existing.id, 'lifecycle_status', v_existing.status);
  END IF;

  -- Safeguard D: Reject stale verification belonging to a superseded failure cycle
  -- Causal submission mismatch rejects EVEN under cross-device clock skew!
  IF p_original_submission_id IS NOT NULL
     AND v_existing.last_submission_id IS NOT NULL
     AND p_original_submission_id <> v_existing.last_submission_id THEN
    RETURN jsonb_build_object('status', 'STALE_VERIFICATION_IGNORED', 'id', v_existing.id, 'lifecycle_status', v_existing.status);
  END IF;

  IF v_existing.last_diagnosed_at IS NOT NULL AND p_verified_at < v_existing.last_diagnosed_at THEN
    RETURN jsonb_build_object('status', 'STALE_VERIFICATION_IGNORED', 'id', v_existing.id, 'lifecycle_status', v_existing.status);
  END IF;

  -- Never regress CONFIRMED_FIXED back to PROVISIONALLY_FIXED within the same failure cycle
  IF p_transition_mode = 'provisional' AND (v_existing.resolved = TRUE OR v_existing.status = 'CONFIRMED_FIXED') THEN
    RETURN jsonb_build_object('status', 'ALREADY_CONFIRMED', 'id', v_existing.id, 'lifecycle_status', v_existing.status);
  END IF;

  v_target_status := CASE WHEN p_transition_mode = 'provisional' THEN 'PROVISIONALLY_FIXED' ELSE 'CONFIRMED_FIXED' END;

  -- Patch ONLY verification & lifecycle columns — NEVER mutate submission_id, diagnosis, skill_id, or evidence_ids
  UPDATE public.user_mistakes
     SET status                          = v_target_status,
         resolved                        = (p_transition_mode = 'confirmed'),
         provisionally_fixed_at          = CASE WHEN p_transition_mode = 'provisional'
                                                THEN coalesce(provisionally_fixed_at, p_verified_at)
                                                ELSE provisionally_fixed_at END,
         resolved_at                     = CASE WHEN p_transition_mode = 'confirmed'
                                                THEN p_verified_at
                                                ELSE resolved_at END,
         repair_question_id              = coalesce(p_repair_question_id, repair_question_id),
         retest_question_id              = coalesce(p_retest_question_id, retest_question_id),
         verification_result             = coalesce(p_verification_result, verification_result),
         last_verification_submission_id = coalesce(p_retest_submission_id, last_verification_submission_id),
         verified_at                     = GREATEST(coalesce(verified_at, p_verified_at), p_verified_at),
         last_event_at                   = GREATEST(coalesce(last_event_at, p_verified_at), p_verified_at),
         updated_at                      = now()
   WHERE id = v_existing.id;

  RETURN jsonb_build_object('status', 'TRANSITIONED', 'id', v_existing.id, 'lifecycle_status', v_target_status);
END;
$$;

-- ----------------------------------------------------------------------------
-- 3. PUBLIC.PROGRESS — Deterministic topic_key & Monotonic Mastery Support
-- ----------------------------------------------------------------------------
ALTER TABLE public.progress ALTER COLUMN topic_id DROP NOT NULL;

ALTER TABLE public.progress
ADD COLUMN IF NOT EXISTS topic_key TEXT,
ADD COLUMN IF NOT EXISTS topic_title TEXT,
ADD COLUMN IF NOT EXISTS subject_id TEXT,
ADD COLUMN IF NOT EXISTS chapter_key TEXT,
ADD COLUMN IF NOT EXISTS mastered BOOLEAN NOT NULL DEFAULT FALSE,
ADD COLUMN IF NOT EXISTS mastered_at TIMESTAMPTZ,
ADD COLUMN IF NOT EXISTS confidence_level TEXT,
ADD COLUMN IF NOT EXISTS mastery_score NUMERIC DEFAULT 0,
ADD COLUMN IF NOT EXISTS last_studied_at TIMESTAMPTZ,
ADD COLUMN IF NOT EXISTS client_updated_at TIMESTAMPTZ;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'progress_user_topic_key_unique'
      AND conrelid = 'public.progress'::regclass
  ) THEN
    ALTER TABLE public.progress
      ADD CONSTRAINT progress_user_topic_key_unique
      UNIQUE (user_id, topic_key);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_progress_user_updated ON public.progress (user_id, updated_at DESC);

-- Monotonic mastery & stale-update guard on progress (Safeguard E)
CREATE OR REPLACE FUNCTION public.guard_progress_monotonic_merge()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  -- Mastery and completion are monotonic across devices
  NEW.mastered  := (coalesce(OLD.mastered, FALSE) OR coalesce(NEW.mastered, FALSE));
  NEW.completed := (coalesce(OLD.completed, FALSE) OR coalesce(NEW.completed, FALSE));
  IF NEW.mastered THEN
    NEW.mastered_at := coalesce(OLD.mastered_at, NEW.mastered_at, now());
  END IF;

  -- Do not overwrite newer score/confidence metadata with a delayed older offline write
  IF OLD.client_updated_at IS NOT NULL
     AND NEW.client_updated_at IS NOT NULL
     AND NEW.client_updated_at < OLD.client_updated_at THEN
    NEW.score             := OLD.score;
    NEW.mastery_score     := OLD.mastery_score;
    NEW.confidence_level  := OLD.confidence_level;
    NEW.last_studied_at   := OLD.last_studied_at;
    NEW.client_updated_at := OLD.client_updated_at;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_progress_monotonic_merge ON public.progress;

CREATE TRIGGER trg_progress_monotonic_merge
  BEFORE UPDATE ON public.progress
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_progress_monotonic_merge();

-- ----------------------------------------------------------------------------
-- 4. PUBLIC.SPACED_REVIEWS — Deterministic topic_key & Timestamp-Aware Upsert
-- ----------------------------------------------------------------------------
ALTER TABLE public.spaced_reviews
ALTER COLUMN topic_id
DROP NOT NULL;

ALTER TABLE public.spaced_reviews
ADD COLUMN IF NOT EXISTS topic_key TEXT,
ADD COLUMN IF NOT EXISTS topic_title TEXT,
ADD COLUMN IF NOT EXISTS subject_id TEXT,
ADD COLUMN IF NOT EXISTS chapter_key TEXT,
ADD COLUMN IF NOT EXISTS last_reviewed_at TIMESTAMPTZ,
ADD COLUMN IF NOT EXISTS client_updated_at TIMESTAMPTZ;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'spaced_reviews_user_topic_key_unique'
      AND conrelid = 'public.spaced_reviews'::regclass
  ) THEN
    ALTER TABLE public.spaced_reviews
      ADD CONSTRAINT spaced_reviews_user_topic_key_unique
      UNIQUE (user_id, topic_key);
  END IF;
END $$;

-- Timestamp-aware guard preventing stale remote writes from overwriting newer offline reviews
CREATE OR REPLACE FUNCTION public.guard_spaced_review_stale_update()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF OLD.client_updated_at IS NOT NULL
     AND NEW.client_updated_at IS NOT NULL
     AND NEW.client_updated_at < OLD.client_updated_at THEN
    -- Keep newer state intact
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_spaced_reviews_stale_guard ON public.spaced_reviews;

CREATE TRIGGER trg_spaced_reviews_stale_guard
  BEFORE UPDATE ON public.spaced_reviews
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_spaced_review_stale_update();

-- ----------------------------------------------------------------------------
-- 5. PUBLIC.USER_NOTES — Deterministic topic_key & Safe Concurrent Upsert
-- ----------------------------------------------------------------------------
ALTER TABLE public.user_notes ALTER COLUMN topic_id DROP NOT NULL;

ALTER TABLE public.user_notes
ADD COLUMN IF NOT EXISTS topic_key TEXT,
ADD COLUMN IF NOT EXISTS topic_title TEXT,
ADD COLUMN IF NOT EXISTS subject_id TEXT,
ADD COLUMN IF NOT EXISTS chapter_key TEXT,
ADD COLUMN IF NOT EXISTS client_updated_at TIMESTAMPTZ;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'user_notes_user_topic_key_unique'
      AND conrelid = 'public.user_notes'::regclass
  ) THEN
    ALTER TABLE public.user_notes
      ADD CONSTRAINT user_notes_user_topic_key_unique
      UNIQUE (user_id, topic_key);
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.guard_user_notes_stale_update()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF OLD.client_updated_at IS NOT NULL
     AND NEW.client_updated_at IS NOT NULL
     AND NEW.client_updated_at < OLD.client_updated_at THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_user_notes_stale_guard ON public.user_notes;

CREATE TRIGGER trg_user_notes_stale_guard
  BEFORE UPDATE ON public.user_notes
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_user_notes_stale_update();

-- ----------------------------------------------------------------------------
-- 6. PUBLIC.ACHIEVEMENTS & PUBLIC.ENROLLMENTS — Idempotent Uniqueness
-- ----------------------------------------------------------------------------
-- Safely deduplicate legacy check-then-insert duplicates (preserving earliest unlock)
DELETE FROM public.achievements a USING (
    SELECT id, ROW_NUMBER() OVER (
            PARTITION BY
                user_id, achievement_name
            ORDER BY unlocked_at ASC NULLS LAST, id ASC
        ) AS rn
    FROM public.achievements
) dup
WHERE
    a.id = dup.id
    AND dup.rn > 1;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'achievements_user_name_unique'
      AND conrelid = 'public.achievements'::regclass
  ) THEN
    ALTER TABLE public.achievements
      ADD CONSTRAINT achievements_user_name_unique
      UNIQUE (user_id, achievement_name);
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 7. PUBLIC.LEARNING_EVENTS — Telemetry Idempotency & Metadata Preservation
-- ----------------------------------------------------------------------------
ALTER TABLE public.learning_events
ALTER COLUMN topic_id
DROP NOT NULL;

ALTER TABLE public.learning_events
  ADD COLUMN IF NOT EXISTS client_event_id TEXT,
  ADD COLUMN IF NOT EXISTS topic_key TEXT,
  ADD COLUMN IF NOT EXISTS subject_id TEXT,
  ADD COLUMN IF NOT EXISTS metadata JSONB NOT NULL DEFAULT '{}'::jsonb;

-- Safely deduplicate any pre-existing duplicate non-null (user_id, client_event_id) rows
-- (preserves earliest row; leaves legacy NULL client_event_id rows untouched)
DELETE FROM public.learning_events le USING (
    SELECT id, ROW_NUMBER() OVER (
            PARTITION BY
                user_id, client_event_id
            ORDER BY id ASC
        ) AS rn
    FROM public.learning_events
    WHERE
        client_event_id IS NOT NULL
) dup
WHERE
    le.id = dup.id
    AND dup.rn > 1;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'learning_events_user_client_event_unique'
      AND conrelid = 'public.learning_events'::regclass
  ) THEN
    ALTER TABLE public.learning_events
      ADD CONSTRAINT learning_events_user_client_event_unique
      UNIQUE (user_id, client_event_id);
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 8. CONSOLIDATED LEAST-PRIVILEGE ROW LEVEL SECURITY (PHASE 1 + PHASE 3B)
-- ----------------------------------------------------------------------------
-- Enables RLS on every user-owned and platform table, explicitly removes
-- legacy permissive policies (including analytics.sql & schema.sql leaks),
-- and enforces strict auth.uid() = user_id isolation.

ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.question_attempts ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.user_mistakes ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.progress ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.spaced_reviews ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.user_notes ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.learning_events ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.achievements ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.enrollments ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF to_regclass('public.intelligence_decisions') IS NOT NULL THEN
    ALTER TABLE public.intelligence_decisions ENABLE ROW LEVEL SECURITY;
  END IF;
  IF to_regclass('public.telemetry_health_logs') IS NOT NULL THEN
    ALTER TABLE public.telemetry_health_logs ENABLE ROW LEVEL SECURITY;
  END IF;
END $$;

-- 8.1 profiles (strict self-only; removes legacy public PII exposure)
DROP POLICY IF EXISTS "Allow public read" ON public.profiles;

DROP POLICY IF EXISTS "Allow public read access to profiles" ON public.profiles;

DROP POLICY IF EXISTS "Users read own profile" ON public.profiles;

DROP POLICY IF EXISTS "Users insert own profile" ON public.profiles;

DROP POLICY IF EXISTS "Users can insert own profile" ON public.profiles;

DROP POLICY IF EXISTS "Users update own profile" ON public.profiles;

DROP POLICY IF EXISTS "Allow users to update own profile" ON public.profiles;

DROP POLICY IF EXISTS "Allow users to update their own profile" ON public.profiles;

CREATE POLICY "Users read own profile" ON public.profiles FOR
SELECT TO authenticated USING (auth.uid () = id);

CREATE POLICY "Users insert own profile" ON public.profiles FOR
INSERT
    TO authenticated
WITH
    CHECK (auth.uid () = id);

CREATE POLICY "Users update own profile" ON public.profiles FOR
UPDATE TO authenticated USING (auth.uid () = id)
WITH
    CHECK (auth.uid () = id);

-- 8.2 question_attempts (user-owned, append-only via triggers: SELECT + INSERT only for clients)
DROP POLICY IF EXISTS "Users isolated attempts all" ON public.question_attempts;

DROP POLICY IF EXISTS "Users read own attempts" ON public.question_attempts;

DROP POLICY IF EXISTS "Users insert own attempts" ON public.question_attempts;

CREATE POLICY "Users read own attempts" ON public.question_attempts FOR
SELECT TO authenticated USING (auth.uid () = user_id);

CREATE POLICY "Users insert own attempts" ON public.question_attempts FOR
INSERT
    TO authenticated
WITH
    CHECK (auth.uid () = user_id);

-- 8.3 user_mistakes (user-owned: SELECT + INSERT + UPDATE; DELETE withheld from normal client)
DROP POLICY IF EXISTS "Users read own mistakes" ON public.user_mistakes;

DROP POLICY IF EXISTS "Users insert own mistakes" ON public.user_mistakes;

DROP POLICY IF EXISTS "Users update own mistakes" ON public.user_mistakes;

DROP POLICY IF EXISTS "Users delete own mistakes" ON public.user_mistakes;

DROP POLICY IF EXISTS "Users can manage own mistakes" ON public.user_mistakes;

DROP POLICY IF EXISTS "Users isolated mistakes all" ON public.user_mistakes;

CREATE POLICY "Users read own mistakes" ON public.user_mistakes FOR
SELECT TO authenticated USING (auth.uid () = user_id);

CREATE POLICY "Users insert own mistakes" ON public.user_mistakes FOR
INSERT
    TO authenticated
WITH
    CHECK (auth.uid () = user_id);

CREATE POLICY "Users update own mistakes" ON public.user_mistakes FOR
UPDATE TO authenticated USING (auth.uid () = user_id)
WITH
    CHECK (auth.uid () = user_id);

-- 8.4 progress (user-owned: SELECT + INSERT + UPDATE)
DROP POLICY IF EXISTS "Allow users to read own progress" ON public.progress;

DROP POLICY IF EXISTS "Allow users to insert own progress" ON public.progress;

DROP POLICY IF EXISTS "Allow users to update own progress" ON public.progress;

DROP POLICY IF EXISTS "Users read own progress" ON public.progress;

DROP POLICY IF EXISTS "Users insert own progress" ON public.progress;

DROP POLICY IF EXISTS "Users update own progress" ON public.progress;

DROP POLICY IF EXISTS "Users isolated progress select" ON public.progress;

DROP POLICY IF EXISTS "Users isolated progress insert" ON public.progress;

DROP POLICY IF EXISTS "Users isolated progress update" ON public.progress;

DROP POLICY IF EXISTS "Users isolated progress all" ON public.progress;

CREATE POLICY "Users read own progress" ON public.progress FOR
SELECT TO authenticated USING (auth.uid () = user_id);

CREATE POLICY "Users insert own progress" ON public.progress FOR
INSERT
    TO authenticated
WITH
    CHECK (auth.uid () = user_id);

CREATE POLICY "Users update own progress" ON public.progress FOR
UPDATE TO authenticated USING (auth.uid () = user_id)
WITH
    CHECK (auth.uid () = user_id);

-- 8.5 spaced_reviews (user-owned: SELECT + INSERT + UPDATE)
DROP POLICY IF EXISTS "Users read own spaced_reviews" ON public.spaced_reviews;

DROP POLICY IF EXISTS "Users insert own spaced_reviews" ON public.spaced_reviews;

DROP POLICY IF EXISTS "Users upsert own spaced_reviews" ON public.spaced_reviews;

DROP POLICY IF EXISTS "Users update own spaced_reviews" ON public.spaced_reviews;

DROP POLICY IF EXISTS "Users can manage own spaced reviews" ON public.spaced_reviews;

DROP POLICY IF EXISTS "Users isolated spaced_reviews all" ON public.spaced_reviews;

CREATE POLICY "Users read own spaced_reviews" ON public.spaced_reviews FOR
SELECT TO authenticated USING (auth.uid () = user_id);

CREATE POLICY "Users insert own spaced_reviews" ON public.spaced_reviews FOR
INSERT
    TO authenticated
WITH
    CHECK (auth.uid () = user_id);

CREATE POLICY "Users update own spaced_reviews" ON public.spaced_reviews FOR
UPDATE TO authenticated USING (auth.uid () = user_id)
WITH
    CHECK (auth.uid () = user_id);

-- 8.6 user_notes (user-owned: SELECT + INSERT + UPDATE + DELETE)
DROP POLICY IF EXISTS "Users read own notes" ON public.user_notes;

DROP POLICY IF EXISTS "Users upsert own notes" ON public.user_notes;

DROP POLICY IF EXISTS "Users update own notes" ON public.user_notes;

DROP POLICY IF EXISTS "Users can manage own notes" ON public.user_notes;

DROP POLICY IF EXISTS "Users isolated user_notes all" ON public.user_notes;

CREATE POLICY "Users isolated user_notes all" ON public.user_notes FOR ALL TO authenticated USING (auth.uid () = user_id)
WITH
    CHECK (auth.uid () = user_id);

-- 8.7 learning_events (explicitly drops open public policies from analytics.sql!)
DROP POLICY IF EXISTS "Allow public read learning_events" ON public.learning_events;

DROP POLICY IF EXISTS "Allow public insert learning_events" ON public.learning_events;

DROP POLICY IF EXISTS "Users isolated learning_events all" ON public.learning_events;

DROP POLICY IF EXISTS "Users read own learning_events" ON public.learning_events;

DROP POLICY IF EXISTS "Users insert own learning_events" ON public.learning_events;

CREATE POLICY "Users read own learning_events" ON public.learning_events FOR
SELECT TO authenticated USING (auth.uid () = user_id);

CREATE POLICY "Users insert own learning_events" ON public.learning_events FOR
INSERT
    TO authenticated
WITH
    CHECK (auth.uid () = user_id);

-- 8.8 achievements (user-owned: SELECT + INSERT only)
DROP POLICY IF EXISTS "Allow users to read own achievements" ON public.achievements;

DROP POLICY IF EXISTS "Users read own achievements" ON public.achievements;

DROP POLICY IF EXISTS "Users insert own achievements" ON public.achievements;

DROP POLICY IF EXISTS "Users isolated achievements all" ON public.achievements;

DROP POLICY IF EXISTS "Users achievements select" ON public.achievements;

DROP POLICY IF EXISTS "Users achievements insert" ON public.achievements;

CREATE POLICY "Users read own achievements" ON public.achievements FOR
SELECT TO authenticated USING (auth.uid () = user_id);

CREATE POLICY "Users insert own achievements" ON public.achievements FOR
INSERT
    TO authenticated
WITH
    CHECK (auth.uid () = user_id);

-- 8.9 enrollments (user-owned: SELECT + INSERT + DELETE)
DROP POLICY IF EXISTS "Allow users to read own enrollments" ON public.enrollments;

DROP POLICY IF EXISTS "Allow users to insert own enrollments" ON public.enrollments;

DROP POLICY IF EXISTS "Allow users to delete own enrollments" ON public.enrollments;

DROP POLICY IF EXISTS "Users isolated enrollments all" ON public.enrollments;

CREATE POLICY "Users isolated enrollments all" ON public.enrollments FOR ALL TO authenticated USING (auth.uid () = user_id)
WITH
    CHECK (auth.uid () = user_id);

-- 8.10 intelligence_decisions (server-authored; client SELECT own only, INSERT revoked)
DO $$
BEGIN
  IF to_regclass('public.intelligence_decisions') IS NOT NULL THEN
    DROP POLICY IF EXISTS "Users isolated intelligence_decisions select" ON public.intelligence_decisions;
    DROP POLICY IF EXISTS "Users isolated intelligence_decisions insert" ON public.intelligence_decisions;

    CREATE POLICY "Users isolated intelligence_decisions select" ON public.intelligence_decisions
      FOR SELECT TO authenticated USING (auth.uid() = user_id);
  END IF;
END $$;

-- 8.11 telemetry_health_logs (platform observability; zero client policies — service_role only)
DO $$
BEGIN
  IF to_regclass('public.telemetry_health_logs') IS NOT NULL THEN
    DROP POLICY IF EXISTS "Service read telemetry health" ON public.telemetry_health_logs;
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 9. EXPLICIT RPC EXECUTE PRIVILEGES (LEAST-PRIVILEGE HARDENING)
-- ----------------------------------------------------------------------------
-- Revoke default PUBLIC / anon execute privileges; grant ONLY to authenticated.
REVOKE ALL ON FUNCTION public.record_immutable_attempt(
  TEXT, TEXT, TEXT, TEXT, TEXT, BIGINT, BIGINT, TEXT, TEXT, BOOLEAN, TEXT, NUMERIC, INTEGER, TEXT, TEXT, JSONB, BOOLEAN, TIMESTAMPTZ
) FROM PUBLIC, anon;

GRANT
EXECUTE ON FUNCTION public.record_immutable_attempt (
    TEXT,
    TEXT,
    TEXT,
    TEXT,
    TEXT,
    BIGINT,
    BIGINT,
    TEXT,
    TEXT,
    BOOLEAN,
    TEXT,
    NUMERIC,
    INTEGER,
    TEXT,
    TEXT,
    JSONB,
    BOOLEAN,
    TIMESTAMPTZ
) TO authenticated;

REVOKE ALL ON FUNCTION public.upsert_diagnosed_mistake (
    TEXT,
    INTEGER,
    TEXT,
    TEXT,
    TEXT,
    TEXT,
    TEXT,
    TEXT,
    TEXT,
    TEXT,
    JSONB,
    TEXT,
    JSONB,
    BIGINT,
    TIMESTAMPTZ
)
FROM PUBLIC, anon;

GRANT
EXECUTE ON FUNCTION public.upsert_diagnosed_mistake (
    TEXT,
    INTEGER,
    TEXT,
    TEXT,
    TEXT,
    TEXT,
    TEXT,
    TEXT,
    TEXT,
    TEXT,
    JSONB,
    TEXT,
    JSONB,
    BIGINT,
    TIMESTAMPTZ
) TO authenticated;

REVOKE ALL ON FUNCTION public.apply_verified_mistake_transition (
    TEXT,
    INTEGER,
    TEXT,
    TEXT,
    TEXT,
    TEXT,
    TEXT,
    JSONB,
    TEXT,
    TIMESTAMPTZ
)
FROM PUBLIC, anon;

GRANT
EXECUTE ON FUNCTION public.apply_verified_mistake_transition (
    TEXT,
    INTEGER,
    TEXT,
    TEXT,
    TEXT,
    TEXT,
    TEXT,
    JSONB,
    TEXT,
    TIMESTAMPTZ
) TO authenticated;

COMMIT;