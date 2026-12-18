# 06 — Protected Diagnostic API

**Status:** Complete  
**Routes:** [authorityRoutes.js](file:///c:/Users/Admin/OneDrive/Desktop/shifter%202/backend/routes/authorityRoutes.js) (`POST /api/authority/attempt`, `POST /api/authority/mistake`, `POST /api/authority/verify-repair`, `POST /api/authority/reconcile-mastery`, `POST /api/authority/achievements`)  
**Middleware:** [security.js](file:///c:/Users/Admin/OneDrive/Desktop/shifter%202/backend/middleware/security.js)

---

## 1. Security & Trust Boundary Controls
- **Authentication & Ownership:** `authenticateWritableRequest` verifies Supabase JWTs and binds every attempt, mistake, repair, and mastery record to `user.id`.
- **Rate Limiting & Payload Size:** `gradeLimiter` (60 req/min), `progressLimiter` (120 req/min), `express.json({ limit: "100kb" })`, and `app.set("trust proxy", 1)`.
- **Response Sanitization:**
  - `attemptAuthorityService.js` sanitizes `evaluation` via `sanitizeEvaluationResultForClient(...)` (strips internal `analysis` / rule weights).
  - `diagnosticAuthorityService.js` sanitizes `server_diagnosis` via `sanitizeLearningDiagnosisForClient(...)` (strips raw `EvidenceBundle` and internal `CandidateFindingContract` traces).
  - Error handlers return generic `Internal server error` on 500 without leaking stack traces or secrets.
