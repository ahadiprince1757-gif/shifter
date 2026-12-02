/**
 * Authority & Versioned Contract Constants (Phase 1)
 *
 * Enforces the Tixar Trust Boundary:
 *   RAW EVIDENCE -> VERIFICATION -> AUTHORITY
 *
 * The client may evaluate and diagnose provisionally offline (`PROVISIONAL_CLIENT`),
 * but only trusted server/database verification can emit `SERVER_VERIFIED`,
 * `SERVER_OVERRIDDEN`, or server-authoritative `INCONCLUSIVE`.
 */

export const AUTHORITY_STATUS = Object.freeze({
  PROVISIONAL_CLIENT: "PROVISIONAL_CLIENT",
  SERVER_VERIFIED: "SERVER_VERIFIED",
  SERVER_OVERRIDDEN: "SERVER_OVERRIDDEN",
  INCONCLUSIVE: "INCONCLUSIVE",
});

export const DATA_CATEGORIES = Object.freeze({
  RAW_EVIDENCE: "RAW_EVIDENCE",
  PROVISIONAL_CLIENT_OBSERVATION: "PROVISIONAL_CLIENT_OBSERVATION",
  SERVER_AUTHORITATIVE_RESULT: "SERVER_AUTHORITATIVE_RESULT",
  SERVER_DERIVED_STATE: "SERVER_DERIVED_STATE",
});

export const CLIENT_OBSERVATION_FIELDS = Object.freeze([
  "client_is_correct",
  "client_score",
  "client_diagnosis",
  "client_skill_id",
  "client_verification_result",
]);

export const SERVER_AUTHORITATIVE_FIELDS = Object.freeze([
  "server_is_correct",
  "server_score",
  "server_diagnosis",
  "server_skill_id",
  "server_verification",
  "authority_status",
]);

export const CONTRACT_VERSIONS = Object.freeze({
  SCHEMA_VERSION: "1.0.0",
  CONTENT_VERSION: "1.0.0",
  QUESTION_VERSION: "1.0.0",
  GRADER_VERSION: "1.0.0",
  DIAGNOSTIC_ENGINE_VERSION: "1.0.0",
});

export const VERSION_STAMP_SCHEMA = Object.freeze([
  "content_version",
  "question_version",
  "grader_version",
  "diagnostic_engine_version",
  "schema_version",
]);

function normalizeVersionValue(value, fallback) {
  if (typeof value === "string" && value.trim().length > 0) {
    return value.trim();
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value);
  }
  return fallback;
}

export function createVersionStamp(overrides = {}) {
  const src = overrides && typeof overrides === "object" ? overrides : {};
  return {
    content_version: normalizeVersionValue(
      src.content_version ?? src.contentVersion,
      CONTRACT_VERSIONS.CONTENT_VERSION
    ),
    question_version: normalizeVersionValue(
      src.question_version ?? src.questionVersion,
      CONTRACT_VERSIONS.QUESTION_VERSION
    ),
    grader_version: normalizeVersionValue(
      src.grader_version ?? src.graderVersion,
      CONTRACT_VERSIONS.GRADER_VERSION
    ),
    diagnostic_engine_version: normalizeVersionValue(
      src.diagnostic_engine_version ?? src.diagnosticEngineVersion ?? src.client_engine_version,
      CONTRACT_VERSIONS.DIAGNOSTIC_ENGINE_VERSION
    ),
    schema_version: normalizeVersionValue(
      src.schema_version ?? src.schemaVersion,
      CONTRACT_VERSIONS.SCHEMA_VERSION
    ),
  };
}

export function validateVersionStamp(stamp) {
  if (!stamp || typeof stamp !== "object") {
    throw new Error("[AuthorityContract] Version stamp must be an object");
  }
  for (const field of VERSION_STAMP_SCHEMA) {
    const val = stamp[field];
    if (typeof val !== "string" || val.trim().length === 0) {
      throw new Error(`[AuthorityContract] Missing or invalid version field: ${field}`);
    }
  }
  return true;
}

export function isAuthoritativeStatus(status) {
  return Object.values(AUTHORITY_STATUS).includes(status);
}

export function normalizeAuthorityStatus(
  status,
  fallback = AUTHORITY_STATUS.PROVISIONAL_CLIENT
) {
  return isAuthoritativeStatus(status) ? status : fallback;
}

export function extractClientObservations(source = {}) {
  const src = source && typeof source === "object" ? source : {};
  return {
    client_is_correct:
      typeof src.client_is_correct === "boolean"
        ? src.client_is_correct
        : typeof src.isCorrect === "boolean"
        ? src.isCorrect
        : null,
    client_score:
      typeof src.client_score === "number"
        ? src.client_score
        : typeof src.score === "number"
        ? src.score
        : null,
    client_diagnosis: src.client_diagnosis ?? src.diagnosis ?? null,
    client_skill_id: src.client_skill_id ?? src.skill_id ?? src.skillId ?? null,
    client_verification_result:
      src.client_verification_result ?? src.verification_result ?? null,
  };
}
