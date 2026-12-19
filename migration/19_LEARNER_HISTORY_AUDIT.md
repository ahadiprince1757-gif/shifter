# 19 — Learner-History Audit (Phase 2 — Milestone 4 Baseline)

**Date:** 2026-12-19  
**Policy:** Read-only audit of existing persistence before Milestone 4 implementation.

---

## 1. Existing Authoritative History Storage

1. **`question_attempts` (Supabase, `backend/services/attemptAuthorityService.js`):**
   - Stores `user_id`, `submission_id`, `question_key`, `topic_key`, `subject_id`, `skill_id`, `is_correct`, `score`, `is_repair_attempt`, `attempted_at`.
   - Enforces idempotency on `(user_id, submission_id)` (`IDEMPOTENT_REPLAY` on identical retries, `409 ATTEMPT_PAYLOAD_CONFLICT` on conflicting payloads), preventing offline-sync double-counting.
2. **`user_mistakes` (Supabase, `backend/services/diagnosticAuthorityService.js`):**
   - Keyed by `(user_id, topic_key, question_index)`.
   - Stores `skill_id`, `diagnosis_category`, `diagnosis` (`state`, `diagnosis.brokenAt`), `status` (`active` vs `FIXED` / `PROVISIONALLY_FIXED`), `last_submission_id`, `last_diagnosed_at`, and `last_verification_submission_id`.
3. **Legacy `studentMemoryModel.js`:**
   - Client-side `localStorage` counter keyed by `topic + diagnosisType`. Not server-authoritative and does not distinguish `(skillId, errorPattern)` or verified repair status.

---

## 2. Gaps Addressed in Milestone 4

- **Pattern vs Skill Distinction:** Must track `(skillId, errorPattern)` rather than counting all errors on a skill together.
- **Confirmed-Only Recurrence:** Only `CONFIRMED` (`DIAGNOSED`) historical findings count as confirmed occurrences; `PROBABLE` and `INCONCLUSIVE` history must not be promoted by repetition.
- **Repair & Reappearance Awareness:** Must distinguish `first_occurrence`, `recurring_confirmed_error`, `previously_repaired`, `reappearing_after_repair`, and `different_error_same_skill`.
- **No Separate History Database:** Reuse `user_mistakes` / `question_attempts` records scoped strictly to `userId` and deduplicated by `submission_id`.
