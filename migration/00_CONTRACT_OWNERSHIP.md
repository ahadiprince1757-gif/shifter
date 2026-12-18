# 00 — Contract Ownership & Boundaries

**Verified Against Source:** `frontend/src/domain/contracts/`, `frontend/src/domain/evaluation/`, `backend/contracts/authorityContract.js`.

---

## 1. Mirrored Contract Verification

- **`AuthorityContract` (`frontend/src/domain/contracts/AuthorityContract.js` vs. `backend/contracts/authorityContract.js`):**
  Verified identical constants (`PROVISIONAL_CLIENT`, `SERVER_VERIFIED`, `SERVER_OVERRIDDEN`, `INCONCLUSIVE`), `CLIENT_OBSERVATION_FIELDS`, `SERVER_AUTHORITATIVE_FIELDS`, `CONTRACT_VERSIONS` (`1.0.0`), `VERSION_STAMP_SCHEMA`, and `createVersionStamp()` normalization.

---

## 2. Contract Classification Matrix

| Contract | Canonical Location(s) | Classification | Client Allowed? | Server Authoritative Owner | Notes |
|---|---|---|---|---|---|
| `AuthorityContract` | `frontend/src/domain/contracts/AuthorityContract.js`, `backend/contracts/authorityContract.js` | **Shared Transport** | Read/emit `PROVISIONAL_CLIENT` only | Backend | Only backend can emit `SERVER_VERIFIED` / `SERVER_OVERRIDDEN` |
| `CurriculumContext` | `frontend/src/domain/contracts/CurriculumContext.js` | **Shared Transport** | Yes (IDs only) | Backend | Backend validates IDs against canonical curriculum |
| `SubmissionEntity` | `frontend/src/domain/contracts/SubmissionEntity.js` | **Shared Transport** | Yes (creates submission) | Backend (verifies ownership) | Original answer & work immutable |
| `EvaluationRequest` | `frontend/src/domain/evaluation/UniversalEvaluatorContract.js` | **Hybrid** | Sends submission + actions | Backend resolves criteria & evaluator | Client never supplies authoritative criteria |
| `EvaluationResultContract` | `frontend/src/domain/contracts/EvaluationResultContract.js` | **Shared Transport (Safe Output DTO)** | Receives safe DTO | Backend | Strip internal rule signatures before API return |
| `EvidenceBundleContract` | `frontend/src/domain/contracts/EvidenceBundleContract.js` | **Hybrid** | Captures raw actions, assistance, corrections | Backend interprets evidence | Normalization never overwrites `originalResponse` |
| `CandidateFindingContract` | `frontend/src/domain/contracts/CandidateFindingContract.js` | **Backend-Only** | **No** | Backend | Never returned over public API |
| `LearningDiagnosisContract` | `frontend/src/domain/contracts/LearningDiagnosisContract.js` | **Shared Transport (Safe Output DTO)** | Receives learner-facing DTO | Backend | Omit internal misconception signatures/weights |
| `RepairVerificationContract` | `frontend/src/domain/contracts/RepairVerificationContract.js` | **Shared Transport** | Provisional offline check | Backend | Enforces `Diagnosed Skill ≡ Repair Skill ≡ Retest Skill` |
