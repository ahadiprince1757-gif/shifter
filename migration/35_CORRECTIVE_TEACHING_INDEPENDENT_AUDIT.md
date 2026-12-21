# 35 — Independent Corrective Teaching Implementation Audit (CTA-001)

**Audit ID:** CTA-001  
**Date:** 2026-12-20  
**Repository:** `c:\Users\Admin\OneDrive\Desktop\shifter 2`  
**HEAD Commit:** `4ab4ae1` (`feat: add safe DTO sanitizer and corrective instruction engine for backend API responses`)  
**Working Tree State at Audit:**  
- `M backend/logs/app.log`  
- `M backend/tests/correctiveInstructionEngine.test.js`  
- `?? frontend/src/tests/TeacherFeedbackView.test.jsx`  

**Audit Verdict:** **`PARTIALLY VERIFIED`**

---

## Executive Summary

The Corrective Teaching Engine (`WHERE → WHY → HOW → Corrected Working → Principle to Remember`) is genuinely implemented in `backend/intelligence/esm/diagnostics/response/correctiveInstructionEngine.js`, wired through `backend/intelligence/index.js`, `backend/services/attemptAuthorityService.js`, and `backend/contracts/safeDtoSanitizer.js`, and rendered in the active frontend pipeline (`SubmitAnswer.js` → `useSessionLoop.js` → `FeedbackDisplay.jsx` → `TeacherFeedbackView.jsx`). All executed unit, integration, contract, and component tests pass, and the production frontend bundle (`vite v8.0.16`) contains `0` `.map` files and `0` leaked corrective-engine symbols.

However, independent runtime testing against `evaluateAuthoritativeAttempt` across all 5 subjects exposed **three real runtime/integrity defects** (detailed in Section H) that prevent a full `VERIFIED` verdict:
1. `feedbackDto.diagnosis.status` can report `"insufficient_evidence"` while `feedbackDto.feedback.correctiveInstruction.status` simultaneously reports `"available"` with a correction.
2. Chemistry molar mass working `"23 + 12 + 16\n51"` for `Na2CO3` (without `steps`/`expectedWorking` metadata) returns `correctiveInstruction.status: "insufficient_evidence"` (`0` corrections) instead of diagnosing the omitted subscripts.
3. An English open-ended essay prompt (`questionType: "essay"`) lacking `subjective: true` falls through `EnglishEvaluatorAdapter` and emits `correctiveInstruction.status: "partially_available"` with `"Calculation diverged at step."`.

---

## Section A — File & Path Verification

| Prompt Template Path | Actual Repository Path | Exists | Status |
|---|---|---|---|
| `backend/intelligence/correctiveInstructionEngine.js` | `backend/intelligence/esm/diagnostics/response/correctiveInstructionEngine.js` | Yes | Active (410 lines) |
| `backend/intelligence/index.js` | `backend/intelligence/index.js` | Yes | Active (254 lines) |
| `backend/intelligence/zeroContradictionGate.js` | `backend/intelligence/zeroContradictionGate.js` | Yes | Active (112 lines) |
| `backend/services/safeDtoSanitizer.js` | `backend/contracts/safeDtoSanitizer.js` | Yes | Active (471 lines) |
| `backend/services/attemptAuthorityService.js` | `backend/services/attemptAuthorityService.js` | Yes | Active (491 lines) |
| `backend/intelligence/esm/domain/evaluation/adapters/*` | `backend/intelligence/esm/domain/evaluation/adapters/{English,Math,Chemistry,Physics,Biology}EvaluatorAdapter.js` | Yes | Active |
| `frontend/src/components/learn/TeacherFeedbackView.jsx` | `frontend/src/components/learn/quiz/TeacherFeedbackView.jsx` | Yes | Active (688 lines) |
| `frontend/src/components/learn/quiz/FeedbackDisplay.jsx` | `frontend/src/components/learn/quiz/FeedbackDisplay.jsx` | Yes | Active (779 lines) |
| `frontend/src/application/use-cases/SubmitAnswer.js` | `frontend/src/application/use-cases/SubmitAnswer.js` | Yes | Active (507 lines) |
| `frontend/src/application/use-cases/VerifyRepair.js` | `frontend/src/application/use-cases/VerifyRepair.js` | Yes | Active (131 lines) |
| `frontend/src/hooks/useSessionLoop.js` | `frontend/src/hooks/useSessionLoop.js` | Yes | Active (562 lines) |

