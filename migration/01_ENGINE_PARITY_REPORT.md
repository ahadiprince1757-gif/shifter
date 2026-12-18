# 01 — JavaScript vs. Python Engine Parity Report

| Capability | Active JavaScript (`frontend/src/` -> `backend/intelligence/`) | Python (`engine/`) | Equivalent? | Active Runtime | Decision |
|---|---|---|---|---|---|
| **Evaluation** | `UniversalEvaluationCoordinator`, 5 adapters (`Math`, `Chem`, `Phys`, `Eng`, `Bio`), `grader.js`, `stepEvaluator.js`, `SequenceAnalyzer.js` | `engine/core/reasoning.py` (basic arithmetic/BODMAS/rate checks) | **No** (JS far more complete) | **JavaScript** | Keep & migrate JS to backend |
| **Evidence Extraction** | `universalEvidenceExtractor.js`, `quantityUnitNormalizer.js`, `claimNegationParser.js`, Dexie `local_attempt_evidence` | `engine/core/parser.py`, `evidence.py` | **No** (Python lacks source separation & actions) | **JavaScript** | Keep JS; split client capture vs server interpretation |
| **Error Classification & Misconceptions** | `DiagnosticEngine.js`, `StrategyRegistry`, `misconceptionRegistry.js`, `subjectMisconceptions.js` | `engine/core/errors.py`, `knowledge/misconceptions.py` | **Partial** (Python has 2–3 math patterns) | **JavaScript** | Migrate JS diagnostic core to backend |
| **Feedback Synthesis** | `feedbackDecisionEngine.js` + `responseSynthesizer.js` (`universalFeedback`) | `engine/response/synthesizer.py` (template dict) | **Partial** (JS has compression & quality validator) | **JavaScript** | Migrate JS feedback engine to backend |
| **Repair & Verification** | `UniversalRepairOrchestrator.js`, `repairInterventionSelector.js`, `VerifyRepair.js`, `RepairVerificationContract.js` | `engine/repair/planner.py`, `verifier.py` | **No** (JS enforces skill-invariant & evidenceContext) | **JavaScript** | Migrate JS repair/mastery authority to backend |
| **Tests Executed** | `91/91` Node + `8/8` Backend + Phase 1–4 Vitest | `engine/tests/test_engine.py` (`pytest` not installed) | — | **JavaScript** | Retire/archive `engine/` after Phase 3–4 |
