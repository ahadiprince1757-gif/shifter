# 08 — Repair and Mastery Authority

**Status:** Complete  
**Authoritative Services:** `backend/services/diagnosticAuthorityService.js` (`evaluateAuthoritativeRepairVerification`), `backend/services/masteryService.js`, `backend/services/skillGraph.js`, `frontend/src/application/use-cases/VerifyRepair.js`, `frontend/src/domain/repair/UniversalRepairOrchestrator.js`.

---

## 1. Enforced Invariants
- **`Diagnosed Skill ≡ Repair Skill ≡ Retest Skill`:** Enforced on both client (`RepairVerificationContract.js` + `VerifyRepairUseCase`) and server (`evaluateAuthoritativeRepairVerification`).
- **Prerequisite Repair:** `OfflineSkillGraph` / `backend/services/skillGraph.js` resolves foundational `REQUIRES` prerequisites while preserving `originalDiagnosedSkillId` for the final independent retest.
- **No Client-Forged Mastery:** `evaluateAuthoritativeRepairVerification` requires a `SERVER_VERIFIED` passing `question_attempts` row (`retest_submission_id`), and `masteryService.js` derives authoritative topic mastery and achievements exclusively on the backend. Assisted corrections (`evidenceContext.wasAssisted === true`) are distinguished from `INDEPENDENTLY_VERIFIED`.