---

## Section B — Active Production Call Graph Verification

Verified by direct source inspection (not inferred from `migration/33` or `migration/34`):

1. **Backend Authority Path:**
   - `attemptAuthorityService.js :: evaluateAuthoritativeAttempt` calls `backendIntelligence.buildUnderstandingAndMinimalIntervention(...)` (line 297).
   - `backend/intelligence/index.js :: buildUnderstandingAndMinimalIntervention` calls `buildCorrectiveInstruction(...)` (line 223) and returns `correctiveInstruction` (line 238).
   - `attemptAuthorityService.js` passes `correctiveInstruction` into `buildAuthoritativeFeedbackDto(...)` (lines 331–343).
   - `safeDtoSanitizer.js` runs `sanitizeCorrectiveInstructionForClient(correctiveInstruction)` (line 400) and attaches it at `feedbackDto.feedback.correctiveInstruction`.
   - `attemptAuthorityService.js` runs `validateZeroContradiction(...)` (lines 344–350) before returning `{ evaluation, diagnosis, feedbackDto }`.
2. **Frontend Presentation Path:**
   - `SubmitAnswer.js :: SubmitAnswerUseCase.execute` receives `authorityResponse.feedbackDto` (line 291) and returns `authorityStatus` (`"authoritative"` or `"provisional"`) and `feedbackDto` (lines 484, 492).
   - `useSessionLoop.js` spreads `feedbackRes` into `setFeedback({ ...feedbackRes, ... })` (lines 419–428).
   - `FeedbackDisplay.jsx` passes `feedbackDto={feedback?.feedbackDto || null}` and `authorityStatus={feedback?.authorityStatus || null}` to `<TeacherFeedbackView>` (lines 726–740).
   - `TeacherFeedbackView.jsx` enters the authoritative DTO renderer when `if (feedbackDto && authorityStatus === "authoritative")` (line 229) and renders `WHERE`, `WHY`, `HOW`, `Corrected step`, numbered `StepList`/`StepItem`, `Final answer`, and `PRINCIPLE TO REMEMBER` when `hasCorrective` is true (lines 233–360).
   - Legacy `breakStepIndex` no longer defaults to `parsedStudentSteps.length`; it uses `stepAnalysis?.whereYourWorkingBrokeDown?.stepIndex ?? null` (line 190).

---

## Section C — Corrective Instruction Engine & Evidence Rules

Inspected `backend/intelligence/esm/diagnostics/response/correctiveInstructionEngine.js`:
- `validateCorrectionEvidence(finding, evaluation)` (lines 260–271) enforces: `finding.certainty === "CONFIRMED"`, non-empty `finding.evidenceLocation`, and at least one violated/missing requirement or `isWorkCorrect === false` / `isCorrect === false`.
- `buildCorrectiveInstruction(...)` (lines 273–410) returns:
  - `{ status: "unsupported", corrections: [] }` when `evaluationState === "unsupported_evaluation"`.
  - `{ status: "not_required", corrections: [] }` when `isCorrect && workingStatus !== "invalid"`.
  - `{ status: "insufficient_evidence", corrections: [] }` when no `CONFIRMED` non-deferred findings exist and `PROBABLE`/`INCONCLUSIVE` is present.
  - Subject deterministic builders: `buildChemistryMolarMassSolution`, `buildMathLinearEquationSolution`, `buildPhysicsSpeedSolution`, `buildEnglishCorrection`, `buildBiologyCorrection`, plus `solutionKnowledge?.steps` / `question?.steps` fallback.

