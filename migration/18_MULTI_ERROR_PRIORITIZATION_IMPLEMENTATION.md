# 18 — Multi-Error Detection, Grouping, Prioritization & Repair Sequencing (Phase 2 — Milestone 3)

**Date:** 2026-12-19  
**Authoritative Engine:** `backend/intelligence/esm/diagnostics/response/multiErrorEngine.js`

---

## 1. Architecture Audit & Reused Modules

- **Audit Reference:** [17_MULTI_ERROR_PRIORITIZATION_BASELINE.md](file:///c:/Users/Admin/OneDrive/Desktop/shifter%202/migration/17_MULTI_ERROR_PRIORITIZATION_BASELINE.md).
- **Reused Modules:**
  - `DiagnosticEngine.js` & `UniversalEvaluationCoordinator.js` (evaluation & primary diagnosis)
  - `OfflineSkillGraph.js` (`REQUIRES` prerequisite traversal & cycle detection)
  - `understandingPreservation.js` (`buildUnderstandingProfile`)
  - `minimalInterventionPlanner.js` (`planMinimalIntervention`)
  - `safeDtoSanitizer.js` (`buildAuthoritativeFeedbackDto`)

---

## 2. Implementation Summary (`multiErrorEngine.js`)

1. **Multi-Error Finding Model (`collectSupportedFindings`):**
   - Collects supported findings from `evaluation`, `evidence`, and `diagnosis` (including `required_unit` and `required_explanation` violations alongside primary breakdowns), preserving `CONFIRMED`, `PROBABLE`, `INCONCLUSIVE`, and `UNSUPPORTED` certainty without promoting uncertain findings.
2. **Grouping & Deduplication (`groupAndDeduplicateFindings`):**
   - Groups duplicate findings only when `evidenceLocation`, `causeFamily`, and `certainty` all match; preserves `memberFindingIds` and `evidenceReferences`. Never merges findings solely by `skillId` or error label, and never merges `CONFIRMED` with `PROBABLE`.
3. **Dependency Analysis (`analyzeErrorDependencies`):**
   - Tracks `depends_on` edges (explicit dependencies, downstream arithmetic consequences of foundational formula errors, and `OfflineSkillGraph` `REQUIRES` edges) with DFS cycle detection (`cycleDetected`).
4. **Prioritization & Repair Sequencing (`prioritizeAndSequenceRepairs`):**
   - Classifies findings into `blocking`, `primary`, `secondary`, `deferred`, `unresolved`, and `unsupported`.
   - Generates ordered `repairSequence` via `planMinimalIntervention` while preserving `Diagnosed Skill === Repair Skill === Retest Skill` (`retestSkillId === diagnosedSkillId`) across all steps.
5. **Safe DTO Integration (`safeDtoSanitizer.js`, `attemptAuthorityService.js`):**
   - Surfaces learner-facing `repairSequence` (`sequence`, `interventionType`, `repairSkillId`, `retestSkillId`, `repairObjective`, `status`) while stripping `findingId`, `dependencyIds`, `evidenceReferences`, `evidence`, `evidenceIds`, `candidateFindings`, `analysis`, `ans`, and `evaluationCriteria`.

---

## 3. Verification Results

- `node backend/tests/multiErrorPrioritization.test.js`: **ALL 19 SCENARIOS PASSED** (`0` failures) across Mathematics, Physics, Chemistry, Biology, and English, including:
  - Pre-arbitration `DiagnosticEngine.candidateFindings` preservation into `multiErrorEngine` (and stripping from sanitized DTOs)
  - Confirmed-root guard preventing deferral behind `PROBABLE` roots
  - Dependency cycles, probable/unresolved preservation, duplicate grouping, prerequisite sequencing, lexical tie-breaking, and recursive DTO security checks.
- `node backend/tests/understandingAndMinimalIntervention.test.js`: **ALL CHECKS PASSED**
- `node backend/tests/counterExampleRegression.test.js`: **ALL 10 REGRESSION CATEGORIES PASSED**
- `node backend/tests/authoritativeFeedbackDto.test.js`: **ALL CHECKS PASSED**
- `npm --prefix ./backend test`: **8/8 suites passed** (`0` failures).

---

## 4. Known Limitations

- **Learner-history frequency adaptation** and **controlled phrasing variation** remain outside Milestone 3 scope.
- When an evaluation adapter does not yet emit sub-component findings for a subject prompt, multi-error sequencing relies on explicit `requirementsViolated` / `missingRequirements` and does not invent unseen errors.
