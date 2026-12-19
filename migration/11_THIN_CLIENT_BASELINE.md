# 11 — Thin-Client Cutover Baseline & Dependency Audit (Gate 0)

**Date:** 2026-12-18  
**Commit:** `e9bf229` (`main`)  
**Android Version:** `versionCode 6`, `versionName "2.3"` (`android/app/build.gradle`)

---

## 1. Current Call Graph & Evaluation Path

1. **Quiz Submission (`frontend/src/hooks/useSessionLoop.js`):**
   - `submitAnswer()` calls `submitAnswerUseCase.execute(...)` in `frontend/src/application/use-cases/SubmitAnswer.js`.
   - For retests (`isRepairing === true`), it also calls `verifyRepairUseCase.execute(...)` in `frontend/src/application/use-cases/VerifyRepair.js`.
2. **Current Local-First Execution (`SubmitAnswer.js`):**
   - Step 1: `createSubmissionEntity(...)`
   - Step 2: `attemptRepo.saveAttemptLocally(submission)` (Dexie `local_attempts`)
   - Step 3: `universalEvaluationCoordinator.evaluate(...)` (`frontend/src/domain/evaluation/index.js`)
   - Step 4: `this.diagnosticEngine.diagnose(...)` (`frontend/src/domain/diagnostics/index.js`)
   - Step 5: `buildRepairPlan(...)` (`frontend/src/utils/repairInterventionSelector.js`)
   - Step 6: `attemptRepo.recordCompletedAttempt(...)`, `attemptRepo.recordEvidenceRecords(...)`, `mistakeRepo.saveMistake(...)` (which enqueue `sync_outbox`)
   - Step 7: Returns UI feedback object assembled from local engine results.
3. **Outbox Synchronization (`frontend/src/infrastructure/sync/SupabaseOutboxTransport.js`):**
   - `attempt/CREATE` → `POST /api/authority/attempt` (or `record_immutable_attempt` RPC fallback)
   - `mistake/UPSERT_DIAGNOSED` → `POST /api/authority/mistake`
   - `mistake/VERIFY_REPAIR` → `POST /api/authority/verify-repair`

---

## 2. Current API Request & Response Shapes

- **`POST /api/authority/attempt`** (`backend/services/attemptAuthorityService.js`):
  - Returns `{ status, submission_id, authority_status, server_is_correct, server_score, server_grade, client_is_correct, client_score, overridden, evaluator_version, curriculum_version, version_mismatch, evaluation: safeEvaluation, version_stamp }`.
  - **Gap for Thin Client:** Does not yet include the full structured learner-facing `diagnosis`, `feedback` (`message`, `explanation`, `correction`, `nextAction`), and `repair` DTO when an attempt is evaluated online.
- **`POST /api/authority/mistake`** (`backend/services/diagnosticAuthorityService.js`):
  - Runs `runCanonicalDiagnosis(...)` and returns `sanitizeLearningDiagnosisForClient(...)` without exposing `CandidateFindingContract`, `EvidenceBundle`, `ans`, or internal weights.

---

## 3. Frontend Dependency Graph Pulling Protected Modules

- `frontend/src/application/use-cases/SubmitAnswer.js` imports:
  - `domain/diagnostics/index.js` (`DiagnosticEngine`, strategies)
  - `domain/evaluation/index.js` (`UniversalEvaluationCoordinator`, 5 subject adapters)
  - `utils/repairInterventionSelector.js`
- `frontend/src/application/use-cases/VerifyRepair.js` imports:
  - `domain/evaluation/index.js`
- `frontend/src/components/learn/DiagnosticPhase.jsx`, `RepairPhase.jsx`, `SpacedRetestPhase.jsx` import:
  - `utils/grader.js` (`evaluateAnswer`)
- `frontend/src/hooks/useSessionLoop.js` imports:
  - `utils/studentMemoryModel.js`, `utils/repairInterventionSelector.js`, `utils/weaknessMap.js`, `utils/transferQuestion.js`, `utils/mcqVerifier.js`

---

## 4. Baseline Production Bundle Sizes (`frontend/dist/assets/`)

- `vendor-learning-engine-DPDJWH9m.js`: `649,672` bytes
- `vendor-grading-q0GuH59D.js`: `97,987` bytes
- `LearnFlow-5-bY6RcO.js`: `47,672` bytes
- `index-1XIQ7xOp.js`: `311,290` bytes
- `content-*.js`: `1,488,435` – `4,055,359` bytes (retained for offline curriculum access)

---

## 5. Files Targeted for Cutover

1. **Phase 1 (Authoritative Feedback DTO):**
   - `backend/contracts/safeDtoSanitizer.js`
   - `backend/services/attemptAuthorityService.js`
   - `backend/tests/protectedApiSecurity.test.js` (or new DTO security test)
2. **Phase 2 (Online-First Submission):**
   - `frontend/src/application/use-cases/SubmitAnswer.js`
   - `frontend/src/application/use-cases/VerifyRepair.js`
   - `frontend/src/hooks/useSessionLoop.js`
3. **Phase 3 (Offline Provisional Evaluation):**
   - `frontend/src/domain/evaluation/offlineProvisionalEvaluator.js`
4. **Phase 4 (Feedback Presentation Adapter):**
   - `frontend/src/components/learn/quiz/TeacherFeedbackView.jsx`
5. **Phase 6 (Protected Import Removal):**
   - `frontend/src/components/learn/DiagnosticPhase.jsx`, `RepairPhase.jsx`, `SpacedRetestPhase.jsx`
   - `frontend/vite.config.js` (chunk config verification)
6. **Phase 7 (Android Version Bump & Release Build):**
   - `android/app/build.gradle` (`versionCode 7`, `versionName "2.4"`)