---

## Section D — DTO Security Boundary & Zero-Contradiction Gate

- `sanitizeCorrectiveInstructionForClient` (`backend/contracts/safeDtoSanitizer.js` lines 176–220) strips internal `findingId`, `evidenceLocation`, `principleId`, `evidenceIds`, `candidateFindings`, and `expectedAnswer` internals, exposing only `correctionId`, `skillId`, `where { locationType, learnerText }`, `why { explanation }`, `how { correctedStep, steps, finalAnswer }`, `remember`, and `preservedUnderstanding`.
- `validateZeroContradiction` (`backend/intelligence/zeroContradictionGate.js` lines 9–112) checks 4 rules (`CORRECT_ANSWER_MARKED_CONFIRMED_ERROR` / `CORRECT_ANSWER_REQUIRES_REPAIR` / `DTO_INCORRECT_ON_CORRECT_EVALUATION`, `CONFIRMED_DIAGNOSIS_WITHOUT_EVIDENCE`, `UNSUPPORTED_EMITTED_CONFIRMED_DIAGNOSIS` / `UNSUPPORTED_EMITTED_REPAIR`, `REPAIR_RETEST_SKILL_MISMATCH`), **but does not check** consistency between `feedbackDto.diagnosis.status` and `feedbackDto.feedback.correctiveInstruction.status` (see Defect H-1).

---

## Section E & F — Independent 5-Subject Runtime Execution Results

Executed read-only against `evaluateAuthoritativeAttempt({ payload, userId: "audit-u", resolveQuestion, supabase: null })`:

| Case | Subject | Expected Behavior | Observed `isCorrect` / `diagStatus` | Observed `ciStatus` / `corrCount` | Observed Output Summary |
|---|---|---|---|---|---|
| `Chem_CO2_Correct` (`44`, work `12+16*2\n12+32\n44`) | Chemistry | Correct, `not_required`, 0 corrections | `true` / `"correct"` | `"not_required"` / `0` | Pass — no false divergence |
| `Chem_Na2CO3_Wrong` (`51`, work `23 + 12 + 16\n51`) | Chemistry | Incorrect, `available` correction to `106` | `false` / `"insufficient_evidence"` | `"insufficient_evidence"` / `0` | **Gap (H-2)** — no correction emitted |
| `Math_LinearEq_Wrong` (`2x + 5 = 13`, ans `9`, work `2x = 13 + 5\n2x = 18\nx = 9`) | Mathematics | Incorrect, `WHERE` `2x = 13 + 5`, `HOW` `x = 4` | `false` / `"insufficient_evidence"` | `"available"` / `1` | `WHERE`/`WHY`/`HOW` accurate; **`diagStatus` contradiction (H-1)** |
| `Physics_Speed_Wrong` (`100 m in 20 s`, ans `2000 m/s`, work `speed = 100 * 20\nspeed = 2000 m/s`) | Physics | Incorrect, `WHERE` `speed = 100 * 20`, `HOW` `5 m/s` | `false` / `"insufficient_evidence"` | `"available"` / `1` | `WHERE`/`WHY`/`HOW` accurate; **`diagStatus` contradiction (H-1)** |
| `English_SVA_Wrong` (`"The students was reading."` vs `"The students were reading."`) | English | Incorrect, `WHERE` `was`, `WHY` agreement, `HOW` `were` | `false` / `"insufficient_evidence"` | `"available"` / `1` | `WHERE`/`WHY`/`HOW` accurate; **`diagStatus` contradiction (H-1)** |
| `Biology_Seq_Wrong` (`Prophase, Anaphase, Metaphase, Telophase`) | Biology | Incorrect, `WHERE` sequence, `HOW` 4 ordered stages | `false` / `"insufficient_evidence"` | `"available"` / `1` | `WHERE`/`WHY`/`HOW` accurate; **`diagStatus` contradiction (H-1)** |
| `Bare_Wrong_99` (`2x + 5 = 13`, ans `99`, no work) | Mathematics | Incorrect, refuse to invent steps | `false` / `"insufficient_evidence"` | `"insufficient_evidence"` / `0` | Pass — no fabricated steps |
| `Unsupported_Subjective` (`questionType: "essay"`, `"Discuss the poem's tone."`) | English | `unsupported` / `insufficient_evidence` | `false` / `"insufficient_evidence"` | `"partially_available"` / `1` | **Defect (H-3)** — emitted `"Calculation diverged at step."` |

