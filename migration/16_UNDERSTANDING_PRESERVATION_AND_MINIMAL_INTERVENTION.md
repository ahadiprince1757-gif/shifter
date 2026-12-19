# 16 — Understanding Preservation & Minimal Intervention Planning (Phase 2 — Milestone 2)

**Date:** 2026-12-19  
**Authoritative Engine:** `backend/intelligence/esm/diagnostics/response/`

---

## 1. Modules Implemented

1. **`understandingPreservation.js` (`buildUnderstandingProfile`):**
   - Produces `{ demonstratedUnderstanding, unresolvedUnderstanding, unprovenUnderstanding, failedUnderstanding }` strictly from evaluated evidence.
   - Recognizes observable formula selection, value substitution, valid sequence steps, verified qualitative concepts, unit selection, and calculation execution.
   - Enforces:
     - **No assumption from final answer alone:** Correct bare answers without working mark `intermediate_reasoning` as `unprovenUnderstanding` when multi-step working applies.
     - **Invalid reasoning guard:** Correct final answers with invalid working record the breakdown in `failedUnderstanding` and never claim `calculation_execution` mastery.
     - **Uncertainty preservation:** `INCONCLUSIVE`, `PROBABLE`, and `unsupported_evaluation` remain in `unresolvedUnderstanding`.
2. **`minimalInterventionPlanner.js` (`planMinimalIntervention`):**
   - Selects the smallest justified intervention from `MINIMAL_INTERVENTION_LEVELS`:
     - `affirmation_no_repair`, `arithmetic_correction`, `unit_alignment`, `formula_selection`, `substitution_correction`, `procedural_step_repair`, `terminology_reinforcement`, `prerequisite_repair`, `conceptual_explanation`, `missing_requirement_prompt`, `request_additional_evidence`, `unsupported_no_repair`.
   - Enforces:
     - Diagnosis is never rewritten by the planner.
     - `Diagnosed Skill === Repair Skill === Retest Skill` (`retestSkillId === diagnosedSkillId`, including `prerequisite_repair`).
     - `fullConceptReteaching: false` for narrow interventions (unit alignment, arithmetic/substitution/procedural repair, terminology reinforcement).
     - `retestRequired: true` for all diagnosed errors.
3. **Backend Intelligence & Safe DTO Integration (`backend/intelligence/index.js`, `backend/contracts/safeDtoSanitizer.js`, `backend/services/attemptAuthorityService.js`):**
   - `buildAuthoritativeFeedbackDto` surfaces safe `demonstratedUnderstanding`, `unprovenUnderstanding`, and `repair` (`interventionType`, `repairSkillId`, `retestSkillId`, `demonstratedSkills`, `preservedUnderstanding`, `repairObjective`, `explanationRequired`, `fullConceptReteaching`, `retestRequired`, `certainty`) without exposing `evidence`, `evidenceIds`, `candidateFindings`, `analysis`, `ans`, or `evaluationCriteria`.

---

## 2. Verification Results

- `node backend/tests/understandingAndMinimalIntervention.test.js`: **ALL CHECKS PASSED**
  - Physics formula + substitution + unit preservation with wrong arithmetic (`120 * 10 = 1200 m/s`)
  - Unit-only error (`40 km` instead of `40 km/h`) -> `unit_alignment`, `fullConceptReteaching: false`, `numerical_calculation` preserved
  - Valid first steps preserved (`2x + 3 = 11`)
  - Correct final answer + invalid working -> `failedUnderstanding` populated, no false mastery
  - Correct bare answer -> `intermediate_reasoning` marked `unproven`
  - Bare wrong answer -> `request_additional_evidence`, zero invented understanding
  - Prerequisite repair preserves `retestSkillId === diagnosedSkillId`
  - Conceptual error -> `conceptual_explanation`, `fullConceptReteaching: true`, `retestRequired: true`
  - Deterministic repeated output
  - 5-subject non-regression (Mathematics, Physics, Chemistry, Biology, English)
  - Safe DTO leak check (`evidence`, `evidenceIds`, `candidateFindings`, `analysis`, `ans`, `evaluationCriteria`)
- `node backend/tests/counterExampleVerticalSlice.test.js`: **ALL CHECKS PASSED**
- `node backend/tests/counterExampleRegression.test.js`: **ALL 10 REGRESSION CATEGORIES PASSED**
- `node backend/tests/authoritativeFeedbackDto.test.js`: **ALL CHECKS PASSED**
- `npm --prefix ./backend test`: **8/8 suites passed** (`0` failures).

---

## 3. Unsupported / Deferred Cases

- **Multi-error prioritization** and **deterministic learner-history adaptation** were intentionally deferred per milestone boundary rules and will be implemented in the next milestone.
- **Open-ended/subjective prose** without canonical `ans`, `expectedSequence`, or `requiredConcepts` remains `unsupported_evaluation` / `unsupported_no_repair` and never fabricates understanding or repairs.
