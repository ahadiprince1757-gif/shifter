# 37 — Authoritative Submission Reliability Remediation Report

**Date:** 2026-12-20  
**Scope:** Session recovery, explicit HTTP/network failure classification, `AbortController` timeout, authoritative response validation, and learner-facing messaging.

---

## 1. Changes Implemented

### 1.1 `frontend/src/application/use-cases/SubmitAnswer.js`
- **Asynchronous Supabase Session Recovery (`_resolveAccessToken`):**
  - Checks `getActiveSession()` first, then falls back to `await supabase.auth.getSession()` and `await supabase.auth.refreshSession()` (from `frontend/src/supabase.js`) so expired local caches refresh when online.
  - When no valid `access_token` is available, throws `NO_ACTIVE_SESSION` with `failureKind: "auth_error"`, `authorityStatus: "auth_required"`, and `isNetworkError: false` (never triggers provisional offline evaluation).
- **Explicit Failure Classification (`FAILURE_KINDS`, `classifyHttpFailure`):**
  - `400`, `422` → `submission_rejected` (`authority_rejected`)
  - `401` → `auth_error` (`auth_required`)
  - `403` → `permission_denied` (`authority_rejected`)
  - `409` → `submission_conflict` (`authority_rejected`)
  - `429` → `rate_limited` (`rate_limited`)
  - `404`, `500`, `502`, `503`, `504` → `backend_error` (`backend_error`)
  - `AbortController` timeout → `request_timeout` (`request_timeout`)
  - Invalid/incomplete JSON on `200 OK` → `invalid_server_response` (`invalid_server_response`)
  - `fetch` rejection while `navigator.onLine !== false` → `network_unreachable` (`network_unreachable`)
  - Device confirmed offline (`navigator.onLine === false`) → `offline` (`provisional`, `pendingAuthority: true`)
- **Request Timeout (`AUTHORITY_TIMEOUT_MS = 15_000`):**
  - Wraps `fetch(\`${apiBase}/authority/attempt\`, ...)` with `AbortController`, clears the timer in `finally`, distinguishes timeout `AbortError` (`request_timeout`) from unrelated aborts, and preserves stable `submission_id` without silent duplicate retries.
- **Authoritative Response Validation:**
  - Replaced `response.json().catch(() => ({}))` with strict JSON parsing and structural validation (`typeof body.server_is_correct === "boolean"` and `typeof body.feedbackDto?.isCorrect === "boolean"`). Malformed or incomplete `200 OK` responses fail as `invalid_server_response` rather than being marked `authoritative`.
- **Separated Failure State from Provisional Offline:**
  - Non-offline failures return `authorityStatus` (`"auth_required"`, `"backend_error"`, `"rate_limited"`, `"request_timeout"`, `"invalid_server_response"`, `"network_unreachable"`, or `"authority_rejected"`), `failureKind`, `pendingAuthority: false`, and preserve the pre-evaluation attempt locally via `saveAttemptLocally` + `markAttemptFailed`.
  - Genuine offline submissions return `authorityStatus: "provisional"`, `failureKind: "offline"`, `pendingAuthority: true`, and `evaluationState: "unsupported_offline_evaluation"`.

### 1.2 `frontend/src/components/learn/quiz/FeedbackDisplay.jsx` & `frontend/src/components/learn/quiz/TeacherFeedbackView.jsx`
- `FeedbackDisplay.jsx` passes `failureKind={feedback?.failureKind || feedback?.feedbackDto?.failureKind || null}` to `<TeacherFeedbackView>`.
- `TeacherFeedbackView.jsx` renders distinct, non-offline UI states for:
  - `auth_error` / `authorityStatus === "auth_required"` / `evaluationState === "authentication_required"` → Sign-in required prompt.
  - `authorityStatus === "authority_rejected"` → Submission rejected message.
  - `backend_error`, `request_timeout`, `rate_limited`, `invalid_server_response`, `network_unreachable` (`evaluationState === "authority_unavailable"`) → Specific server/timeout/rate-limit/network retry message without telling online learners they are offline.
  - `failureKind === "offline"` (or legacy `authorityStatus === "provisional"` with no `failureKind`) → Provisional offline synchronization notice.

### 1.3 Regression Tests Updated
- `frontend/src/tests/submissionUseCase.test.js`: Added Test 3 covering all 16 submission reliability scenarios against `SubmitAnswerUseCase` (healthy `200`, expired cache + refresh, missing session, `401`, `403`, `422`, `404`, `429`, `500`, `502`/`503`/`504`, `AbortController` timeout, invalid JSON on `200`, genuine offline, DTO delivery, local submission preservation, and stable `submission_id` on retry).
- `frontend/src/tests/TeacherFeedbackView.test.jsx`: Added test verifying distinct non-offline rendering for `backend_error`, `request_timeout`, `auth_error`, and `rate_limited`.
- `frontend/src/tests/universalEvidenceModel.test.js`: Updated `"captures ordered actions and outbox payload through SubmitAnswerUseCase offline"` to pass an explicit offline transport (`failureKind: "offline"`) instead of relying on the old `NO_ACTIVE_SESSION` -> offline bug.

---

## 2. Verification Results

| Command | Result | Details |
|---|---|---|
| `node backend/tests/correctiveInstructionEngine.test.js` | **PASS** (`exit 0`) | `ALL CHECKS PASSED` |
| `node backend/tests/zeroContradictionIntegrity.test.js` | **PASS** (`exit 0`) | `ALL INTEGRITY CHECKS PASSED` |
| `npm --prefix ./backend test` | **PASS** (`exit 0`) | `8/8` suites passed (`security`, `authorityContract`, `attemptAuthority`, `diagnosticAuthority`, `masteryAchievementAuthority`, `adversarial_authority`, `accountDeletion`, `parityCorpus`) |
| `npm --prefix ./frontend run test:node` | **PASS** (`exit 0`) | `114/114` assertions passed across `6` suites (`11+13+16+9+33+32`), including all `16` new submission reliability scenarios |
| `npx --prefix ./frontend vitest run src/tests/universalEvidenceModel.test.js src/tests/TeacherFeedbackView.test.jsx` | **PASS** (`exit 0`) | `2/2` files passed (`8/8` tests: `4` in `universalEvidenceModel.test.js`, `4` in `TeacherFeedbackView.test.jsx`) |
| `npx --prefix ./frontend vitest run` (full workspace sweep) | **FAIL** (`exit 1`) | `30 passed | 38 failed (68 files)`, `231 passed | 25 failed (256 tests)`, `1` unhandled `process.exit(1)` in `backend/tests/phase2aPostgresIntegration.test.js`; failures are pre-existing legacy/backend tests (`teacherDiagnoser.test.js`, `offline_first_content.test.js`, `diagnosticEngine.test.js`, `phase2aPostgresIntegration.test.js`, etc.) plus `universalEvidenceModel.test.js` which was subsequently fixed and re-verified (`4/4` passed) above |
| `npm --prefix ./frontend run build` | **PASS** (`exit 0`) | `498` modules built in `16.56s` (`vite v8.0.16`) |

---

## 3. Remaining Limitations

- `AbortController` timeout is set to `15_000 ms`; cold starts on Render free-tier instances exceeding `15s` will surface `request_timeout` with a local-saved retry prompt rather than falling back to offline mode.
- Full `npx --prefix ./frontend vitest run` still reports pre-existing legacy/backend test failures unrelated to submission reliability (`teacherDiagnoser.test.js`, `offline_first_content.test.js`, `diagnosticEngine.test.js`, and backend integration scripts picked up by Vitest).