---

## Section G — Offline & Repair Verification Continuity

- `SubmitAnswer.js` (lines 319–357) routes offline submissions to `evaluateOfflineProvisional` and `mapOfflineStateToFeedback` with `authorityStatus: "provisional"`, preventing offline provisional feedback from masquerading as authoritative corrective instruction.
- `TeacherFeedbackView.jsx` (lines 70–94) renders a dedicated `Provisional Offline Feedback` view when `authorityStatus === "provisional"` or `evaluationState === "unsupported_offline_evaluation"`.
- `VerifyRepair.js` (lines 64–66) enforces `validateRetestSkill(retestQuestion, repairPlan, originalDiagnosis)` (`Diagnosed Skill === Repair Skill === Retest Skill`).

---

## Section H — Defects & Gaps Discovered (Not Fixed, Read-Only Audit)

### H-1 (Medium): `feedbackDto.diagnosis.status` contradicts `correctiveInstruction.status`
- **File / Function:** `backend/contracts/safeDtoSanitizer.js` (`buildAuthoritativeFeedbackDto`) & `backend/intelligence/zeroContradictionGate.js` (`validateZeroContradiction`)
- **Evidence:** In `Math_LinearEq_Wrong`, `Physics_Speed_Wrong`, `English_SVA_Wrong`, and `Biology_Seq_Wrong`, `feedbackDto.diagnosis.status` was `"insufficient_evidence"` while `feedbackDto.feedback.correctiveInstruction.status` was `"available"` with `1` correction.
- **Expected:** Either `diagResult.state` is `"DIAGNOSED"` (`diagnosis.status === "confirmed"`) when a confirmed finding backs an `"available"` correction, or `zeroContradictionGate` blocks/reconciles the contradiction.
- **Actual:** Both `"insufficient_evidence"` diagnosis status and `"available"` corrective instruction are emitted together in the same DTO.
- **Impact:** UI state (`feedbackDto.diagnosis.status === "insufficient_evidence"` triggers warning styling in `TeacherFeedbackView.jsx` line 268) contradicts the detailed `HOW TO CORRECT THIS` section rendered immediately below it.

### H-2 (Medium): `Na₂CO₃` Chemistry working `"23 + 12 + 16\n51"` returns `insufficient_evidence` without question `steps`
- **File / Function:** `backend/intelligence/esm/diagnostics/response/correctiveInstructionEngine.js` & `DiagnosticEngine`
- **Evidence:** Running `evaluateAuthoritativeAttempt` on `"Calculate the molar mass of Na2CO3. Use Na = 23, C = 12, O = 16."` with `user_answer: "51"`, `user_work: "23 + 12 + 16\n51"` returned `ciStatus: "insufficient_evidence"`, `corrCount: 0`.
- **Expected:** `buildChemistryMolarMassSolution` should be reachable when Chemistry molar-mass working omits subscripts (`Na2`, `O3`), producing `106 g mol^-1`.
- **Actual:** Because no `CONFIRMED` finding was emitted by `DiagnosticEngine` for that question shape, `buildCorrectiveInstruction` exited at line 298 (`confirmedFindings.length === 0`) before calling `buildChemistryMolarMassSolution`.
- **Impact:** Real Chemistry questions lacking pre-authored `steps`/`expectedWorking` metadata fail to produce `WHERE`/`WHY`/`HOW` corrective teaching for subscript omission errors.

