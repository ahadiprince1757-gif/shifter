# 36 — False Offline / Provisional Feedback Audit

**Date:** 2026-12-20  
**Mode:** Read-only investigation (`HEAD` `4ab4ae1`)  
**Objective:** Determine why Tixar displays provisional offline feedback while the device has an active internet connection.

---

## 1. Executive Root Cause Summary

Tixar **does attempt the authoritative request first** when `navigator.onLine !== false` and a cached session exists, **not** immediately skipping to offline mode. However, an internet-connected learner is still falsely shown `"Provisional offline check..."` / `"Provisional offline result — authoritative diagnosis will synchronize when you are back online."` because `SubmitAnswerUseCase` (`frontend/src/application/use-cases/SubmitAnswer.js`) collapses **all non-`isRejectionStatus` failures** into `isProvisional = true`:

1. **Expired or missing local session cache (`SubmitAnswer.js` lines 117–122, `supabase.js` lines 73–88):**  
   `_callAuthorityAttempt` calls synchronous `getActiveSession()`, which only reads `localStorage.getItem("shifter_cached_session")` and deletes it if expired—without calling `supabase.auth.getSession()` / refreshing the token. When `session?.access_token` is absent, `SubmitAnswer.js` throws `Error("NO_ACTIVE_SESSION")` with `err.isNetworkError = true`, triggering `isProvisional = true` (line 228) without ever making an HTTP request.
2. **Server & HTTP failures misclassified as offline (`SubmitAnswer.js` lines 46–48, 135–141, 218–230):**  
   `isRejectionStatus(status)` only returns `true` for `400, 401, 403, 409, 422`. Any other non-2xx HTTP status—including **HTTP `500`**, **`404`**, **`429`**, **`502`**, **`503`**, **`504`**—produces `err.rejected = false`, hits `else { isProvisional = true; }` (line 228), and tells the learner they are offline.
3. **No timeout / `AbortController` or failure taxonomy (`SubmitAnswer.js` lines 125–132, 218–230):**  
   `_callAuthorityAttempt` calls `fetch(...)` without an `AbortController` timeout, and `execute()` lumps `AbortError` timeouts, DNS failures, connection refused, CORS blocks, and `5xx` server errors into the single `isProvisional = true` branch.
4. **UI conflates `authorityStatus === "provisional"` with `"offline"` (`TeacherFeedbackView.jsx` lines 70–94):**  
   Any submission reaching `authorityStatus === "provisional"` renders `"Provisional offline result — authoritative diagnosis will synchronize when you are back online."`, even when the device is online and the backend returned `500` or `429`.

---

## 2. Submission Flow Trace to `/api/authority/attempt`

1. `useSessionLoop.js` (line 332) calls `submitAnswerUseCase.execute(...)`.
2. `SubmitAnswer.js` (lines 195–217) builds `authorityPayload` and calls `await this._callAuthorityAttempt(authorityPayload)`.
3. `_callAuthorityAttempt` (`SubmitAnswer.js` lines 106–143):
   - Checks `isNetworkOnline()` (`navigator.onLine !== false`, lines 41–44, 111).
   - Reads `getActiveSession()` (`supabase.js` lines 73–88, line 117).
   - Resolves `apiBase = resolveApiBase()` (`SubmitAnswer.js` lines 28–39) and sends `POST ${apiBase}/authority/attempt` with `Authorization: Bearer ${session.access_token}` (lines 124–132).
4. `backend/app.js` (lines 44, 140, 810–819) applies `cors(createCorsOptions())`, registers `GET /health`, and mounts `createAuthorityRouter` at `/api/authority`.
5. `backend/routes/authorityRoutes.js` (lines 31–80) handles `POST /attempt`: runs `gradeLimiter`, `authenticateWritableRequest(req, activeSupabase)` (returning `401` or `403` on auth/deletion lock), and `evaluateAuthoritativeAttempt(...)`, returning `200` with `{ evaluation, diagnosis, feedbackDto }` (or `400`/`409`/`422`/`500`).
6. On return to `SubmitAnswer.js` (lines 273–291), `feedbackDto = authorityResponse.feedbackDto || null` and `authorityStatus = authorityResponse.authority_status || AUTHORITY_STATUS.SERVER_VERIFIED` (`"authoritative"` on line 484).
7. `useSessionLoop.js` (lines 419–428) spreads `feedbackRes` into `setFeedback`, which `FeedbackDisplay.jsx` (lines 726–740) passes to `TeacherFeedbackView.jsx` (line 229).

