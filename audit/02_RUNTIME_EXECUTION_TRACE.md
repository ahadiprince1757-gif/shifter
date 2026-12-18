# 02 — Actual Runtime Execution Trace

**Audit Policy:** Traced directly from source code in `frontend/`, `backend/`, and `engine/`.

---

## 1. End-to-End Runtime Execution Diagram

```text
[1-3. Question Load & Response Capture — LOCAL / OFFLINE]
LearnFlow.jsx -> useSessionLoop.js (frontend/src/hooks/useSessionLoop.js)
  ├─ Reads bundled/cached question from frontend/src/data/*.js or Dexie db.topics
  ├─ Wraps question via getVerifiedQuestionWithOptions() (mcqVerifier.js)
  └─ Captures answer, work, confidence, timeSpentSeconds in React state

[4. Submission & Pre-Evaluation Persistence — LOCAL / OFFLINE]
useSessionLoop.submitAnswer() -> submitAnswerUseCase.execute() (SubmitAnswer.js)
  ├─ Creates SubmissionEntity (originalResponse frozen)
  └─ AttemptRepository.saveAttemptLocally() -> Dexie db.local_attempts (status: CAPTURED)

[5-6. Evaluation — LOCAL / OFFLINE (Authoritative in Client UX)]
SubmitAnswer.js -> universalEvaluationCoordinator.evaluate()
  ├─ EvaluatorRegistry selects adapter (Math / Chemistry / Physics / English / Biology)
  ├─ Adapter invokes grader.js (evaluateAnswer) + stepEvaluator.js (evaluateWorkingSteps)
  └─ UniversalEvaluationCoordinator runs SequenceAnalyzer (analyzeActionSequence)

[7-10. Evidence, Diagnosis & Feedback — LOCAL / OFFLINE]
SubmitAnswer.js -> DiagnosticEngine.diagnose()
  ├─ universalEvidenceExtractor.buildEvidenceBundle() (source-separated EvidenceBundle)
  ├─ Arbitrates StrategySelector + misconceptionRegistry.findKnownMisconception()
  └─ feedbackDecisionEngine.decideUniversalFeedback() via responseSynthesizer.synthesizeHumanResponse()

[11. Repair Selection & Local Persistence — LOCAL / OFFLINE]
SubmitAnswer.js -> repairInterventionSelector.createRepairPlan()
  ├─ AttemptRepository.recordCompletedAttempt() -> local_attempts + sync_outbox
  ├─ AttemptRepository.recordEvidenceRecords() -> local_attempt_evidence (Dexie v24)
  └─ MistakeRepository.saveMistake() -> user_mistakes + sync_outbox

[12-14. Correction, Retest & Verification — LOCAL / OFFLINE]
useSessionLoop.executeRepair() -> selectRepairIntervention() -> sets activeQuestion = probe
useSessionLoop.submitAnswer() (with isRepairing=true)
  ├─ SubmitAnswerUseCase.execute() evaluates & logs retest submission
  └─ VerifyRepairUseCase.execute() -> universalEvaluationCoordinator.evaluate()
       └─ Enforces Diagnosed Skill === Repair Skill === Retest Skill -> MistakeRepository.resolveMistake()

[15-16. Background Synchronisation & Server Re-Evaluation — REMOTE / ONLINE ONLY]
OutboxWorker.flushForUser() -> SupabaseOutboxTransport.deliver()
  ├─ Direct Supabase RPCs / upserts (progress, spaced_reviews, mistakes) OR
  └─ Express backend POST /api/authority/attempt, /mistake, /verify-repair
       ├─ authenticateWritableRequest() verifies Supabase JWT
       ├─ attemptAuthorityService.gradeCanonicalQuestion() re-grades against server question
       └─ diagnosticAuthorityService dynamically imports frontend DiagnosticEngine.js & grader.js!
```

---

## 2. Stage-by-Stage Execution & Trust Table

| Stage | Executing Function & File | Local vs. Remote | Requires Internet? | Crosses Network | Trusted or Recalculated? |
|---|---|---|---|---|---|
| 1. Question loading | `contentLoader.js` / `curriculumRepo.js` | Local (APK bundle / Dexie) | No | None (except optional hydration) | Local copy used directly |
| 2–4. Capture & pre-eval save | `useSessionLoop.js` → `SubmitAnswer.js` → `AttemptRepository.saveAttemptLocally` | Local | No | None | Preserved locally as `PROVISIONAL_CLIENT` |
| 5–6. Evaluation & step analysis | `UniversalEvaluationCoordinator.evaluate` → `adapters/*` → `grader.js` + `stepEvaluator.js` | Local (also re-run on backend on sync) | No | None during attempt | Provisional locally; **recalculated** by backend on `/api/authority/attempt` |
| 7–9. Evidence, diagnosis & skill ID | `DiagnosticEngine.diagnose` → `universalEvidenceExtractor.js` → `misconceptionRegistry.js` | Local (also re-run on backend on sync) | No | None during attempt | Provisional locally; **overridden** by backend on `/api/authority/mistake` |
| 10. Feedback selection | `feedbackDecisionEngine.decideUniversalFeedback` via `responseSynthesizer.js` | Local | No | None | Client-rendered directly in `TeacherFeedbackView.jsx` |
| 11. Repair selection | `repairInterventionSelector.createRepairPlan` | Local | No | None | Client-only (`RepairPhase.jsx` disconnected; `useSessionLoop` uses `selectRepairIntervention`) |
| 12–14. Retest & verification | `VerifyRepairUseCase.execute` → `UniversalEvaluationCoordinator.evaluate` | Local (also re-verified on backend) | No | None during retest | Provisional locally; **re-verified** against `SERVER_VERIFIED` attempt on `/api/authority/verify-repair` |
| 15–16. Sync & mastery | `OutboxWorker` → `SupabaseOutboxTransport` → `authorityRoutes.js` | Remote | Yes | Submission, answer, work, provisional diagnosis | Backend recalculates `is_correct`, `diagnosis`, `mastery`, and `achievements` |

---

## 3. Python Engine Runtime Investigation (`engine/`)

- **Is the Python engine called by `frontend/` or `backend/`?** **No.** Searching `frontend/src/` and `backend/` for `/api/v1/diagnose`, `/api/v1/verify-retest`, and `TixarEngine` returned **zero callers**.
- **How does the Node Express backend actually run diagnosis?** [backend/services/diagnosticAuthorityService.js](file:///c:/Users/Admin/OneDrive/Desktop/shifter%202/backend/services/diagnosticAuthorityService.js#L24-L58) uses `import(pathToFileURL(...))` to dynamically load the **JavaScript** `frontend/src/domain/diagnostics/engine/DiagnosticEngine.js` and `frontend/src/utils/grader.js` directly into Node.
- **Conclusion:** At runtime, **only the JavaScript engine is active** (both in the Android/Capacitor frontend and in the Node Express backend). The Python `engine/` package is a standalone, uncalled parallel implementation.
