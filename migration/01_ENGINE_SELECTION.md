# 01 — Authoritative Engine Selection

**Decision:** **Option B/C — Active JavaScript Engine Selected as Authoritative Backend Engine** (`backend/intelligence/`).  
**Status:** Controlled backend interface created at `backend/intelligence/index.js`; `backend/services/diagnosticAuthorityService.js` decoupled from direct `DiagnosticEngine.js` / `grader.js` imports.

---

## 1. Selection Rationale

1. **Completeness & Five-Subject Coverage:** The JavaScript engine (`UniversalEvaluationCoordinator`, 5 subject adapters, `stepEvaluator.js`, `SequenceAnalyzer.js`, `DiagnosticEngine.js`, `misconceptionRegistry.js`, `feedbackDecisionEngine.js`) covers Mathematics, Chemistry, Physics, English, and Biology with step-level error localization. The Python `engine/` covers only a subset of math/physics rate and BODMAS rules.
2. **Contract Compatibility:** The JavaScript engine natively produces `EvaluationResultContract`, `EvidenceBundleContract`, `LearningDiagnosisContract`, and `RepairVerificationContract` (`Diagnosed Skill ≡ Repair Skill ≡ Retest Skill`). Python `engine/` uses incompatible schemas and dotted skill IDs (`math.rate.average_speed`).
3. **Production Deployment & Risk:** The Node.js/Express backend (`backend/app.js`) already runs in production without a separate Python/FastAPI worker. Selecting JavaScript avoids maintaining two runtimes and eliminates cross-process serialization latency.
4. **Verified Test Coverage:** JavaScript engine has `91/91` Node contract tests, `8/8` backend authority/security suites, and all Phase 1–4 Vitest suites passing; Python `pytest` is not even installed in the environment.

---

## 2. Controlled Backend Engine Interface (`backend/intelligence/index.js`)

- `evaluateSubmission(request)`
- `buildEvidence({ submission, question, evaluation })`
- `diagnoseSubmission({ submission, question, evaluation })`
- `generateFeedback(diagnosis)`
- `createRepairPlan({ question, diagnosis, studentAnswer, subject, chapter, topic })`
- `verifyIndependentRetest({ repairPlan, retestQuestion, originalDiagnosis, studentAnswer, userWork, retestSubmissionId, evidenceContext })`

Phases 3–4 will physically relocate the proprietary modules into `backend/intelligence/` so `frontend/src/` is no longer imported at runtime.