---

## 3. Every Provisional Fallback Condition Found

| Condition | Exact Location | Why It Triggers Provisional Offline |
|---|---|---|
| `navigator.onLine === false` or `typeof fetch !== "function"` | `SubmitAnswer.js:111-115` | Throws `OFFLINE_UNAVAILABLE` (`isNetworkError = true`) -> `isProvisional = true` (`:228`) |
| Missing or expired `shifter_cached_session` | `SubmitAnswer.js:117-122`, `supabase.js:73-88` | Throws `NO_ACTIVE_SESSION` (`isNetworkError = true`) -> `isProvisional = true` (`:228`) |
| HTTP `404`, `429`, `500`, `502`, `503`, `504` | `SubmitAnswer.js:46-48, 135-141, 219-230` | `isRejectionStatus(status)` is `false` -> `err.rejected = false` -> `isProvisional = true` (`:228`) |
| `fetch` rejects (DNS, connection refused, CORS block, `AbortError` timeout) | `SubmitAnswer.js:125-132, 218-230` | Caught in `catch (err)` without `rejected` -> `isProvisional = true` (`:228`) |
| Invalid JSON on a `200` response | `SubmitAnswer.js:134` | `response.json().catch(() => ({}))` silently returns `{}`! Then `authorityResponse.feedbackDto` is `undefined`, `authorityStatus` becomes `"authoritative"` with `feedbackDto: null`, `isCorrect: false` (loses authoritative DTO without throwing) |
| Offline provisional evaluation returns `needsOnlineEvaluation` | `SubmitAnswer.js:331-333`, `TeacherFeedbackView.jsx:70` | `evaluationState` becomes `"unsupported_offline_evaluation"` and renders `"Provisional offline result..."` |

---

## 4. Network & HTTP Failure Classification Audit

| Failure Mode | Current Behaviour in `SubmitAnswer.js` | Correctly Classified? |
|---|---|---|
| Device genuinely offline (`navigator.onLine === false`) | `isProvisional = true`, `authorityStatus: "provisional"` | Yes |
| Missing / expired local session (`NO_ACTIVE_SESSION`) | `isProvisional = true`, labelled offline (`:117-122`) | **No** (should be auth/session error or refreshed via `supabase.auth.getSession()`) |
| HTTP `401` / `403` | `authorityRejected = true`, `authorityStatus: "authority_rejected"` | Partial (not labelled offline, but grouped with invalid-submission rejection) |
| HTTP `400` / `409` / `422` | `authorityRejected = true`, `authorityStatus: "authority_rejected"` | Yes |
| HTTP `404` | `isProvisional = true`, labelled offline | **No** (endpoint/configuration error) |
| HTTP `429` | `isProvisional = true`, labelled offline | **No** (rate limit) |
| HTTP `500` / `502` / `503` / `504` | `isProvisional = true`, labelled offline | **No** (backend/server error) |
| Request timeout (`AbortError`) | No timeout configured; if aborted, `isProvisional = true`, labelled offline | **No** (timeout failure) |
| DNS / connection refused / CORS block (`TypeError`) | `isProvisional = true`, labelled offline | **No** (cannot distinguish from device offline) |
| Invalid JSON on `200 OK` | Silently becomes `{}` (`:134`), `isCorrect: false`, `feedbackDto: null` | **No** (silent data loss) |

---

## 5. Backend Availability & URL Configuration Findings

- **Frontend API base URL (`SubmitAnswer.js:28-39`, `networkService.js:44-52`):**
  - Production (`env.PROD`): uses `VITE_API_URL` if set, `http*`, and not `localhost`/`vercel.app`; otherwise falls back to `"https://shifter-i49i.onrender.com"`. `frontend/.env` sets `VITE_API_URL=https://shifter-i49i.onrender.com`, so `resolveApiBase()` yields `"https://shifter-i49i.onrender.com/api"`.
  - Development: `frontend/.env.development` sets `VITE_API_URL=http://localhost:3001`, yielding `"http://localhost:3001/api"`.
