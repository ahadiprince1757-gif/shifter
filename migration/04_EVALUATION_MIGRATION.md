# 04 — Authoritative Evaluation Migration

**Status:** Complete  
**Authoritative Backend Entry:** [attemptAuthorityService.js](file:///c:/Users/Admin/OneDrive/Desktop/shifter%202/backend/services/attemptAuthorityService.js) → `backendIntelligence.evaluateSubmission(...)` (`backend/intelligence/esm/domain/evaluation/`).

---

## 1. Separation of Responsibilities

1. **Authoritative Backend Evaluation (`attemptAuthorityService.js`):**
   - `evaluateAuthoritativeAttempt` now routes every resolved question through `backendIntelligence.evaluateSubmission(...)` (covering Mathematics, Chemistry, Physics, English, Biology, step-level `SequenceAnalyzer`, unit equivalence, and form compliance).
   - Server enforces `evaluatorVersion: "1.0.0"` (clients cannot downgrade evaluator versions).
   - Returns sanitized `evaluation` DTO (`sanitizeEvaluationResultForClient`) and authoritative `authority_status` (`SERVER_VERIFIED` or `SERVER_OVERRIDDEN`).
2. **Provisional Offline Boundary (`offlineProvisionalEvaluator.js`):**
   - Created [offlineProvisionalEvaluator.js](file:///c:/Users/Admin/OneDrive/Desktop/shifter%202/frontend/src/domain/evaluation/offlineProvisionalEvaluator.js) supporting `correct`, `incorrect`, `partially_correct`, `incomplete`, `insufficient_evidence`, and `needs_online_evaluation` (`authority_status: "PROVISIONAL_CLIENT"`).
   - Multi-step working and subjective prompts explicitly flag `needsOnlineEvaluation: true` so offline results never masquerade as authoritative mastery.
