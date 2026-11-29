-- ============================================================================
-- TIXAR PHASE 1: LEAST-PRIVILEGE ROW LEVEL SECURITY (RLS) MIGRATION
-- ============================================================================
-- Idempotent migration establishing strict table ownership models:
-- 1. question_attempts: User-owned records. Authenticated users can CRUD only
--    their own rows (auth.uid() = user_id).
-- 2. intelligence_decisions: Server-authoritative immutable ledger.
--    Authenticated users may SELECT only their own decisions. Only service_role
--    (backend intelligenceService) may INSERT. Client INSERT is revoked.
-- 3. telemetry_health_logs: Platform-wide operational observability data.
--    No direct client (anon or authenticated) SELECT/INSERT/UPDATE/DELETE.
--    Accessible exclusively by backend service_role via authorized /api/admin/*.
-- ============================================================================

-- 1. question_attempts (User-owned)
ALTER TABLE public.question_attempts ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users isolated attempts all" ON public.question_attempts;
CREATE POLICY "Users isolated attempts all" ON public.question_attempts
  FOR ALL TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

-- 2. intelligence_decisions (Server-authored, user-readable)
ALTER TABLE public.intelligence_decisions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users isolated intelligence_decisions select" ON public.intelligence_decisions;
CREATE POLICY "Users isolated intelligence_decisions select" ON public.intelligence_decisions
  FOR SELECT TO authenticated
  USING (auth.uid() = user_id);

-- Revoke client-side INSERT so students cannot forge server-authoritative decisions
DROP POLICY IF EXISTS "Users isolated intelligence_decisions insert" ON public.intelligence_decisions;

-- 3. telemetry_health_logs (Platform-wide operational data — backend service_role only)
ALTER TABLE public.telemetry_health_logs ENABLE ROW LEVEL SECURITY;

-- Remove overly permissive policy that allowed any authenticated user to read all health logs
DROP POLICY IF EXISTS "Service read telemetry health" ON public.telemetry_health_logs;
