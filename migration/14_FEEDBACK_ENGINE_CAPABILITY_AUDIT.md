# 14 — Feedback Engine Capability Audit (JS vs Python — Gate 1)

**Date:** 2026-12-18  
**Scope:** Read-only capability comparison between the active backend JavaScript engine (`backend/intelligence/esm/`) and the retired Python engine (`engine/`).

---

## 1. Active JavaScript vs Retired Python Capability Matrix

| Capability | Active JavaScript (`backend/intelligence/esm/`) | Retired Python (`engine/`) | Decision |
|---|---|---|---|
| **Evidence interpretation** | `universalEvidenceExtractor.js` + `StepEvaluationModel.js` + `SequenceAnalyzer.js`: preserves original actions, separates work vs final answer, detects cross-source contradiction, negation polarity, unit mismatch, and step validity across 5 subjects. | `core/parser.py` + `core/evidence.py`: parses basic numbers, fractions, and simple math working (`evidence_score`, `has_work`). | **Retain JS** (far broader, 5-subject, immutable evidence). |
| **Error classification** | `DiagnosticEngine.js` + strategies (`ArithmeticReductionStrategy`, `AlgebraicEquationStrategy`, `NumberClassificationStrategy`) + `subjectMisconceptions.js`: classifies procedural, arithmetic, sign, unit, incomplete, ambiguous, and malformed across 5 subjects. | `core/reasoning.py` + `core/errors.py`: detects blank, unrecognized input, unit mismatch, and 2 math patterns (`RATE_OPERATION_INVERSION`, `BODMAS_ADDITION_BEFORE_MULTIPLICATION`). | **Retain JS** (covers 5 subjects + multi-step localization). |
| **Specific error explanation** | `feedbackDecisionEngine.js` + `responseSynthesizer.js`: produces conditional `universalFeedback` (`assessment`, `response`, `correctElements`, `incorrectElements`, `missingRequirements`), handles `INVALID_REASONING` even when final answer matches, and refuses to fabricate on `INCONCLUSIVE`. | `knowledge/misconceptions.py` + `response/synthesizer.py`: embeds concrete **counter-examples** (e.g., *"If you travel 120 km in 3 hours, you cannot be traveling 360 km in each hour — the entire trip was only 120 km!"*) and natural mental-model contrast (*"what you treated it as vs what it actually means"*). | **Retain JS + Port Python counter-examples & mental-model contrast** into JS misconception/explanation rules. |
| **Feedback composition & compression** | `feedbackDecisionEngine.js` (`decideUniversalFeedback`, `isSimpleQuestion`, `dedupeRuleAgainstExplanation`, `validateUniversalFeedback`): suppresses redundant rules and boilerplate on simple questions. | `response/synthesizer.py`: fixed dict structure with `naturalExplanation` prose, no cross-section deduplication or simple-question compression. | **Retain JS**; enrich `feedbackDecisionEngine.js` with concrete mental-model explanations where available. |
| **Humanization** | `responseSynthesizer.js`: deterministic translation with `whatYouDidRight`, `whyYourThinkingBroke`, `rightWay`, `remember`, `universalFeedback`. Limited variation across repeated similar mistakes; does not yet adapt tone/message to learner history. | `response/synthesizer.py`: warm first-person natural prose (`"Your arithmetic calculation of 120 × 3 = 360 is correct, but the operation is the problem..."`), **but** only covers 2 hardcoded math misconceptions and blank/correct cases. | **Improve JS** by porting Python's natural contrast phrasing & counter-examples and adding deterministic learner-history context + controlled variation. |
| **Intervention selection** | `repairInterventionSelector.js`: selects probes and enforces `Diagnosed Skill === Repair Skill === Retest Skill` across subjects. | `repair/planner.py`: packages `affirmation`, `pivot_explanation`, `counter_example`, `probe_question`, `retest_question` with minimal intervention for unit mismatch vs blank vs conceptual misconception. | **Retain JS + Port Python `counterExample` & `affirmation` / minimal-intervention distinction** (e.g., unit-only error skips full concept re-teach). |
| **Prerequisite teaching** | `OfflineSkillGraph.js` + `UniversalRepairOrchestrator.js`: graph traversal (`REQUIRES`, `SUPPORTS`, `PRECEDES`) with cycle detection and return to original diagnosed skill. | None (`skills.py` has no prerequisite graph). | **Retain JS**. |
| **Repair verification** | `RepairVerificationContract.js` + `VerifyRepair` + `diagnosticAuthorityService.js`: enforces skill identity invariant and `SERVER_VERIFIED` retest persistence. | `repair/verifier.py`: string/fraction/decimal equality check (`RepairVerifier.verify`). | **Retain JS**. |

