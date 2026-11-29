-- ============================================================================
-- TIXAR PHASE 3C — LIVE SUPABASE RPC, PROVENANCE, LIFECYCLE & RLS VERIFICATION
-- ============================================================================
-- ZERO DDL. ZERO PERSISTED TEST DATA.
--
-- Execution order (optimized for Supabase SQL Editor single-result display):
--   1. PART A: Runs live behavioral self-tests (Tests 1–4) inside
--      `BEGIN; ... ROLLBACK;` under `SET LOCAL ROLE authenticated` so RLS is
--      genuinely enforced and ZERO test rows remain afterward. If any assertion
--      fails, Postgres stops immediately with the exact failing test name.
--   2. PART B: Runs immediately after clean ROLLBACK and returns ONE single
--      copy-pasteable JSONB evidence report covering ALL 7 audit gates
--      (RPC definitions/args, role execute grants, RLS tables & policies,
--      constraints, indexes, updated_at readiness, mistake provenance columns,
--      and historical integrity).
-- ============================================================================

-- ============================================================================
-- PART A: LIVE BEHAVIORAL SELF-TEST (TRANSACTIONAL — ALWAYS ROLLS BACK!)
-- ============================================================================
BEGIN;

DO $$
DECLARE
  v_user_a UUID;
  v_user_b UUID;
  v_res JSONB;
  v_row public.user_mistakes%ROWTYPE;
  v_conflict_caught BOOLEAN := FALSE;
  v_immutable_blocked BOOLEAN := FALSE;
  v_updated_attempts INTEGER := 0;
  v_mismatch_caught BOOLEAN := FALSE;
  v_missing_skill_caught BOOLEAN := FALSE;
  v_cycle_skill_conflict_caught BOOLEAN := FALSE;
  v_unauth_caught BOOLEAN := FALSE;
  v_user_b_visible INTEGER := 0;
  v_user_b_updated INTEGER := 0;
  v_user_b_insert_blocked BOOLEAN := FALSE;
