-- ============================================================================
-- TIXAR PHASE 3C — TARGETED SURGICAL RPC SECURITY HARDENING PATCH (PHASE 3C ONLY)
-- ============================================================================
-- ZERO TABLE DDL. ZERO DELETES. ZERO POLICY DROPS. ZERO PHASE 3D CHANGES.
-- Run ONLY AFTER capturing the pre-patch snapshot via `phase3c_live_status_readonly.sql`.
-- Applies ONLY the 3 Phase 3C closeout security & clock-skew fixes:
--   1. Pins `SET search_path = public, pg_temp` on existing Phase 3B functions/triggers.
--   2. Revokes execute privileges from `PUBLIC` and `anon`, granting `EXECUTE` ONLY to `authenticated`.
--   3. Upgrades `apply_verified_mistake_transition` with Safeguard D causal submission check
--      (`p_original_submission_id <> v_existing.last_submission_id` -> STALE_VERIFICATION_IGNORED
--      even under cross-device clock skew).
--
-- Note: `upsert_diagnosed_mistake` causal cycle_version changes are intentionally held
-- for the unified Phase 3D server+client specification (Correction C).
-- ============================================================================

BEGIN;

-- 1. Pin `search_path = public, pg_temp` on existing Phase 3B functions/triggers
DO $$
DECLARE
  v_sig TEXT;
  v_sigs TEXT[] := ARRAY[
    'public.compute_attempt_payload_hash(text,text,text,text,text,boolean,numeric)',
    'public.enforce_attempt_insert_integrity()',
    'public.prevent_immutable_attempt_update()',
    'public.record_immutable_attempt(text,text,text,text,text,bigint,bigint,text,text,boolean,text,numeric,integer,text,text,jsonb,boolean,timestamp with time zone)',
    'public.canonical_skill_id(text)',
    'public.upsert_diagnosed_mistake(text,integer,text,text,text,text,text,text,text,text,jsonb,text,jsonb,bigint,timestamp with time zone)',
    'public.guard_progress_monotonic_merge()',
    'public.guard_spaced_review_stale_update()',
    'public.guard_user_notes_stale_update()'
  ];
BEGIN
  FOREACH v_sig IN ARRAY v_sigs LOOP
    IF to_regprocedure(v_sig) IS NOT NULL THEN
      EXECUTE format('ALTER FUNCTION %s SET search_path = public, pg_temp', v_sig);
    END IF;
  END LOOP;
END $$;

-- 2. Upgrade `apply_verified_mistake_transition` with Safeguard D causal submission clock-skew guard
CREATE OR REPLACE FUNCTION public.apply_verified_mistake_transition(
  p_topic_key TEXT,
  p_question_index INTEGER,
  p_transition_mode TEXT,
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

  IF p_retest_submission_id IS NOT NULL AND v_existing.last_verification_submission_id = p_retest_submission_id THEN
    RETURN jsonb_build_object('status', 'DUPLICATE_OK', 'id', v_existing.id, 'lifecycle_status', v_existing.status);
  END IF;

  -- Safeguard D: Causal submission mismatch rejects stale verification EVEN under clock skew!
  IF p_original_submission_id IS NOT NULL
     AND v_existing.last_submission_id IS NOT NULL
     AND p_original_submission_id <> v_existing.last_submission_id THEN
    RETURN jsonb_build_object('status', 'STALE_VERIFICATION_IGNORED', 'id', v_existing.id, 'lifecycle_status', v_existing.status);
  END IF;

  IF v_existing.last_diagnosed_at IS NOT NULL AND p_verified_at < v_existing.last_diagnosed_at THEN
    RETURN jsonb_build_object('status', 'STALE_VERIFICATION_IGNORED', 'id', v_existing.id, 'lifecycle_status', v_existing.status);
  END IF;

  IF p_transition_mode = 'provisional' AND (v_existing.resolved = TRUE OR v_existing.status = 'CONFIRMED_FIXED') THEN
    RETURN jsonb_build_object('status', 'ALREADY_CONFIRMED', 'id', v_existing.id, 'lifecycle_status', v_existing.status);
  END IF;

  v_target_status := CASE WHEN p_transition_mode = 'provisional' THEN 'PROVISIONALLY_FIXED' ELSE 'CONFIRMED_FIXED' END;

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

-- 3. Least-privilege RPC execute grants (REVOKE PUBLIC & anon; GRANT ONLY authenticated)
REVOKE ALL ON FUNCTION public.record_immutable_attempt (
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
)
FROM PUBLIC, anon;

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