---

## 1B. Python Engine Validation Results (Gate 1 Closure Condition)

- **Dependency Inspection:** `engine/` declares no `requirements.txt`, `pyproject.toml`, or `setup.py`; runtime code uses Python standard library only, with `pytest` used for test discovery.
- **Environment Issue Distinguished from Code:** The local interpreter is `Python 3.11.0a4` (alpha). Both `pytest` 8.x (`ImportError: cannot import name 'assert_never' from 'typing'`) and `pytest` 7.4.4 / 8.3.4 (`TypeError: Multiple inheritance with NamedTuple is not supported` in `_pytest/capture.py`) fail inside `pytest` itself due to the alpha `typing.py` implementation.
- **Direct Python Execution (`python -m engine.tests.test_engine`):**
  - Direct engine tests: **7/7 passed** (`0` failures).
  - Pytest execution: **blocked by interpreter compatibility** (`Python 3.11.0a4` alpha `typing.py`).
  - Python engine behaviour: **validated against the seven available tests** (`test_speed_rate_operation_inversion`, `test_speed_correct_answer`, `test_bodmas_precedence_inversion`, `test_blank_submission`, `test_verifier_edge_cases`, `test_counter_example_uses_student_numbers`, `test_minimal_intervention_unit_alignment`).
  - Python engine production suitability: **not established or required**.

**Gate 1 Status:** CLOSED.

---

## 2. Answers to the Three Key Audit Questions

1. **What does the Python engine do better than the active JavaScript engine?**
   - Python's `MisconceptionDetector` (`engine/knowledge/misconceptions.py`) and `ResponseSynthesizer` (`engine/response/synthesizer.py`) pair each diagnosed misconception with:
     - A **concrete counter-example** grounded in the learner's actual numbers (`"If you travel 120 km in 3 hours, you cannot be traveling 360 km in each hour"`).
     - An **explicit mental-model contrast** (*"You multiplied because you treated time as a scaling multiplier... but speed distributes distance across each single hour"*).
     - A **minimal-intervention distinction** in `RepairPlanner` (`unit_alignment` acknowledges `"Your numerical computation is completely correct!"` and skips full conceptual re-teaching).
2. **What does JavaScript already do that Python cannot improve?**
   - Multi-subject deterministic evaluation across **all 5 subjects** (Mathematics, Chemistry, Physics, Biology, English).
   - Step-level localization (`SequenceAnalyzer`, `StepEvaluationModel`), negation polarity, cross-source contradiction detection, `INVALID_REASONING` detection when the final answer is right, `INCONCLUSIVE` refusal to hallucinate, prerequisite skill-graph traversal, and `Diagnosed Skill === Repair Skill === Retest Skill` server-verified enforcement.
3. **Which missing capabilities prevent Tixar from delivering genuinely precise, natural, and adaptive feedback?**
   - **Concrete counter-examples & mental-model contrast** in JS misconception/explanation entries.
   - **Multiple-error prioritization** when a single response has >1 error (e.g., unit error + arithmetic slip, or conceptual + procedural).
   - **Deterministic learner-history context** (distinguishing a first-time slip from a repeated confirmed error on the same skill without inventing misconceptions).
   - **Controlled deterministic variation** so repeated feedback doesn't repeat identical phrasing verbatim.
   - **Subject-specific explanation depth & a 5-subject feedback quality evaluation corpus** measured across diagnostic accuracy, localization, specificity, explanation correctness, and intervention relevance.