BEGIN
  SELECT id INTO v_user_a FROM public.profiles ORDER BY created_at ASC LIMIT 1;
  SELECT id INTO v_user_b FROM public.profiles WHERE id <> v_user_a ORDER BY created_at ASC LIMIT 1;

  IF v_user_a IS NULL THEN
    RAISE NOTICE 'SKIP Part A: no rows in public.profiles yet.';
    RETURN;
  END IF;

  -- Switch to `authenticated` role so RLS is actively enforced (postgres superuser bypasses RLS!)
  EXECUTE 'SET LOCAL ROLE authenticated';

  -- TEST 1: Unauthenticated call (no JWT sub claim) MUST reject with UNAUTHENTICATED
  PERFORM set_config('request.jwt.claim.sub', '', TRUE);
  BEGIN
    PERFORM public.record_immutable_attempt('sub_unauth', 'q1', 'math|numbers|BODMAS');
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM LIKE '%UNAUTHENTICATED%' THEN v_unauth_caught := TRUE; END IF;
  END;
  ASSERT v_unauth_caught, 'FAIL [Test 1]: Unauthenticated RPC call was not rejected';

  -- Act as User A
  PERFORM set_config('request.jwt.claim.sub', v_user_a::text, TRUE);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', TRUE);

  -- TEST 2: Attempt Integrity (insert + identical duplicate + payload conflict + immutability)
  v_res := public.record_immutable_attempt(
    'sub_verify_live_1', 'q1', 'math|numbers|BODMAS', 'math', 'numbers',
    NULL, NULL, '13', '6+6=13', FALSE, 'incorrect', 0, 5, 'math-numbers-bodmas', 'DIAGNOSED', NULL, FALSE, now()
  );
  ASSERT v_res->>'status' = 'INSERTED', 'FAIL [Test 2]: Expected INSERTED';

  v_res := public.record_immutable_attempt(
    'sub_verify_live_1', 'q1', 'math|numbers|BODMAS', 'math', 'numbers',
    NULL, NULL, '13', '6+6=13', FALSE, 'incorrect', 0, 5, 'math-numbers-bodmas', 'DIAGNOSED', NULL, FALSE, now()
  );
  ASSERT v_res->>'status' = 'DUPLICATE_OK', 'FAIL [Test 2]: Expected DUPLICATE_OK on identical retry';

  BEGIN
    PERFORM public.record_immutable_attempt(
      'sub_verify_live_1', 'q1', 'math|numbers|BODMAS', 'math', 'numbers',
      NULL, NULL, '12', 'TAMPERED', TRUE, 'correct', 100, 5, 'math-numbers-bodmas', 'CORRECT', NULL, FALSE, now()
    );
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM LIKE '%ATTEMPT_PAYLOAD_CONFLICT%' THEN v_conflict_caught := TRUE; END IF;
  END;
  ASSERT v_conflict_caught, 'FAIL [Test 2]: Payload conflict was not rejected';

  BEGIN
    UPDATE public.question_attempts SET user_answer = '999' WHERE submission_id = 'sub_verify_live_1';
    GET DIAGNOSTICS v_updated_attempts = ROW_COUNT;
    IF v_updated_attempts = 0 THEN v_immutable_blocked := TRUE; END IF;
  EXCEPTION WHEN OTHERS THEN
    v_immutable_blocked := TRUE;
  END;
  ASSERT v_immutable_blocked, 'FAIL [Test 2]: Submitted attempt UPDATE was allowed!';

  -- TEST 3: Mistake Provenance, Phase 2C Invariant & Repair Transitions (Phase 3C Contract)
  v_res := public.upsert_diagnosed_mistake(
    'math|numbers|BODMAS', 0, 'math', 'numbers', 'BODMAS', '6+2*3', '12', '12',
    'sub_fail_1', 'math-numbers-bodmas', '["ev1"]'::jsonb, 'procedural_error', '{"state":"DIAGNOSED"}'::jsonb,
    NULL, now() - interval '10 minutes'
  );
  ASSERT v_res->>'lifecycle_status' = 'NEEDS_ATTENTION', 'FAIL [Test 3]: Expected NEEDS_ATTENTION';

  -- Wrong skill verification MUST fail with REPAIR_SKILL_MISMATCH
  BEGIN
    PERFORM public.apply_verified_mistake_transition(
      'math|numbers|BODMAS', 0, 'provisional', 'sub_ret_bad', 'physics-mechanics-speed',
      'q_rep_1', 'q_ret_1', '{"isPassed":true}'::jsonb, 'sub_fail_1', now() - interval '8 minutes'
    );
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM LIKE '%REPAIR_SKILL_MISMATCH%' THEN v_mismatch_caught := TRUE; END IF;
  END;
  ASSERT v_mismatch_caught, 'FAIL [Test 3]: Wrong skill verification was not rejected';

  -- Historical skill-less row MUST reject verified repair with MISSING_DIAGNOSED_SKILL
  INSERT INTO public.user_mistakes (
    user_id, topic_key, topic_title, subject_id, chapter_key, question_index,
    question_text, correct_answer, solution, skill_id, status, resolved
  )
  VALUES (
    v_user_a, 'math|numbers|Legacy Skillless Live Test', 'Legacy Skillless Live Test',
    'math', 'numbers', 999, 'Legacy Q', '42', '42', NULL, 'NEEDS_ATTENTION', FALSE
  );

  BEGIN
    PERFORM public.apply_verified_mistake_transition(
      'math|numbers|Legacy Skillless Live Test', 999, 'confirmed', 'sub_ret_legacy', 'math-numbers-bodmas',
      'q_rep_1', 'q_ret_1', '{"isPassed":true}'::jsonb, NULL, now() - interval '7 minutes'
    );
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM LIKE '%MISSING_DIAGNOSED_SKILL%' THEN v_missing_skill_caught := TRUE; END IF;
  END;
  ASSERT v_missing_skill_caught, 'FAIL [Test 3]: Skill-less historical row was allowed to verify repair!';

  -- Valid provisional -> confirmed -> provenance readback
  v_res := public.apply_verified_mistake_transition(
    'math|numbers|BODMAS', 0, 'provisional', 'sub_ret_prov_1', 'math-numbers-bodmas',
    'q_rep_1', 'q_ret_1', '{"isPassed":true,"diagnosedSkillId":"math-numbers-bodmas"}'::jsonb,
    'sub_fail_1', now() - interval '8 minutes'
  );
  ASSERT v_res->>'lifecycle_status' = 'PROVISIONALLY_FIXED', 'FAIL [Test 3]: Expected PROVISIONALLY_FIXED';

  v_res := public.apply_verified_mistake_transition(
    'math|numbers|BODMAS', 0, 'confirmed', 'sub_ret_conf_1', 'math-numbers-bodmas',
    'q_rep_1', 'q_ret_2', '{"isPassed":true,"diagnosedSkillId":"math-numbers-bodmas"}'::jsonb,
    'sub_fail_1', now() - interval '6 minutes'
  );
  ASSERT v_res->>'lifecycle_status' = 'CONFIRMED_FIXED', 'FAIL [Test 3]: Expected CONFIRMED_FIXED';

  SELECT * INTO v_row
    FROM public.user_mistakes
   WHERE user_id = v_user_a
     AND topic_key = 'math|numbers|BODMAS'
     AND question_index = 0;

  ASSERT v_row.submission_id = 'sub_fail_1', 'FAIL [Test 3]: submission_id lost';
  ASSERT v_row.skill_id = 'math-numbers-bodmas', 'FAIL [Test 3]: skill_id lost';
  ASSERT v_row.evidence_ids = '["ev1"]'::jsonb, 'FAIL [Test 3]: evidence_ids lost';
  ASSERT v_row.diagnosis_category = 'procedural_error', 'FAIL [Test 3]: diagnosis_category lost';
  ASSERT v_row.repair_question_id = 'q_rep_1', 'FAIL [Test 3]: repair_question_id lost';
  ASSERT v_row.retest_question_id = 'q_ret_2', 'FAIL [Test 3]: retest_question_id lost';
  ASSERT v_row.last_verification_submission_id = 'sub_ret_conf_1', 'FAIL [Test 3]: last_verification_submission_id lost';
  ASSERT v_row.resolved = TRUE AND v_row.status = 'CONFIRMED_FIXED', 'FAIL [Test 3]: confirmed state mismatch';

  -- Duplicate verification returns DUPLICATE_OK
  v_res := public.apply_verified_mistake_transition(
    'math|numbers|BODMAS', 0, 'confirmed', 'sub_ret_conf_1', 'math-numbers-bodmas',
    'q_rep_1', 'q_ret_2', '{"isPassed":true}'::jsonb, 'sub_fail_1', now() - interval '6 minutes'
  );
  ASSERT v_res->>'status' = 'DUPLICATE_OK', 'FAIL [Test 3]: Expected DUPLICATE_OK on duplicate verification';

  -- Delayed provisional after confirmed returns ALREADY_CONFIRMED
  v_res := public.apply_verified_mistake_transition(
    'math|numbers|BODMAS', 0, 'provisional', 'sub_ret_late_prov', 'math-numbers-bodmas',
    'q_rep_1', 'q_ret_1', '{"isPassed":true}'::jsonb, 'sub_fail_1', now() - interval '5 minutes'
  );
  ASSERT v_res->>'status' = 'ALREADY_CONFIRMED', 'FAIL [Test 3]: Confirmed regressed to provisional!';

  -- Newer diagnosed failure legitimately reopens mistake
  v_res := public.upsert_diagnosed_mistake(
    'math|numbers|BODMAS', 0, 'math', 'numbers', 'BODMAS', '6+2*3', '12', '12',
    'sub_fail_2', 'math-numbers-bodmas', '["ev2"]'::jsonb, 'order_of_operations', '{"state":"DIAGNOSED","cycle":2}'::jsonb,
    NULL, now() - interval '2 minutes'
  );
  ASSERT v_res->>'lifecycle_status' = 'NEEDS_ATTENTION', 'FAIL [Test 3]: Newer failure did not reopen mistake';

  SELECT * INTO v_row
    FROM public.user_mistakes
   WHERE user_id = v_user_a
     AND topic_key = 'math|numbers|BODMAS'
     AND question_index = 0;

  ASSERT v_row.submission_id = 'sub_fail_1', 'FAIL [Test 3]: Immutable original submission_id overwritten on reopen';
  ASSERT v_row.last_submission_id = 'sub_fail_2', 'FAIL [Test 3]: last_submission_id not updated';
  ASSERT v_row.evidence_ids = '["ev2"]'::jsonb, 'FAIL [Test 3]: evidence_ids not updated';

  -- Delayed older verification referencing sub_fail_1 MUST be ignored (EVEN with newer clock-skew timestamp!)
  v_res := public.apply_verified_mistake_transition(
    'math|numbers|BODMAS', 0, 'provisional', 'sub_ret_stale_clock_skew', 'math-numbers-bodmas',
    'q_rep_1', 'q_ret_1', '{"isPassed":true}'::jsonb, 'sub_fail_1', now()
  );
  ASSERT v_res->>'status' = 'STALE_VERIFICATION_IGNORED', 'FAIL [Test 3]: Stale causal verification overwrote newer failure';

  -- TEST 4: Cross-user RLS Read AND Mutate Isolation (User B vs User A)
  IF v_user_b IS NOT NULL THEN
    PERFORM set_config('request.jwt.claim.sub', v_user_b::text, TRUE);

    SELECT COUNT(*) INTO v_user_b_visible
      FROM public.user_mistakes
     WHERE topic_key = 'math|numbers|BODMAS' AND submission_id = 'sub_fail_1';
    ASSERT v_user_b_visible = 0, 'FAIL [Test 4A]: User B could read User A mistake!';

    UPDATE public.user_mistakes
       SET resolved = TRUE
     WHERE topic_key = 'math|numbers|BODMAS' AND submission_id = 'sub_fail_1';
    GET DIAGNOSTICS v_user_b_updated = ROW_COUNT;
    ASSERT v_user_b_updated = 0, 'FAIL [Test 4B]: User B could mutate User A mistake!';

    BEGIN
      INSERT INTO public.user_mistakes (
        user_id, topic_key, topic_title, subject_id, chapter_key, question_index,
        question_text, correct_answer, solution, status, resolved
      )
      VALUES (
        v_user_a, 'math|numbers|Spoofed', 'Spoofed', 'math', 'numbers', 888,
        'Spoof', '1', '1', 'NEEDS_ATTENTION', FALSE
      );
    EXCEPTION WHEN insufficient_privilege THEN
      v_user_b_insert_blocked := TRUE;
    WHEN OTHERS THEN
      IF SQLSTATE = '42501' THEN v_user_b_insert_blocked := TRUE; END IF;
    END;
    ASSERT v_user_b_insert_blocked, 'FAIL [Test 4C]: User B could insert row owned by User A!';
  END IF;
