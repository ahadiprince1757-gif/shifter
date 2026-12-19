# 20 — Deterministic Learner-History Adaptation (Phase 2 — Milestone 4)

**Date:** 2026-12-19  
**Authoritative Engine:** `backend/intelligence/esm/diagnostics/response/learnerHistoryContext.js`

---

## 1. Capabilities Implemented (`analyzeLearnerHistory`)

Reuses server-authoritative `user_mistakes` / `question_attempts` history (without creating a separate history database) and classifies every submission deterministically by **`(skillId, errorPattern)`**:

1. `first_occurrence` — newly observed error pattern on this skill.
2. `recurring_confirmed_error` — repeated `CONFIRMED` (`DIAGNOSED`) occurrence of the same `(skillId, errorPattern)` while active.
3. `previously_repaired` — current submission succeeds on a skill with a verified repaired history.
4. `reappearing_after_repair` — a previously repaired `(skillId, errorPattern)` reappears in a confirmed error.
5. `different_error_same_skill` — prior confirmed errors on the same `skillId` involved a different `errorPattern` (prevents conflating distinct errors such as `formula_selection`, `arithmetic_slip`, and `unit_alignment`).
6. `uncertain_history` — current finding is `PROBABLE` or `INCONCLUSIVE`; history cannot promote it.

---

## 2. Safeguards Enforced

- Only `CONFIRMED` (`DIAGNOSED`) historical records count as confirmed occurrences; `PROBABLE` / `INCONCLUSIVE` history never becomes confirmed through repetition.
- Records are strictly scoped by `userId` and deduplicated by `submission_id` (excluding the current `submissionId`).
- History never overrides current diagnostic evidence or `Diagnosed Skill === Repair Skill === Retest Skill`.
- `safeDtoSanitizer.js` exposes only `{ state, isRecurringPattern, contextNote }` on `feedbackDto.feedback.historyContext`.

---

## 3. Verification Results

- `node backend/tests/learnerHistoryAdaptation.test.js`: **ALL CHECKS PASSED** (`0` failures; covers all 5 history states, probable-history non-promotion, user isolation, offline `submission_id` deduplication, end-to-end vertical slice, and recursive DTO security check).
- `node backend/tests/multiErrorPrioritization.test.js`: **ALL 19 SCENARIOS PASSED**
- `node backend/tests/understandingAndMinimalIntervention.test.js`: **ALL CHECKS PASSED**
- `node backend/tests/counterExampleRegression.test.js`: **ALL 10 REGRESSION CATEGORIES PASSED**
- `node backend/tests/authoritativeFeedbackDto.test.js`: **ALL CHECKS PASSED**
- `npm --prefix ./backend test`: **8/8 suites passed** (`0` failures).
