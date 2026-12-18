# 00 — Migration Readiness & Execution Baseline

**Project Root:** `C:\Users\Admin\OneDrive\Desktop\shifter 2`  
**Phase:** 0 — Baseline (Read-Only, Zero Production Code Modifications)

---

## 1. Verified Execution Architecture

### Frontend / Android APK (`frontend/`)
- **Active Runtime:** All React UI, Dexie (`ShifterLocalDB_v2`, v24), `SubmitAnswerUseCase`, `UniversalEvaluationCoordinator`, 5 subject adapters, `stepEvaluator.js`, `SequenceAnalyzer.js`, `grader.js`, `universalEvidenceExtractor.js`, `DiagnosticEngine.js`, `misconceptionRegistry.js`, `feedbackDecisionEngine.js`, `responseSynthesizer.js`, `UniversalSessionOrchestrator.js`, `OfflineSkillGraph.js`, `UniversalRepairOrchestrator.js`, `VerifyRepairUseCase`, and `OutboxWorker` / `SupabaseOutboxTransport` are bundled into `frontend/dist/` and shipped inside the Capacitor Android APK.
- **Bundled Curriculum:** `frontend/src/data/{biology,chemistry,computer,english,math,physics}.js` (`1.9 MB` – `4.7 MB` per subject) and `curriculum.json` are chunked into `dist/assets/content-*.js` by `frontend/vite.config.js`.

### Node.js / Express Backend (`backend/`)
- **Active Runtime:** `backend/app.js` + `backend/routes/authorityRoutes.js` expose `/api/authority/attempt`, `/api/authority/mistake`, `/api/authority/verify-repair`, `/api/authority/reconcile-mastery`, and `/api/authority/achievements`.
- **Critical Coupling:** [backend/services/diagnosticAuthorityService.js](file:///c:/Users/Admin/OneDrive/Desktop/shifter%202/backend/services/diagnosticAuthorityService.js) dynamically imports `frontend/src/domain/diagnostics/engine/DiagnosticEngine.js` and `frontend/src/utils/grader.js` via `pathToFileURL(...)`. Thus, the backend is **coupled to frontend source files**, while the same proprietary rules are shipped to Android users.
- **Authoritative Server Persistence:** Backend overrides client `is_correct`, `score`, `diagnosis`, `mastery`, and `achievements` using Supabase service-role/JWT-verified RPCs and server-side canonical questions (`backend/data/`).

### Python Engine (`engine/`)
- **Runtime Status:** Standalone FastAPI service (`engine/api/main.py`, `engine/orchestrator.py`, `engine/response/synthesizer.py`).
- **Active Callers:** **Zero** callers in `frontend/` or `backend/`. Not deployed into the Android APK or Express authority pipeline.

---

## 2. IP Exposure Summary (Baseline)

- **CRITICAL Exposure:** `DiagnosticEngine.js`, `misconceptionRegistry.js`, `subjectMisconceptions.js`, `stepEvaluator.js`, `SequenceAnalyzer.js`, `feedbackDecisionEngine.js`, `grader.js`, `universalEvidenceExtractor.js`, and all 5 subject adapters are compiled into `frontend/dist/assets/` (minified JS only, recoverable via static analysis).
- **HIGH Exposure:** `OfflineSkillGraph.js`, `repairInterventionSelector.js`, and bundled question answers/steps in `frontend/src/data/*.js`.
- **LOW / KEEP LOCAL:** React UI (`components/`), Dexie (`db.js`), `OutboxWorker.js`, `AttemptRepository.js`, `MistakeRepository.js`, `CurriculumContext.js`, and `UniversalSessionOrchestrator.js` state machine.

---

## 3. Baseline Latency & Scale Observations

- **Local Frontend Evaluation + Diagnosis:** Sub-second synchronous/local execution in JS (Vitest unit/E2E suites execute individual submissions in ~10–50ms; `stepEvaluator` and `DiagnosticEngine` require zero network calls).
- **Frontend Curriculum Footprint:** Raw JS subject data files total ~`19.5 MB` across 6 subjects (`biology.js`: 4.63 MB, `computer.js`: 4.77 MB, `chemistry.js`: 3.39 MB, `physics.js`: 2.79 MB, `english.js`: 2.05 MB, `math.js`: 1.93 MB).
- **Backend Authority Suite:** 8 Node authority/security/parity test suites execute in ~2m22s total (including Express route & parity corpus checks across 6 subjects).
