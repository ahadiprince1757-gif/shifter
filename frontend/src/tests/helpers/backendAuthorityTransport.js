import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { evaluateAuthoritativeAttempt } = require("../../../../backend/services/attemptAuthorityService.js");

export function createTestBackendAuthorityTransport(questionsByIdOrFn) {
  return async (payload) => {
    const qKey = String(payload.question_key ?? payload.question_id ?? "");
    const resolveQuestion = async () => {
      if (typeof questionsByIdOrFn === "function") {
        return questionsByIdOrFn(qKey, payload);
      }
      if (questionsByIdOrFn && typeof questionsByIdOrFn === "object") {
        return questionsByIdOrFn[qKey] || null;
      }
      return null;
    };

    return await evaluateAuthoritativeAttempt({
      payload,
      userId: payload.user_id || "test_user",
      resolveQuestion,
      supabase: null,
    });
  };
}
