# 00 — Baseline Confirmation

**Confirmed Date:** 2026-12-17  
**Project Root:** `C:\Users\Admin\OneDrive\Desktop\shifter 2`  
**Production Code Changes:** None (read-only verification only).

---

## 1. Confirmed Test Baseline (Executed Live)

| Test Group | Command | Exact Result | Known Pre-Existing Failures |
|---|---|---|---|
| **Frontend Vitest** | `npm --prefix ./frontend test` | **242 passed, 8 failed** (32/35 files passed) | 4 in `diagnosticEngine.test.js`, 3 in `teacherDiagnoser.test.js`, 1 in `offline_first_content.test.js` (`computer/basics/Data vs...`) |
| **Frontend Node Suites** | `npm --prefix ./frontend run test:node` | **91/91 passed, 0 failed** (6/6 suites) | None |
| **Backend Authority & Security** | `npm --prefix ./backend test` | **8/8 suites passed, 0 failed** | None |
| **Python Engine (`engine/`)** | `python -m pytest engine/tests/test_engine.py -v` | **Not executed** | `pytest` not installed in `Python 3.11.0a4` |

---

## 2. Frozen Stable Identifiers

The following identifiers are frozen across client, outbox, and server contracts:
- `submissionId` (`submission_id`)
- `questionId` (`question_id`, `question_key`)
- `evaluationId`
- `diagnosisId`
- `retestSubmissionId` (`retest_submission_id`)
- `skillId` (`skill_id`, canonical kebab-case via `canonicalSkillId()`)
- Version stamps: `content_version`, `question_version`, `grader_version`, `diagnostic_engine_version`, `schema_version`, `curriculumVersion`.
