# 10 — Final Regression Validation Report

**Date:** 2026-12-18  
**Policy:** Exact observed post-edit test counts only.

---

## 1. Backend Authority, Security & Migration Suites (`0` Failures)

- **`node backend/tests/protectedApiSecurity.test.js`:** ALL CHECKS PASSED
- **`node backend/tests/curriculumProtection.test.js`:** ALL CHECKS PASSED
- **`node backend/tests/evaluationMigration.test.js`:** ALL CHECKS PASSED
- **`node backend/tests/diagnosticCoreMigration.test.js`:** ALL 6 CASES PASSED (5 subjects + inconclusive)
- **`node backend/tests/contractBoundaries.test.js`:** ALL CHECKS PASSED
- **`npm --prefix ./backend test` (8 suites):** ALL PASSED (`security.test.js` 13/13, `authorityContract.test.js`, `attemptAuthority.test.js`, `diagnosticAuthority.test.js`, `masteryAchievementAuthority.test.js`, `adversarial_authority.test.js`, `accountDeletion.test.js`, `parityCorpus.test.js`)

## 2. Frontend Node Contract Suites (`91/91` Assertions Passed, `0` Failures)

- **`npm --prefix ./frontend run test:node`:**
  - `attemptRepository.test.js`: 11 passed, 0 failed
  - `circuitBreaker.test.js`: 13 passed, 0 failed
  - `domainContracts.test.js`: 16 passed, 0 failed
  - `domainDiagnosticEngine.test.js`: 9 passed, 0 failed
  - `submissionUseCase.test.js`: 10 passed, 0 failed
  - `universalLearningDiagnosis.test.js`: 32 passed, 0 failed

## 3. Targeted Vitest Architecture, Diagnostic, Offline & Sync Suites (`16/16` Files, `91/91` Tests Passed)

- `curriculumContext.test.js` (4)
- `universalSessionOrchestrator.test.js` (4)
- `topicIndependentDiagnosis.test.js` (3)
- `offlineSkillGraph.test.js` (4)
- `universalRepairOrchestrator.test.js` (2)
- `phase3EndToEndValidation.test.js` (5 — Mathematics, Chemistry, Physics, English, Biology)
- `stepErrorIdentification.test.js` (5)
- `universalEvaluationFramework.test.js` (8)
- `universalEvidenceModel.test.js` (4)
- `universalFeedback.test.js` (5)
- `diagnosticMatrixP1.test.js` (10)
- `stepEvaluator.test.js` (8)
- `reasoningGrader.test.js` (7)
- `repairVerification.test.js` (12)
- `phase3cCloseout.test.js` (9 — offline outbox atomicity, retry, quarantine, hydration)
- `spacedRepoNextAction.test.js` (1)

## 4. Known Unchanged Baseline Gaps
- **Python `engine/tests/test_engine.py`:** Not executed (`pytest` not installed in environment; Python engine retired from active runtime in Phase 1).
- **Pre-existing Legacy Vitest Failures (from Phase 0 baseline):** 8 legacy assertions in `diagnosticEngine.test.js` (4), `teacherDiagnoser.test.js` (3), and `offline_first_content.test.js` (1 computer-topic lookup) remain outside the migration scope and were not introduced by these changes.
