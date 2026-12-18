# 03 — Diagnostic Core Migration

**Status:** Complete  
**Backend-Owned Core:** `backend/intelligence/esm/` (`package.json` with `"type": "module"`), loaded exclusively via [backend/intelligence/index.js](file:///c:/Users/Admin/OneDrive/Desktop/shifter%202/backend/intelligence/index.js).

---

## 1. Migrated Components (Now Owned by `backend/intelligence/esm/`)

- **Diagnostic Engine & Strategies:** `domain/diagnostics/engine/DiagnosticEngine.js`, `StrategyRegistry.js`, `StrategySelector.js`, `strategies/{AlgebraicEquationStrategy,ArithmeticReductionStrategy,NumberClassificationStrategy}.js`
- **Misconception Knowledge Registry:** `diagnostics/knowledge/{misconceptionRegistry,subjectMisconceptions}.js`
- **Adaptive Feedback Decision & Synthesis:** `diagnostics/response/{feedbackDecisionEngine,responseSynthesizer}.js`
- **Evidence Interpretation:** `diagnostics/evidence/{universalEvidenceExtractor,quantityUnitNormalizer,claimNegationParser}.js`
- **Evaluation & Contracts:** `domain/evaluation/*`, `domain/contracts/*`, `utils/grader.js`, `utils/repairInterventionSelector.js`

## 2. Isolation Verification

- [backend/intelligence/index.js](file:///c:/Users/Admin/OneDrive/Desktop/shifter%202/backend/intelligence/index.js) now resolves `path.resolve(__dirname, "esm")` with **zero** runtime imports from `frontend/src/`.
- [backend/services/diagnosticAuthorityService.js](file:///c:/Users/Admin/OneDrive/Desktop/shifter%202/backend/services/diagnosticAuthorityService.js) routes all authoritative evaluation and diagnosis through `backend/intelligence`.
- Frontend files remain intact for offline continuity until Phase 9 cleanup.
