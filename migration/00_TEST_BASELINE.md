# 00 — Test Baseline

**Recorded:** 2026-12-17  
**Policy:** Executed directly against current workspace; zero modifications made.

---

## 1. Frontend Vitest Suite (`npm --prefix ./frontend test`)

- **Command:** `npm --prefix ./frontend test` (`vitest run` using `frontend/vite.config.js`)
- **Result:** **32 passed, 3 failed (35 test files)** | **242 passed, 8 failed (250 tests)** | Duration: `86.82s`
- **All Phase 1–4 Architecture, Evidence, Evaluation, Feedback, Repair, Session & Sync Suites:** **PASSED** (`curriculumContext`, `universalSessionOrchestrator`, `topicIndependentDiagnosis`, `offlineSkillGraph`, `universalRepairOrchestrator`, `phase3EndToEndValidation`, `stepErrorIdentification`, `universalEvaluationFramework`, `universalEvidenceModel`, `universalFeedback`, `diagnosticMatrixP1`, `stepEvaluator`, `reasoningGrader`, `repairVerification`, `phase3cCloseout`, `spacedRepoNextAction`, `phase2AccountDeletion`, etc.).
- **Pre-existing Legacy Failures (3 files, 8 tests):**
  1. `src/tests/diagnosticEngine.test.js` (4 failed): Legacy assertions expecting `grader.evaluateAnswer()` to populate `res.teacherDiagnosis` directly (decoupled in Phase 2B.2 so `DiagnosticEngine` owns diagnosis in `SubmitAnswerUseCase`) + gibberish classification expectation.
  2. `src/tests/teacherDiagnoser.test.js` (3 failed): Legacy `teacherDiagnoser.js` assertions (`result.evidence.confidence` undefined, `"inconclusive_reasoning"` vs `"unclassified_deviation"`).
  3. `src/tests/offline_first_content.test.js` (1 failed of 9): `retrieves Computer Science topic from bundled chunk` returned `null` for `("computer", "basics", "Data vs...")`.

---

## 2. Frontend Standalone Node Contract Suites (`npm --prefix ./frontend run test:node`)

- **Result:** **6 suites passed, 0 failed (91/91 assertions)** | Duration: `43s`
  - `attemptRepository.test.js`: 11 passed, 0 failed
  - `circuitBreaker.test.js`: 13 passed, 0 failed
  - `domainContracts.test.js`: 16 passed, 0 failed
  - `domainDiagnosticEngine.test.js`: 9 passed, 0 failed
  - `submissionUseCase.test.js`: 10 passed, 0 failed
  - `universalLearningDiagnosis.test.js`: 32 passed, 0 failed

---

## 3. Backend Authority & Security Suites (`npm --prefix ./backend test`)

- **Result:** **8 suites passed, 0 failed** | Duration: `2m22s`
  - `security.test.js`: 13 passed, 0 failed
  - `authorityContract.test.js`: ALL CHECKS PASSED
  - `attemptAuthority.test.js`: ALL CHECKS PASSED
  - `diagnosticAuthority.test.js`: ALL CHECKS PASSED
  - `masteryAchievementAuthority.test.js`: ALL CHECKS PASSED
  - `adversarial_authority.test.js`: ALL 6 ADVERSARIAL VECTORS BLOCKED
  - `accountDeletion.test.js`: ALL PHASE 2 & 2A CHECKS PASSED
  - `parityCorpus.test.js`: ALL CHECKS PASSED

---

## 4. Python Engine Tests (`engine/tests/test_engine.py`)

- **Result:** **NOT EXECUTED** (`Python 3.11.0a4` is present, `No module named pytest`).
