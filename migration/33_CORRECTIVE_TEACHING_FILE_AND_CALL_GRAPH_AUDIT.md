# 33 — Corrective Teaching File & Call Graph Audit (Phase 0)

**Date:** 2026-12-19  
**Repository:** `c:\Users\Admin\OneDrive\Desktop\shifter 2` (`main`)

---

## 1. Active Runtime Call Graph (Verified)

```text
QuizPhase.jsx
  └─> FeedbackDisplay.jsx (receives `feedback` from useSessionLoop.js / SubmitAnswer.js)
        └─> TeacherFeedbackView.jsx (was receiving `diagnosis={teacherDiagnosis}` ONLY, dropping `feedback.feedbackDto` and `feedback.authorityStatus`)
```

Backend pipeline:
```text
attemptAuthorityService.js :: evaluateAuthoritativeAttempt({ payload, userId, resolveQuestion, supabase })
  ├─> backendIntelligence.evaluateSubmission({ submission, question, evaluatorVersion })
  ├─> backendIntelligence.diagnoseSubmission({ submission, question, evaluation })
  ├─> backendIntelligence.createRepairPlan({ question, diagnosis, studentAnswer, subject, chapter, topic })
  ├─> backendIntelligence.buildUnderstandingAndMinimalIntervention(...)
  ├─> safeDtoSanitizer.js :: buildAuthoritativeFeedbackDto(...)
  └─> zeroContradictionGate.js :: validateZeroContradiction(...)
```

---

## 2. Exact Root Cause of the Reported CO₂ UI Defect

1. **`FeedbackDisplay.jsx` (lines 726–738):** Passed `diagnosis={teacherDiagnosis}` (`feedback.diagnosis`) to `TeacherFeedbackView`, omitting `feedback.feedbackDto` and `feedback.authorityStatus`. As a result, `TeacherFeedbackView`'s authoritative DTO renderer (`if (feedbackDto && authorityStatus === "authoritative")`) never executed in the live UI.
2. **`TeacherFeedbackView.jsx` (legacy fallback path):**
   - Defaulted `breakStepIndex` to `parsedStudentSteps.length`, blaming the last line (`44 ← Where working diverged`) even when no step breakdown existed.
   - Printed `"Step 1 was valid: 12+16*2. Step 2 was valid: 12+32."` followed by `"The calculation diverged from the expected result."` without showing WHERE, WHY, or HOW.
3. **Missing Corrective Instruction Engine:** Backend intelligence lacked a dedicated `correctiveInstructionEngine.js` returning structured `{ status, corrections: [{ findingId, skillId, where, why, how, remember }] }` with subject-specific deterministic solution procedures (e.g., Chemistry molar mass `Na₂CO₃` / `CO₂`, Mathematics linear equations, Physics speed/units, English subject-verb agreement/tense, Biology sequences/concepts).

---

## 3. Existing Files & Signatures Audited

| File | Active Export / Signature | Caller(s) |
|---|---|---|
| `backend/intelligence/index.js` | `evaluateSubmission`, `diagnoseSubmission`, `buildUnderstandingAndMinimalIntervention`, `createRepairPlan`, `verifyIndependentRetest` | `attemptAuthorityService.js`, `diagnosticAuthorityService.js` |
| `backend/intelligence/esm/diagnostics/response/feedbackDecisionEngine.js` | `decideUniversalFeedback({ state, evidence, diagnosis, repair, question, skill, expectedAnswer, evaluation })` | `responseSynthesizer.js` |
| `backend/intelligence/esm/diagnostics/response/counterExampleGenerator.js` | `buildCounterExampleAndContrast({ diagnosis, evidence, evaluation, question, studentAnswer, userWork, expectedAnswer })` | `feedbackDecisionEngine.js` |
| `backend/intelligence/esm/diagnostics/response/understandingPreservation.js` | `buildUnderstandingProfile({ diagnosis, evaluation, evidence, question, studentAnswer, userWork })` | `backend/intelligence/index.js` |
| `backend/intelligence/esm/diagnostics/response/minimalInterventionPlanner.js` | `planMinimalIntervention({ diagnosis, evaluation, understanding, repairPlan, question })` | `backend/intelligence/index.js`, `multiErrorEngine.js` |
| `backend/intelligence/esm/diagnostics/response/multiErrorEngine.js` | `prioritizeAndSequenceRepairs({ findings, diagnosis, evaluation, evidence, understanding, repairPlan, question, skillGraph })` | `backend/intelligence/index.js` |
| `backend/contracts/safeDtoSanitizer.js` | `buildAuthoritativeFeedbackDto({ ... })` | `attemptAuthorityService.js` |
| `backend/services/attemptAuthorityService.js` | `evaluateAuthoritativeAttempt({ payload, userId, resolveQuestion, supabase })` | `authorityRoutes.js` |
| `frontend/src/components/learn/quiz/FeedbackDisplay.jsx` | `FeedbackDisplay({ feedback, ... })` | `QuizPhase.jsx` |
| `frontend/src/components/learn/quiz/TeacherFeedbackView.jsx` | `TeacherFeedbackView({ diagnosis, ... })` | `FeedbackDisplay.jsx` |
| `frontend/src/application/use-cases/SubmitAnswer.js` | `SubmitAnswerUseCase.execute(...)` | `useSessionLoop.js` |
| `frontend/src/application/use-cases/VerifyRepair.js` | `VerifyRepairUseCase.execute(...)` | `useSessionLoop.js` |
