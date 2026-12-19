# 23 — Universal Feedback Architecture Audit (Phase 0)

**Date:** 2026-12-19  
**Note on Migration Numbering:** `migration/00_*` through `migration/22_*` are already occupied by Phases 1–2; this programme continues from `23_`.

---

## 1. Existing Backend & Intelligence Assets

- **`backend/intelligence/index.js` & `backend/intelligence/esm/`:**
  - `UniversalEvaluationCoordinator.js` + 5 adapters (`MathEvaluatorAdapter`, `ChemistryEvaluatorAdapter`, `PhysicsEvaluatorAdapter`, `EnglishEvaluatorAdapter`, `BiologyEvaluatorAdapter`).
  - `DiagnosticEngine.js` (now preserves pre-arbitration `candidateFindings`).
  - `multiErrorEngine.js` (grouping, dependency analysis, prioritization, repair sequencing).
  - `counterExampleGenerator.js` (concrete counter-examples & observable-working contrasts).
  - `understandingPreservation.js` (`demonstratedUnderstanding`, `unresolvedUnderstanding`, `unprovenUnderstanding`, `failedUnderstanding`).
  - `minimalInterventionPlanner.js` (12 intervention levels preserving `Diagnosed Skill === Repair Skill === Retest Skill`).
  - `learnerHistoryContext.js` (user-scoped, `submission_id`-deduplicated `(skillId, errorPattern)` history).
  - `communicationTemplates.js` + `feedbackDecisionEngine.js` + `responseSynthesizer.js`.
- **`backend/contracts/safeDtoSanitizer.js` & `backend/services/attemptAuthorityService.js`:**
  - Builds `feedbackDto` from explicitly allowlisted fields and strips internal `evidence`, `candidateFindings`, `analysis`, `ans`, `evaluationCriteria`, `misconceptionRegistry`, `ruleWeights`, `expectedAnswer`, `findingId`, `dependencyIds`, `evidenceReferences`, and `cycleDetected`.
- **`backend/services/canonicalContentService.js`:**
  - Resolves canonical questions from `frontend/src/data/<subject>.js` for zero-drift server evaluation.

---

## 2. Existing Frontend Presentation & Offline Assets

- **`frontend/src/components/learn/quiz/TeacherFeedbackView.jsx` & `FeedbackDisplay.jsx`:**
  - Already renders `authority_rejected`, `provisional`, `universalFeedback`, and fallback teaching sections.
  - **Gaps identified:**
    1. Does not yet render the unified 9-section Universal Feedback structure (`demonstratedUnderstanding` vs `unprovenUnderstanding`, `counterExample` side-by-side comparison, `repairSequence`, `historyContext`, `instructionalSolution`, `contentFormat`-aware formatting).
    2. `feedbackDto` does not yet include structured `instructionalSolution` (explicitly distinguishing `"complete"`, `"partial"`, and `"unavailable"` solution content without manufacturing missing steps) or `contentFormat`.
    3. `safeDtoSanitizer.js` does not yet forward `missingRequirements` and `unprovenUnderstanding` cleanly for every state.
- **Offline Continuity:** `SubmitAnswer.js`, `VerifyRepair.js`, `offlineProvisionalEvaluator.js`, `AttemptRepository.js` (Dexie v24), and `SupabaseOutboxTransport.js` remain intact and separate provisional local checks from server-authoritative diagnoses.

---

## 3. Target Implementation Sequence

1. **Phases 1–3 (`24_QUESTION_CONTRACTS_AND_EVALUATION.md`):** Question requirement & solution extraction (`instructionalSolution` + `contentFormat` classification) and 5-subject evaluation completeness check.
2. **Phases 4–5 (`25_SOLUTION_ENGINE_AND_UNIFIED_DTO.md`):** Extend `safeDtoSanitizer.js` (`buildAuthoritativeFeedbackDto`) with `instructionalSolution`, `contentFormat`, `missingRequirements`, and `demonstratedUnderstanding`/`unprovenUnderstanding` across all states, verified with recursive security checks.
3. **Phases 6–7 (`26_GLOBAL_FEEDBACK_INTERFACE.md`):** Upgrade `TeacherFeedbackView.jsx` into the unified 9-section Global Feedback Interface supporting all `contentFormat` types and responsive mobile rendering, connected to repair & retest.
4. **Phases 8–9 (`27_FIVE_SUBJECT_GLOBAL_BENCHMARK.md`, `28_UNIVERSAL_FEEDBACK_RELEASE_REPORT.md`):** Comprehensive 5-subject benchmark + full backend/frontend regression + Vite production build verification.
