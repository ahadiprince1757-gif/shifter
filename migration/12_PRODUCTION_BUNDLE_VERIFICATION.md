# 12 — Production Bundle & Android AAB Verification (Gate 7)

**Date:** 2026-12-18  
**Android Version:** `versionCode 7`, `versionName "2.4"` (`android/app/build.gradle`)  
**Release AAB Path:** `android/app/build/outputs/bundle/release/app-release.aab` (`13,389,518` bytes)

---

## 1. Vite Production Bundle Comparison (`frontend/dist/assets/`)

| Asset / Chunk | Before Cutover (Bytes) | After Cutover (Bytes) | Status |
|---|---|---|---|
| `vendor-learning-engine-DPDJWH9m.js` | `649,672` | `649,672` | Retained only for legacy `RepairPhase` / `MasteredPhase` / `useSessionLoop` helpers (`weaknessMap`, `transferQuestion`, `studentMemoryModel`); `SubmitAnswer.js` & `VerifyRepair.js` no longer import `DiagnosticEngine` or `UniversalEvaluationCoordinator` |
| `vendor-grading-Dt5oT8p_.js` (was `q0GuH59D.js`) | `97,987` | `64,232` | Reduced by `33,755` bytes (`-34.4%`) |
| `index-*.js` | `311,290` | `171,126` | Reduced by `140,164` bytes (`-45.0%`) |
| `LearnFlow-*.js` | `47,672` | `49,162` | Updated with thin-client feedback & authority rejection/provisional UI |
| `content-*.js` (6 subjects) | `1,488,435` – `4,055,359` | `1,488,435` – `4,055,359` | Preserved for offline curriculum access |
| Source maps (`*.map`) | `0` | `0` | Zero source maps emitted |

---

## 2. Actual Android AAB Inspection (`app-release.aab`)

Inspected `base/assets/public/assets/*` inside `android/app/build/outputs/bundle/release/app-release.aab`:

- **AAB Size:** `13,389,518` bytes
- **Source Maps (`*.map`):** `0`
- **Offline Content Chunks (`content-*.js`):** `6` (Mathematics, English, Physics, Chemistry, Biology, Computer)
- **Protected Engine Signatures Scan** (`DiagnosticEngine|ArithmeticReductionStrategy|AlgebraicEquationStrategy|NumberClassificationStrategy|misconceptionRegistry|subjectMisconceptions|CandidateFinding|service_role`):
  - `DiagnosticEngine` class, diagnostic strategies, `misconceptionRegistry`, `subjectMisconceptions`, `CandidateFinding`, and `service_role`: **0 occurrences**.
  - Only 1 case-insensitive match of `"diagnosticEngine"` in `index-BJXSpD6N.js` (non-engine property/identifier).
- **Offline Provisional Evaluation:** `offlineProvisionalEvaluator.js` and Dexie v24 (`local_attempt_evidence`) remain bundled and active for offline use.
