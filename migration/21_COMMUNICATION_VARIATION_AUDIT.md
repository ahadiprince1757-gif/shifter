# 21 — Controlled Communication Variation Audit (Phase 2 — Milestone 5)

**Date:** 2026-12-19  
**Policy:** Read-only audit of existing communication templates before adding bounded variation.

---

## 1. Existing Templates Audited

- **`backend/intelligence/esm/diagnostics/response/feedbackDecisionEngine.js`:**
  - `CORRECT`: hardcoded `"That's correct!"`.
  - `INVALID_REASONING`: hardcoded `"Your final answer matches, but your working has an error."`.
  - `UNSIMPLIFIED_FRACTION`: hardcoded `"Your value is equivalent, but you need to simplify the fraction."`.
  - `MISSING_UNIT`: hardcoded `"Check your unit — a required unit is missing or mismatched."`.
  - `INCONCLUSIVE`: hardcoded `"Not quite — let's check this carefully."`.
  - `DIAGNOSED`: hardcoded `"There's an error in your solution."` / `"Your initial setup is good, but a step went wrong."` / `"Let's fix a key concept here."`.
- **`backend/intelligence/esm/diagnostics/response/responseSynthesizer.js`:**
  - Translates `LearningDiagnosis` into `{ whatYouDidRight, whyYourThinkingBroke, rightWay, remember, universalFeedback }`.
- **Gap:** Zero variation across equivalent feedback situations; learners receive identical phrasing verbatim on repeated attempts, and phrasing does not adapt to `demonstratedUnderstanding` (e.g., formula correct + arithmetic slip) or `historyContext`.

---

## 2. Design Decision

- Add `communicationTemplates.js` inside `backend/intelligence/esm/diagnostics/response/` and wire it into `feedbackDecisionEngine.js` and `safeDtoSanitizer.js`.
- Use deterministic hash-based template selection (`selectControlledVariant`) over bounded, meaning-preserving templates.
- Never alter `diagnosis`, `certainty`, `findingId`, `repairSequence`, `historyState`, or `retestSkillId`.
