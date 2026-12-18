# 07 — Hybrid Offline Execution Architecture

**Status:** Complete  
**Offline Infrastructure Reused:** `frontend/src/db/db.js` (Dexie v24), `AttemptRepository.js`, `MistakeRepository.js`, `OutboxWorker.js`, `SupabaseOutboxTransport.js`, `offlineProvisionalEvaluator.js`, `SubmitAnswer.js`.

---

## 1. Offline-First Lifecycle
1. **Capture & Preserve:** `SubmitAnswerUseCase` freezes `originalResponse` (`{ answer, work, capturedAt }`) on `SubmissionEntity`, saves `local_attempts` before evaluation, and records ordered `action` / `correction` / `assistance` rows in `local_attempt_evidence`.
2. **Provisional Evaluation:** Offline submissions run through `offlineProvisionalEvaluator.js` / local evaluation and are stamped `PROVISIONAL_CLIENT`. Multi-step working and subjective prompts flag `needsOnlineEvaluation: true`.
3. **Idempotent Queuing:** Authenticated mutations enqueue in `sync_outbox` with deterministic `idempotency_key` (`attempt_${submissionId}`, etc.).

## 2. Online Reconciliation & Conflict Handling
- When connectivity returns, `OutboxWorker.flushForUser()` delivers queued items via `SupabaseOutboxTransport` to `/api/authority/attempt`, `/api/authority/mistake`, and `/api/authority/verify-repair`.
- Server re-evaluates using `backend/intelligence`, preserves `submission_id`, detects payload conflicts (`409 ATTEMPT_PAYLOAD_CONFLICT`), detects curriculum version mismatches (`version_mismatch`), and returns `SERVER_VERIFIED` or `SERVER_OVERRIDDEN` without erasing original learner evidence.