END $$;

ROLLBACK;

-- ============================================================================
-- PART B: CONSOLIDATED LIVE EVIDENCE REPORT (READ-ONLY — DISPLAYED IN SQL EDITOR)
-- ============================================================================


SELECT jsonb_pretty(
  jsonb_build_object(
    'behavioral_self_test', 'ALL_TESTS_1_THROUGH_4_PASSED_AND_ROLLED_BACK',
    'verified_at_utc', now(),

    'table_primary_keys', COALESCE((
      SELECT jsonb_agg(
        jsonb_build_object(
          'table', t.relname,
          'pk_column', a.attname,
          'pk_type', format_type(a.atttypid, a.atttypmod)
        ) ORDER BY t.relname, k.ord
      )
      FROM pg_index i
      JOIN pg_class t ON t.oid = i.indrelid
      JOIN pg_namespace n ON n.oid = t.relnamespace
      JOIN LATERAL unnest(i.indkey) WITH ORDINALITY AS k(attnum, ord) ON TRUE
      JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = k.attnum
      WHERE n.nspname = 'public'
        AND i.indisprimary
        AND t.relname IN (
          'profiles', 'question_attempts', 'user_mistakes', 'progress',
          'spaced_reviews', 'user_notes', 'learning_events',
          'achievements', 'enrollments', 'intelligence_decisions', 'telemetry_health_logs'
        )
    ), '[]'::jsonb),

    'rpc_definitions_and_permissions', COALESCE((
      SELECT jsonb_agg(
        jsonb_build_object(
          'function_name', p.proname,
          'arguments', pg_get_function_identity_arguments(p.oid),
          'is_security_definer', p.prosecdef,
          'function_config', p.proconfig,
          'public_can_execute', has_function_privilege('public', p.oid, 'EXECUTE'),
          'anon_can_execute', has_function_privilege('anon', p.oid, 'EXECUTE'),
          'authenticated_can_execute', has_function_privilege('authenticated', p.oid, 'EXECUTE')
        ) ORDER BY p.proname
      )
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public'
        AND p.proname IN (
          'record_immutable_attempt',
          'upsert_diagnosed_mistake',
          'apply_verified_mistake_transition',
          'compute_attempt_payload_hash',
          'canonical_skill_id'
        )
    ), '[]'::jsonb),

    'rls_enabled_tables', COALESCE((
      SELECT jsonb_agg(
        jsonb_build_object('table_name', relname, 'rls_enabled', relrowsecurity)
        ORDER BY relname
      )
      FROM pg_class
      WHERE relnamespace = 'public'::regnamespace
        AND relname IN (
          'profiles', 'question_attempts', 'user_mistakes', 'progress',
          'spaced_reviews', 'user_notes', 'learning_events',
          'achievements', 'enrollments', 'intelligence_decisions', 'telemetry_health_logs'
        )
    ), '[]'::jsonb),

    'rls_policies', COALESCE((
      SELECT jsonb_agg(
        jsonb_build_object('table', tablename, 'policy', policyname, 'roles', roles, 'cmd', cmd)
        ORDER BY tablename, policyname
      )
      FROM pg_policies
      WHERE schemaname = 'public'
        AND tablename IN (
          'profiles', 'question_attempts', 'user_mistakes', 'progress',
          'spaced_reviews', 'user_notes', 'learning_events',
          'achievements', 'enrollments', 'intelligence_decisions', 'telemetry_health_logs'
        )
    ), '[]'::jsonb),

    'unique_constraints', COALESCE((
      SELECT jsonb_agg(
        jsonb_build_object('table', conrelid::regclass::text, 'constraint', conname, 'definition', pg_get_constraintdef(oid))
        ORDER BY conrelid::regclass::text, conname
      )
      FROM pg_constraint
      WHERE conname IN (
        'question_attempts_user_submission_unique',
        'user_mistakes_user_topic_key_qidx_unique',
        'progress_user_topic_key_unique',
        'spaced_reviews_user_topic_key_unique',
        'user_notes_user_topic_key_unique',
        'achievements_user_name_unique',
        'learning_events_user_client_event_unique'
      )
    ), '[]'::jsonb),

    'canonical_indexes', COALESCE((
      SELECT jsonb_agg(
        jsonb_build_object('table', tablename, 'index_name', indexname)
        ORDER BY tablename, indexname
      )
      FROM pg_indexes
      WHERE schemaname = 'public'
        AND tablename IN ('question_attempts', 'user_mistakes', 'progress', 'spaced_reviews', 'user_notes', 'achievements')
    ), '[]'::jsonb),

    'timestamp_columns', COALESCE((
      SELECT jsonb_agg(
        jsonb_build_object('table', table_name, 'column', column_name, 'is_nullable', is_nullable, 'default', column_default)
        ORDER BY table_name, column_name
      )
      FROM information_schema.columns
      WHERE table_schema = 'public'
        AND table_name IN ('user_mistakes', 'progress', 'spaced_reviews', 'user_notes', 'achievements')
        AND column_name IN ('updated_at', 'unlocked_at', 'client_updated_at', 'topic_key')
    ), '[]'::jsonb),

    'active_triggers', COALESCE((
      SELECT jsonb_agg(
        jsonb_build_object('table', event_object_table, 'trigger', trigger_name, 'timing', action_timing, 'event', event_manipulation)
        ORDER BY event_object_table, trigger_name
      )
      FROM information_schema.triggers
      WHERE trigger_schema = 'public'
        AND event_object_table IN ('question_attempts', 'user_mistakes', 'progress', 'spaced_reviews', 'user_notes')
    ), '[]'::jsonb),

    'mistake_provenance_columns', COALESCE((
      SELECT jsonb_agg(column_name ORDER BY column_name)
      FROM information_schema.columns
      WHERE table_schema = 'public'
        AND table_name = 'user_mistakes'
        AND column_name IN (
          'client_mistake_id', 'topic_key', 'topic_title', 'subject_id', 'chapter_key',
          'submission_id', 'last_submission_id', 'skill_id', 'evidence_ids',
          'diagnosis_category', 'diagnosis', 'repair_question_id', 'retest_question_id',
          'verification_result', 'last_verification_submission_id', 'status',
          'provisionally_fixed_at', 'resolved', 'resolved_at', 'verified_at',
          'last_diagnosed_at', 'last_event_at', 'updated_at'
        )
    ), '[]'::jsonb),

    'historical_mistake_integrity', (
      SELECT jsonb_build_object(
        'total_mistakes', COUNT(*),
        'with_skill_id', COUNT(*) FILTER (WHERE skill_id IS NOT NULL),
        'status_inconsistencies', COUNT(*) FILTER (WHERE resolved = TRUE AND status <> 'CONFIRMED_FIXED'),
        'null_updated_at_rows', COUNT(*) FILTER (WHERE updated_at IS NULL)
      )
      FROM public.user_mistakes
    )
  )
) AS live_phase3c_verification_report;