- **Backend endpoints (`backend/app.js`, `backend/routes/authorityRoutes.js`):**
  - `GET /health` is registered at `backend/app.js:140` (`200 { ok: true }`).
  - `POST /api/authority/attempt` is registered at `backend/app.js:810-819` and `backend/routes/authorityRoutes.js:31`.
  - Authentication is required via `authenticateWritableRequest` (`backend/routes/authorityRoutes.js:34`, `backend/middleware/security.js:203`).
  - CORS allows `https://tixar-iota.vercel.app`, `https://localhost`, and `capacitor://localhost` (`backend/tests/security.test.js` verified).
  - *Note:* Live network reachability to `https://shifter-i49i.onrender.com/health` was not probed from this offline sandbox environment.

---

## 6. Required Runtime Scenarios (Executed via `SubmitAnswerUseCase`)

Executed in Node against `frontend/src/application/use-cases/SubmitAnswer.js`:

| Scenario | Observed `authorityStatus` | Observed `evaluationState` | Observed Message / Code | Verdict |
|---|---|---|---|---|
| 1. Internet connected, backend healthy (valid DTO) | `"authoritative"` | `"incorrect"` | `"Review your equation step."` | **PASS** |
| 2. Internet connected, backend returns `500` | `"provisional"` (`pendingAuthority: true`) | `"unsupported_offline_evaluation"` | `"Provisional offline check: ..."` | **FAIL (False offline)** |
| 3a. Internet connected, invalid auth (`401`) | `"authority_rejected"` | `"authority_rejected"` | `"Unauthorized"` (`UNAUTHORIZED`, `401`) | **PARTIAL** (rejected, not labelled auth error) |
| 3b. Internet connected, missing/expired local session | `"provisional"` (`pendingAuthority: true`) | `"unsupported_offline_evaluation"` | `"Provisional offline check: ..."` | **FAIL (False offline)** |
| 4. Internet connected, invalid submission (`422`) | `"authority_rejected"` | `"authority_rejected"` | `"Invalid question_key"` (`422`) | **PASS** |
| 5. Internet connected, request timeout (`AbortError`) | `"provisional"` (`pendingAuthority: true`) | `"unsupported_offline_evaluation"` | `"Provisional offline check: ..."` | **FAIL (False offline)** |
| 6. Device genuinely offline (`navigator.onLine = false`) | `"provisional"` (`pendingAuthority: true`) | `"unsupported_offline_evaluation"` | `"Provisional offline check: ..."` | **PASS** |
| 7. Internet connected, HTTP `429` rate limit | `"provisional"` (`pendingAuthority: true`) | `"unsupported_offline_evaluation"` | `"Provisional offline check: ..."` | **FAIL (False offline)** |

---

## 7. Recommended Minimal Fix (Not Applied — Read-Only Audit)

1. **Refresh session before failing auth (`SubmitAnswer.js:117-122`):** If `getActiveSession()` is null/expired while online, call `await supabase.auth.getSession()` (or `refreshSession()`). If still unauthenticated, return an explicit `auth_required` / `authority_rejected` state rather than throwing `NO_ACTIVE_SESSION` with `isNetworkError = true`.
2. **Add explicit failure taxonomy in `_callAuthorityAttempt` & `execute` (`SubmitAnswer.js:46-48, 125-142, 218-230`):**
   - Only classify as `"provisional"` offline when `navigator.onLine === false` (or an offline-queued fallback explicitly distinguishes `pending_sync` due to connectivity vs server error).
   - Add an `AbortController` timeout (e.g., `15_000 ms`) and classify `AbortError` as `request_timeout`.
   - Classify HTTP `401`/`403` as `auth_error`, `400`/`409`/`422` as `submission_rejected`, `429` as `rate_limited`, `404`/`5xx` as `backend_error`, and invalid JSON on `200 OK` as `invalid_server_response` (never silently `{}`).
3. **Update `TeacherFeedbackView.jsx` (`lines 70-94`):** Only display `"Provisional offline result — authoritative diagnosis will synchronize when you are back online."` when `authorityStatus === "provisional"` AND `failureKind === "offline"`; render clear non-offline messages for `backend_error`, `request_timeout`, and `auth_error`.
