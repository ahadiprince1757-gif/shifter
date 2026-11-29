-- ============================================================================
-- TIXAR PHASE 3C / 3D — READ-ONLY LIVE SCHEMA COMPATIBILITY & STATUS INVENTORY
-- ============================================================================
-- 100% READ-ONLY. Zero writes, zero DDL, zero schema mutations.
-- Run this FIRST in Supabase SQL Editor to capture the complete real live DB
-- inventory required before Phase 3C closeout patching or Phase 3D planning:
--   1. Exact table primary keys & Postgres data types (bigint vs uuid)
--   2. RPC definitions, exact arguments, SECURITY INVOKER, search_path, & grants
--   3. RLS enabled status & active policies across all 11 critical tables
--   4. Canonical UNIQUE constraints & indexes
--   5. Timestamp columns, nullability, defaults, and active trigger definitions
--   6. Mistake provenance columns & existing row / duplicate / null-key counts
-- ============================================================================

SELECT jsonb_pretty(
  jsonb_build_object(
    'audit_timestamp_utc', now(),

-- 0. Live Database Roles, Version, Encoding, Crypto Extensions & Direct Client Privileges
'database_roles_and_privileges', jsonb_build_object(
      'current_user', current_user,
      'session_user', session_user,
      'postgres_version', version(),
      'server_version_num', current_setting('server_version_num'),
      'server_encoding', current_setting('server_encoding'),
      'installed_crypto_extensions', COALESCE((
        SELECT jsonb_agg(
          jsonb_build_object(
            'extname', extname,
            'extversion', extversion,
            'schema', extnamespace::regnamespace::text
          ) ORDER BY extname
        )
        FROM pg_extension
        WHERE extname IN ('pgcrypto', 'uuid-ossp', 'pg_stat_statements')
      ), '[]'::jsonb),
      'available_sha256_functions', COALESCE((
        SELECT jsonb_agg(
          jsonb_build_object(
            'schema', n.nspname,
            'function_name', p.proname,
            'arguments', pg_get_function_identity_arguments(p.oid)
          ) ORDER BY n.nspname, p.proname
        )
        FROM pg_proc p
        JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE p.proname IN ('sha256', 'digest')
      ), '[]'::jsonb),
      'current_user_flags', (
        SELECT jsonb_build_object(
          'rolsuper', rolsuper,
          'rolcreaterole', rolcreaterole,
          'rolbypassrls', rolbypassrls
        )
        FROM pg_roles
        WHERE rolname = current_user
      ),
      'table_owners', COALESCE((
        SELECT jsonb_agg(
          jsonb_build_object('table', tablename, 'owner', tableowner)
          ORDER BY tablename
        )
        FROM pg_tables
        WHERE schemaname = 'public'
          AND tablename IN (
            'profiles', 'question_attempts', 'user_mistakes', 'progress',
            'spaced_reviews', 'user_notes', 'learning_events',
            'achievements', 'enrollments', 'intelligence_decisions', 'telemetry_health_logs'
          )
      ), '[]'::jsonb),
      'direct_client_table_grants', COALESCE((
        SELECT jsonb_agg(
          jsonb_build_object('table', table_name, 'grantee', grantee, 'privilege', privilege_type)
          ORDER BY table_name, grantee, privilege_type
        )
        FROM information_schema.role_table_grants
        WHERE table_schema = 'public'
          AND grantee IN ('anon', 'authenticated', 'PUBLIC')
          AND table_name IN ('question_attempts', 'user_mistakes', 'progress', 'spaced_reviews', 'user_notes', 'achievements')
      ), '[]'::jsonb),
      'user_mistakes_sequences', COALESCE((
        SELECT jsonb_agg(
          jsonb_build_object('column', column_name, 'sequence', pg_get_serial_sequence('public.user_mistakes', column_name))
          ORDER BY column_name
        )
        FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'user_mistakes'
          AND pg_get_serial_sequence('public.user_mistakes', column_name) IS NOT NULL
      ), '[]'::jsonb)
    ),

-- 1. Live Table Primary Keys & Data Types (Phase 3D Issue 5: Type-Safe Keyset Pagination)
'table_primary_keys', COALESCE((
      SELECT jsonb_agg(
        jsonb_build_object(
          'table', t.relname,
          'pk_column', a.attname,
          'pk_type', format_type(a.atttypid, a.atttypmod),
          'is_nullable', NOT a.attnotnull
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

-- 2. RPC Definitions, Exact Arguments, Security Settings & Role Execute Privileges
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

-- 3A. RLS Enabled Status across all 11 critical tables
'rls_enabled_tables', COALESCE((
      SELECT jsonb_agg(
        jsonb_build_object(
          'table_name', relname,
          'rls_enabled', relrowsecurity
        ) ORDER BY relname
      )
      FROM pg_class
      WHERE relnamespace = 'public'::regnamespace
        AND relname IN (
          'profiles', 'question_attempts', 'user_mistakes', 'progress',
          'spaced_reviews', 'user_notes', 'learning_events',
          'achievements', 'enrollments', 'intelligence_decisions', 'telemetry_health_logs'
        )
    ), '[]'::jsonb),

-- 3B. Active RLS Policies
'rls_policies', COALESCE((
      SELECT jsonb_agg(
        jsonb_build_object(
          'table', tablename,
          'policy', policyname,
          'roles', roles,
          'cmd', cmd,
          'qual', qual,
          'with_check', with_check
        ) ORDER BY tablename, policyname
      )
      FROM pg_policies
      WHERE schemaname = 'public'
        AND tablename IN (
          'profiles', 'question_attempts', 'user_mistakes', 'progress',
          'spaced_reviews', 'user_notes', 'learning_events',
          'achievements', 'enrollments', 'intelligence_decisions', 'telemetry_health_logs'
        )
    ), '[]'::jsonb),

-- 4A. Canonical UNIQUE Constraints
'unique_constraints', COALESCE((
      SELECT jsonb_agg(
        jsonb_build_object(
          'table', conrelid::regclass::text,
          'constraint_name', conname,
          'definition', pg_get_constraintdef(oid)
        ) ORDER BY conrelid::regclass::text, conname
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

-- 4B. Canonical Indexes
'canonical_indexes', COALESCE((
      SELECT jsonb_agg(
        jsonb_build_object(
          'table', tablename,
          'index_name', indexname,
          'indexdef', indexdef
        ) ORDER BY tablename, indexname
      )
      FROM pg_indexes
      WHERE schemaname = 'public'
        AND tablename IN ('question_attempts', 'user_mistakes', 'progress', 'spaced_reviews', 'user_notes', 'achievements')
    ), '[]'::jsonb),

-- 5A. Timestamp & Key Columns (Data Types, Nullability, Defaults)
'timestamp_and_key_columns', COALESCE((
      SELECT jsonb_agg(
        jsonb_build_object(
          'table', table_name,
          'column', column_name,
          'data_type', data_type,
          'is_nullable', is_nullable,
          'default', column_default
        ) ORDER BY table_name, column_name
      )
      FROM information_schema.columns
      WHERE table_schema = 'public'
        AND table_name IN ('question_attempts', 'user_mistakes', 'progress', 'spaced_reviews', 'user_notes', 'achievements')
        AND column_name IN ('id', 'updated_at', 'unlocked_at', 'client_updated_at', 'topic_key', 'topic_id')
    ), '[]'::jsonb),

-- 5B. Active Triggers & Trigger Function Definitions (verify direct `now()` vs `timezone('utc', now())`)
'active_triggers', COALESCE((
      SELECT jsonb_agg(
        jsonb_build_object(
          'table', c.relname,
          'trigger_name', tg.tgname,
          'function_name', p.proname,
          'function_config', p.proconfig,
          'trigger_def', pg_get_triggerdef(tg.oid)
        ) ORDER BY c.relname, tg.tgname
      )
      FROM pg_trigger tg
      JOIN pg_class c ON c.oid = tg.tgrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_proc p ON p.oid = tg.tgfoid
      WHERE n.nspname = 'public'
        AND NOT tg.tgisinternal
        AND c.relname IN ('question_attempts', 'user_mistakes', 'progress', 'spaced_reviews', 'user_notes', 'achievements')
    ), '[]'::jsonb),

-- 6A. Mistake Provenance Columns Present on public.user_mistakes
'mistake_provenance_columns', COALESCE((
      SELECT jsonb_agg(
        jsonb_build_object('column', column_name, 'data_type', data_type, 'is_nullable', is_nullable)
        ORDER BY column_name
      )
      FROM information_schema.columns
      WHERE table_schema = 'public'
        AND table_name = 'user_mistakes'
        AND column_name IN (
          'client_mistake_id', 'topic_key', 'topic_title', 'subject_id', 'chapter_key',
          'submission_id', 'last_submission_id', 'skill_id', 'evidence_ids',
          'diagnosis_category', 'diagnosis', 'repair_question_id', 'retest_question_id',
          'verification_result', 'last_verification_submission_id', 'status',
          'provisionally_fixed_at', 'resolved', 'resolved_at', 'verified_at',
          'last_diagnosed_at', 'last_event_at', 'updated_at', 'cycle_version'
        )
    ), '[]'::jsonb),

-- 6B. Existing Live Row Inventory (Zero PII — Aggregate Counts Only)
'existing_row_inventory', jsonb_build_object(
      'user_mistakes', (
        SELECT jsonb_build_object(
          'total_rows', COUNT(*),
          'with_skill_id', COUNT(*) FILTER (WHERE skill_id IS NOT NULL),
          'with_topic_key', COUNT(*) FILTER (WHERE topic_key IS NOT NULL),
          'null_topic_key_rows', COUNT(*) FILTER (WHERE topic_key IS NULL),
          'historical_null_topic_key_duplicate_groups', (
            SELECT COUNT(*) FROM (
              SELECT user_id, lower(trim(coalesce(topic_title, ''))), question_index
              FROM public.user_mistakes
              WHERE topic_key IS NULL
              GROUP BY 1, 2, 3
              HAVING COUNT(*) > 1
            ) dup
          ),
          'null_updated_at', COUNT(*) FILTER (WHERE updated_at IS NULL),
          'status_inconsistencies', COUNT(*) FILTER (WHERE resolved = TRUE AND status <> 'CONFIRMED_FIXED')
        ) FROM public.user_mistakes
      ),
      'progress', (
        SELECT jsonb_build_object(
          'total_rows', COUNT(*),
          'with_topic_key', COUNT(*) FILTER (WHERE topic_key IS NOT NULL),
          'null_updated_at', COUNT(*) FILTER (WHERE updated_at IS NULL)
        ) FROM public.progress
      ),
      'spaced_reviews', (
        SELECT jsonb_build_object(
          'total_rows', COUNT(*),
          'with_topic_key', COUNT(*) FILTER (WHERE topic_key IS NOT NULL),
          'null_updated_at', COUNT(*) FILTER (WHERE updated_at IS NULL)
        ) FROM public.spaced_reviews
      ),
      'user_notes', (
        SELECT jsonb_build_object(
          'total_rows', COUNT(*),
          'with_topic_key', COUNT(*) FILTER (WHERE topic_key IS NOT NULL),
          'null_updated_at', COUNT(*) FILTER (WHERE updated_at IS NULL)
        ) FROM public.user_notes
      ),
      'achievements', (
        SELECT jsonb_build_object(
          'total_rows', COUNT(*),
          'null_unlocked_at', COUNT(*) FILTER (WHERE unlocked_at IS NULL)
        ) FROM public.achievements
      ),
      'question_attempts', (
        SELECT jsonb_build_object(
          'total_rows', COUNT(*),
          'with_submission_id', COUNT(*) FILTER (WHERE submission_id IS NOT NULL)
        ) FROM public.question_attempts
      )
    )
  )
) AS live_schema_compatibility_inventory;