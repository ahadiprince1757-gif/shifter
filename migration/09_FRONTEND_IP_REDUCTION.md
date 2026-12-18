# 09 — Frontend IP Reduction & Production Bundle Inspection

**Status:** Backend Isolation Complete; Frontend Cutover Plan Documented  
**Verified Build:** `npm --prefix ./frontend run build` (`vite v8.0.16`, `36.61s`, exit code `0`).

---

## 1. Backend Isolation Verified
- Static scan of `backend/intelligence/index.js`, `backend/services/*.js`, and `backend/routes/*.js` confirmed **zero runtime imports** from `frontend/src/domain/`, `frontend/src/diagnostics/`, or `frontend/src/utils/`.
- Authoritative evaluation, diagnosis, feedback synthesis, and repair verification now execute from `backend/intelligence/esm/` (`backend/intelligence/index.js`).
- Note: `backend/services/canonicalContentService.js` still reads `frontend/src/data/<subject>.js` for zero-drift canonical question resolution when Supabase is unavailable.

## 2. Production Bundle Inspection (`frontend/dist/assets/`)
- **Source Maps:** Zero `.map` files emitted in `dist/assets/`.
- **Current Offline-Capable Chunks Observed:**
  - `vendor-grading-q0GuH59D.js` (`97.98 kB` minified / `29.82 kB` gzip)
  - `vendor-learning-engine-DPDJWH9m.js` (`649.67 kB` minified / `179.38 kB` gzip)
  - `content-{math,english,physics,chemistry,biology,computer}-*.js` (`1,488 kB` – `4,055 kB`)
- **Why Retained During Transitional Hybrid Phase:** Per Phase 9 rule ("Do not remove necessary offline functionality merely because it resides in a file containing proprietary logic"), `SubmitAnswer.js` and `offlineProvisionalEvaluator.js` keep local fallback intact until the client is switched to online-first `/api/authority/*` calls with `offlineProvisionalEvaluator.js` as the sole local fallback.
- **Exact Next Cutover Target (once online API transport is enabled in `useSessionLoop`):**
  1. Switch `SubmitAnswerUseCase` online path to call `/api/authority/attempt` + `/api/authority/mistake` directly and use `offlineProvisionalEvaluator.js` offline.
  2. Remove `DiagnosticEngine.js`, `misconceptionRegistry.js`, `subjectMisconceptions.js`, `feedbackDecisionEngine.js`, `responseSynthesizer.js`, and `universalEvidenceExtractor.js` from `frontend/src/` imports so `vendor-learning-engine-*.js` is eliminated from the APK.