### H-3 (High): Open-ended essay prompt without `subjective: true` emits `"Calculation diverged at step."`
- **File / Function:** `backend/intelligence/esm/domain/evaluation/adapters/EnglishEvaluatorAdapter.js` (line 39) & `correctiveInstructionEngine.js` (lines 343–347)
- **Evidence:** Running `evaluateAuthoritativeAttempt` with `question: { q: "Discuss the poem's tone.", questionType: "essay", subject: "English" }` and `user_answer: "I liked the poem."` returned `evalState: "incorrect"`, `ciStatus: "partially_available"`, `where: { locationType: "whole_response", learnerText: "I liked the poem." }`, `why.explanation: "Calculation diverged at step."`.
- **Expected:** Open-ended essay/subjective prompts without `ans` or `acceptedAnswers` should return `insufficient_evidence` / `unsupported_evaluation` and never emit `"Calculation diverged at step."`.
- **Actual:** `EnglishEvaluatorAdapter` only guards `question.subjective === true`, so `questionType: "essay"` without `subjective: true` is graded incorrect and given a calculation-divergence explanation.
- **Impact:** Learners submitting open-ended English responses receive nonsensical calculation-error feedback.

---

## Section I — Test & Build Verification Table (Independently Executed)

| Check Command | Scope | Result | Exit Code |
|---|---|---|---|
| `node backend/tests/correctiveInstructionEngine.test.js` | Corrective instruction unit + DTO leak checks | `ALL CHECKS PASSED` | `0` |
| `node backend/tests/zeroContradictionIntegrity.test.js` | Zero-contradiction gate checks | `ALL INTEGRITY CHECKS PASSED` | `0` |
| `npm --prefix ./backend test` | 8 backend suites (`security`, `authorityContract`, `attemptAuthority`, `diagnosticAuthority`, `masteryAchievementAuthority`, `adversarial_authority`, `accountDeletion`, `parityCorpus`) | `8/8` suites passed (`0` failures) | `0` |
| `npm --prefix ./frontend run test:node` | 6 frontend node suites (`attemptRepository`, `circuitBreaker`, `domainContracts`, `domainDiagnosticEngine`, `submissionUseCase`, `universalLearningDiagnosis`) | `97/97` assertions passed (`11+13+16+9+16+32`, `0` failures) | `0` |
| `npx --prefix ./frontend vitest run src/tests/TeacherFeedbackView.test.jsx` | `TeacherFeedbackView` rendering (`WHERE`/`WHY`/`HOW`, correct answer, multi-correction/unsupported) | `3/3` tests passed | `0` |
| `npm --prefix ./frontend run build` | Production Vite build (`vite v8.0.16`) | Built in `16.52s`, `498` modules | `0` |
| Bundle inspection (`frontend/dist/assets/`) | `.map` count & protected corrective-engine symbol scan | `0` `.map` files; `0` matches for `buildCorrectiveInstruction`, `correctiveInstructionEngine`, `validateZeroContradiction`, `prioritizeAndSequenceRepairs`, `DiagnosticEngine` | `0` |

---

## Section J — Evidence-Based Conclusion (13 Audit Questions)

1. **Does the corrective engine exist?**
   **Yes.** Implemented in `backend/intelligence/esm/diagnostics/response/correctiveInstructionEngine.js` (`buildCorrectiveInstruction`, `validateCorrectionEvidence`).
2. **Is it connected to the actual authoritative submission flow?**
   **Yes.** `attemptAuthorityService.evaluateAuthoritativeAttempt` → `backend/intelligence/index.js :: buildUnderstandingAndMinimalIntervention` → `buildCorrectiveInstruction` → `safeDtoSanitizer.buildAuthoritativeFeedbackDto` → `zeroContradictionGate.validateZeroContradiction` → `SubmitAnswer.js` → `useSessionLoop.js` → `FeedbackDisplay.jsx` → `TeacherFeedbackView.jsx`.
