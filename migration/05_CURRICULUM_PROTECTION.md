# 05 — Curriculum & Question Intelligence Protection

**Status:** Complete  
**Implementation:** [curriculumProtectionService.js](file:///c:/Users/Admin/OneDrive/Desktop/shifter%202/backend/services/curriculumProtectionService.js), integrated into [attemptAuthorityService.js](file:///c:/Users/Admin/OneDrive/Desktop/shifter%202/backend/services/attemptAuthorityService.js).

---

## 1. Content vs. Protected Intelligence Separation
- **Downloadable Learning Content (`buildDownloadableTopicBundle`):** Retains `id`, `curriculum_id`, `chapter_id`, `topic`, `notes`, question stems (`q`), `options`, `why`, `skillId`, `subtopicId`, and `curriculum_version` for offline study.
- **Protected Assessment Intelligence (`PROTECTED_QUESTION_FIELDS`):** Strips `ans`, `answer`, `acceptedAnswers`, `evaluationCriteria`, `requiredConcepts`, `expectedSequence`, `misconceptionSignatures`, `forbiddenConfusions`, `probe`, and `repairRules` from downloadable client bundles.

## 2. Authoritative Question Resolution & Versioning
- `resolveAuthoritativeQuestion(...)` strips any client-supplied protected fields before invoking `resolveQuestion`, ensuring client submissions cannot inject expected answers or criteria.
- Returns `curriculum_version`, `evaluator_version`, and `version_mismatch` when a delayed offline submission arrives with an older `content_version` / `curriculum_version`.
