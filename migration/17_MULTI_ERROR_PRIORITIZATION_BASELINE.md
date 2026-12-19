# 17 — Multi-Error Prioritization Baseline Audit (Phase 0)

**Date:** 2026-12-19  
**Policy:** Read-only architecture audit prior to implementation.

---

## 1. Existing Relevant Modules

1. **`backend/intelligence/esm/domain/diagnostics/engine/DiagnosticEngine.js`:**
   - Builds `evidenceBundle` via `buildEvidenceBundle(...)` and collects multiple candidate findings (`_buildStepOrUnitCandidate`, `_buildMisconceptionCandidate`, `_buildIncompleteCandidate`, `_buildFinalAnswerDivergenceCandidate`).
   - Currently picks a single `winner` via `scoreCandidate(...)` and discards secondary candidates.
2. **`backend/intelligence/esm/domain/contracts/CandidateFindingContract.js`:**
   - Models candidate findings with `strategyId`, `errorType`, `skillId`, `confidence`, `evidenceStrength` (`DIRECT | DERIVED | INFERRED`), `specificity`, `evidence`, and `breakPoint`.
3. **`backend/intelligence/esm/domain/curriculum/OfflineSkillGraph.js`:**
   - Provides deterministic `REQUIRES`, `SUPPORTS`, and `PRECEDES` edges, cycle detection, and `resolvePrerequisiteRepair(...)`.
4. **`backend/intelligence/esm/diagnostics/response/understandingPreservation.js`:**
   - Produces `{ demonstratedUnderstanding, unresolvedUnderstanding, unprovenUnderstanding, failedUnderstanding }` from evaluated evidence.
5. **`backend/intelligence/esm/diagnostics/response/minimalInterventionPlanner.js`:**
   - Accepts a single `diagnosis` + `evaluation` + `understanding` + `repairPlan` and selects one `MINIMAL_INTERVENTION_LEVELS` intervention while preserving `Diagnosed Skill === Repair Skill === Retest Skill`.

---

## 2. Current Limitations

- **Single-winner arbitration:** `DiagnosticEngine` drops secondary findings (e.g., when a response has both a unit error and an arithmetic error, or an incomplete concept and a procedural step error).
- **No grouping/deduplication:** Multiple findings from overlapping evidence locations (e.g., step evaluator + arithmetic strategy + sequence analyzer on the same line) have no formal grouping layer.
- **No explicit error dependency analysis:** Dependent downstream errors (e.g., `120 × 3 = 360` after wrong formula `Speed = distance × time`) are not formally linked to the root error so downstream arithmetic isn't misclassified as a second root error.
- **No repair sequencing:** `planMinimalIntervention` returns a single intervention object rather than `{ primaryIntervention, repairSequence, deferredFindings, unresolvedFindings, retestSkillId }`.

---

## 3. Proposed Implementation Boundaries

1. **`backend/intelligence/esm/diagnostics/response/multiErrorEngine.js`:**
   - Extracts normalized multi-error findings from `evaluation`, `evidence`, and `diagnosis` (including secondary candidates/requirements) without modifying `DiagnosticEngine`'s core arbitration contract.
   - Groups/deduplicates findings that share the same evidence location and underlying cause (`multiErrorGrouper`).
   - Analyzes causal dependencies (`depends_on`, `independent_of`, `overlaps_with`, `uncertain_relationship`) with cycle detection and protects valid downstream arithmetic from being misclassified as a second error.
   - Prioritizes findings into `blocking`, `primary`, `secondary`, `deferred`, and `unresolved` without promoting `PROBABLE` or `INCONCLUSIVE` findings to `CONFIRMED`.
   - Sequences interventions via `planMinimalIntervention` while preserving `Diagnosed Skill === Repair Skill === Retest Skill` and `demonstratedUnderstanding`.
2. **`backend/intelligence/index.js`, `backend/services/attemptAuthorityService.js`, `backend/contracts/safeDtoSanitizer.js`:**
   - Wire multi-error prioritization + repair sequence into `buildAuthoritativeFeedbackDto` safely, stripping internal finding/dependency traces.