3. **Does it receive the correct learner response and question?**
   **Yes.** `attemptAuthorityService.js` passes `{ question, studentAnswer: userAnswer, userWork }` into `buildUnderstandingAndMinimalIntervention`, which passes `question` and `{ answer: studentAnswer, work: userWork }` to `buildCorrectiveInstruction`.
4. **Does it identify exact errors?**
   **Partially.** Verified for Math linear equations (`2x = 13 + 5`), Physics speed (`speed = 100 * 20`), English agreement (`was`), and Biology sequence (`Prophase, Anaphase, Metaphase, Telophase`), but **missed** Chemistry `Na2CO3` (`"23 + 12 + 16\n51"`) when `steps`/`expectedWorking` metadata was absent (Defect H-2).
5. **Does it explain why errors are wrong?**
   **Partially.** Subject-specific explanations are accurate where triggered, but an English essay prompt (`questionType: "essay"`) without `subjective: true` emitted `"Calculation diverged at step."` (Defect H-3).
6. **Does it demonstrate the correct method?**
   **Partially.** Generates deterministic step-by-step `HOW` solutions and final answers for supported Math, Physics, English, Biology, and `Na2CO3` (when confirmed), but returns `0` corrections on `Na2CO3` without a `CONFIRMED` upstream finding (Defect H-2).
7. **Does it preserve correct learner work?**
   **Yes.** `understandingPreservation.js :: buildUnderstandingProfile` tracks `demonstratedUnderstanding`, `unresolvedUnderstanding`, `unprovenUnderstanding`, and `failedUnderstanding`, and `correctiveInstruction` attaches `preservedUnderstanding` without overwriting valid work.
8. **Does it support all five subjects through actual deterministic procedures?**
   **Partially.** Dedicated deterministic procedures exist for Chemistry molar mass, Math linear equations, Physics speed, English word-level grammar/agreement, and Biology sequence/terminology, with canonical `question.steps` fallback; coverage is bounded to those specific question shapes.
9. **Does the learner actually see the correction?**
   **Yes (for supported authoritative responses).** `FeedbackDisplay.jsx` passes `feedbackDto` and `authorityStatus` to `TeacherFeedbackView.jsx`, which renders `WHERE`, `WHY`, `HOW`, `Corrected step`, numbered `StepList`, `Final answer`, and `PRINCIPLE TO REMEMBER`, with `TeacherFeedbackView.test.jsx` (`3/3` passed) verifying rendered markup. However, `feedbackDto.diagnosis.status === "insufficient_evidence"` alongside `correctiveInstruction.status === "available"` creates a UI status contradiction (Defect H-1).
10. **Does the retest verify the original diagnosed skill?**
    **Yes.** `VerifyRepair.js` enforces `validateRetestSkill(retestQuestion, repairPlan, originalDiagnosis)` (`Diagnosed Skill === Repair Skill === Retest Skill`).
11. **Are unsupported cases handled honestly?**
    **Partially.** Bare wrong answers (`99`) return `insufficient_evidence` without fabricating steps, but `questionType: "essay"` without `subjective: true` fell through to `"partially_available"` with `"Calculation diverged at step."` (Defect H-3).
12. **Is the proprietary engine protected from frontend extraction?**
    **Yes (for the corrective & authoritative diagnostic pipeline).** `0` `.map` files and `0` matches for `buildCorrectiveInstruction`, `correctiveInstructionEngine`, `validateZeroContradiction`, `prioritizeAndSequenceRepairs`, and `DiagnosticEngine` were found in `frontend/dist/assets/*.js`.
13. **Does the production build preserve the intended architecture?**
    **Yes.** `npm --prefix ./frontend run build` succeeded (`vite v8.0.16`, `498` modules, `0` source maps) with offline provisional evaluation cleanly separated from the backend authoritative corrective engine.
