# 22 — Controlled Communication Variation, 5-Subject Benchmark & Phase 2 Release (Milestone 5)

**Date:** 2026-12-19  
**Authoritative Engine:** `backend/intelligence/esm/diagnostics/response/communicationTemplates.js` + `feedbackDecisionEngine.js`

---

## 1. Controlled Communication Variation

- **Bounded Template Families (`APPROVED_TEMPLATE_FAMILIES`):**
  - `CORRECT` (3 variants)
  - `CONFIRMED_FORMULA_ARITHMETIC` (3 variants)
  - `CONFIRMED_UNIT_ONLY` (3 variants)
  - `CONFIRMED_PROCEDURAL_STEP` (3 variants)
  - `CONFIRMED_MISCONCEPTION` (3 variants)
  - `CONFIRMED_INCOMPLETE` (3 variants)
  - `PROBABLE_OR_INCONCLUSIVE` (2 uncertainty-preserving variants)
  - `UNSUPPORTED` (1 honest unsupported statement)
- **Deterministic Selection (`selectControlledAssessmentStatement`):**
  - Uses FNV-1a deterministic hashing over submission/error context so identical inputs + context always produce identical phrasing.
  - Never modifies `diagnosis`, `certainty`, `findingId`, `repairSequence`, `historyContext.state`, or `retestSkillId`.

---

## 2. Five-Subject Benchmark Coverage (Actual Tested Cases)

| Subject | Tested Benchmark Cases | Result |
|---|---|---|
| **Mathematics** | Correct BODMAS (`12 + 16 * 2 = 44`), recurring confirmed BODMAS error (`56` with prior active history), bare wrong answer (`99` -> `insufficient_evidence`) | PASSED |
| **Chemistry** | Correct CO₂ molar mass (`44 g/mol`), incorrect molar mass working (`12 + 16 * 2 = 45`) | PASSED |
| **Physics** | Unit-only mismatch (`40 km` vs `40 km/h` -> `unit_alignment`) with prior different error (`formula_selection` -> `different_error_same_skill`) | PASSED |
| **English** | Correct past tense (`She went home.`), incorrect verb tense (`She go home.`), unsupported essay (`null` question -> `unsupported`) | PASSED |
| **Biology** | Incorrect mitosis sequence (`Prophase -> Anaphase -> Metaphase -> Telophase`) | PASSED |

*Note:* Tested coverage validates the deterministic evaluator/diagnostic contracts above; open-ended/subjective prompts without canonical criteria remain explicitly `unsupported`.

---

## 3. Verification Results (`0` Failures)

- `node backend/tests/communicationVariationAnd5SubjectBenchmark.test.js`: **ALL BENCHMARK CHECKS PASSED**
- `node backend/tests/learnerHistoryAdaptation.test.js`: **ALL CHECKS PASSED**
- `node backend/tests/multiErrorPrioritization.test.js`: **ALL 19 SCENARIOS PASSED**
- `node backend/tests/understandingAndMinimalIntervention.test.js`: **ALL CHECKS PASSED**
- `node backend/tests/counterExampleRegression.test.js`: **ALL 10 REGRESSION CATEGORIES PASSED**
- `node backend/tests/authoritativeFeedbackDto.test.js`: **ALL CHECKS PASSED**
- `npm --prefix ./backend test`: **8/8 suites passed** (`0` failures).

**Phase 2 (Milestones 1–5) Status:** **APPROVED & COMPLETE**.
