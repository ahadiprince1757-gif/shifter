# 15 — Unified Feedback Intelligence Architecture (Phase 2)

**Date:** 2026-12-18  
**Authoritative Engine:** `backend/intelligence/` (JavaScript, deterministic, zero AI)

---

## 1. Pipeline Architecture

```text
STUDENT RESPONSE
  ↓
EVIDENCE INTERPRETATION (universalEvidenceExtractor + StepEvaluationModel)
  ↓
REQUIREMENT EVALUATION (UniversalEvaluationCoordinator + 5 Subject Adapters)
  ↓
DIAGNOSTIC INTERPRETATION (DiagnosticEngine + Error Localizer)
  ↓
MULTI-ERROR GROUPING, DEPENDENCY ANALYSIS & PRIORITIZATION (multiErrorEngine.js)
  ↓
COUNTER-EXAMPLE & CONTRAST ENGINE (counterExampleGenerator.js)
  ↓
MINIMAL INTERVENTION PLANNER & UNDERSTANDING PRESERVATION
  ↓
FEEDBACK COMPOSITION & SAFE DTO (feedbackDecisionEngine + responseSynthesizer + safeDtoSanitizer)
```

---

## 2. Core Principles

1. **Concrete Counter-Examples Grounded in Learner Numbers:** Use the learner's own submitted values to contrast their calculation against the correct application.
2. **Evidence-Grounded Contrasts:** Describe observable working (`"Your working applies addition before multiplication"`), never unobserved beliefs (`"You believe..."`).
3. **Understanding Preservation:** Explicitly preserve what the learner demonstrated correctly (e.g., formula selection, substitution, or arithmetic).
4. **Minimal Intervention:** Select the smallest intervention sufficient to resolve the gap (unit alignment vs substitution correction vs conceptual explanation).
5. **Single Authoritative Path:** All feedback intelligence executes inside `backend/intelligence/esm/` and is delivered through `safeDtoSanitizer.js`.
