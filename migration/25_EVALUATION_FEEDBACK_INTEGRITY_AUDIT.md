# 25 — Evaluation & Feedback Integrity Audit (Phase 0)

**Date:** 2026-12-19  
**Policy:** Read-only end-to-end trace before corrective implementation.

---

## 1. Reproduced CO₂ Trace

Tested `"Calculate the molar mass of CO₂. Use C = 12 and O = 16."` with submitted working:
```text
12+16*2
12+32
44
```
through `evaluateAuthoritativeAttempt` (`backend/services/attemptAuthorityService.js`):

1. **Case A (`ans: "44"`):**
   - `ChemistryEvaluatorAdapter` (`chem_deterministic_v1`): `isCorrect: true`, `grade: "correct"`, `isWorkCorrect: true`, `requirementsSatisfied: ["calculation_steps", "final_answer"]`, `requirementsViolated: []`.
   - `DiagnosticEngine`: `state: "CORRECT"`.
   - `feedbackDto`: `isCorrect: true`, `diagnosis.status: "correct"`, `message: "Well done — your answer is correct."`.
2. **Case B (`ans: "44 g/mol"` or `"44 g mol⁻¹"`, student submits `"44"`):**
   - `ChemistryEvaluatorAdapter`: `isCorrect: false`, `grade: "incorrect"`, `isWorkCorrect: true`, `requirementsSatisfied: ["calculation_steps"]`, `requirementsViolated: ["required_unit", "final_answer"]`, `missingRequirements: ["required_unit"]`.
   - `DiagnosticEngine`: `state: "DIAGNOSED"`, `brokenAt: "unit_mismatch"`, `explanation: "Numeric value matches (44), but missing required unit (g/mol)"`.
   - **Contradiction / Gap Identified:**
     - `ChemistryEvaluatorAdapter` marks `"final_answer"` as violated alongside `"required_unit"`, collapsing numerical correctness (`44 === 44`) and unit completeness (`g/mol`) into a single `grade: "incorrect"`.
     - `EvaluationResultContract` lacks explicit multidimensional fields (`finalAnswerStatus`, `workingStatus`, `requirementResults`, `overallResult`), so downstream layers cannot cleanly separate `finalAnswerStatus: "correct"` + `workingStatus: "valid"` + `required_unit: "missing"`.
     - `attemptAuthorityService.js` has no **Zero-Contradiction Validation Gate** at the authority boundary to block contradictory `evaluation` vs `diagnosis` vs `feedbackDto` states.

---

## 2. Corrective Scope

1. Extend `EvaluationResultContract.js`, `ChemistryEvaluatorAdapter.js`, `PhysicsEvaluatorAdapter.js`, `MathEvaluatorAdapter.js`, `EnglishEvaluatorAdapter.js`, and `BiologyEvaluatorAdapter.js` (and `UniversalEvaluationCoordinator.js`) to emit multidimensional `finalAnswerStatus`, `workingStatus`, `requirementResults`, and `overallResult`.
2. Fix `ChemistryEvaluatorAdapter.js` so a matching numeric value with valid steps and a missing unit does not falsely mark the calculation/numeric answer wrong (`finalAnswerStatus: "correct"`, `workingStatus: "valid"`, only `required_unit` violated/missing).
3. Implement `zeroContradictionGate.js` and enforce it at the `attemptAuthorityService.js` boundary.
4. Add `backend/tests/zeroContradictionIntegrity.test.js` covering all 5 subjects and contradiction-blocking vectors.
