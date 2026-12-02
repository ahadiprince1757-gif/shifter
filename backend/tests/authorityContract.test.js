const assert = require("node:assert/strict");
const {
  AUTHORITY_STATUS,
  DATA_CATEGORIES,
  CLIENT_OBSERVATION_FIELDS,
  SERVER_AUTHORITATIVE_FIELDS,
  CONTRACT_VERSIONS,
  VERSION_STAMP_SCHEMA,
  createVersionStamp,
  validateVersionStamp,
  isAuthoritativeStatus,
  normalizeAuthorityStatus,
  extractClientObservations,
} = require("../contracts/authorityContract");

assert.deepEqual(Object.values(AUTHORITY_STATUS), [
  "PROVISIONAL_CLIENT",
  "SERVER_VERIFIED",
  "SERVER_OVERRIDDEN",
  "INCONCLUSIVE",
]);

assert.deepEqual(Object.values(DATA_CATEGORIES), [
  "RAW_EVIDENCE",
  "PROVISIONAL_CLIENT_OBSERVATION",
  "SERVER_AUTHORITATIVE_RESULT",
  "SERVER_DERIVED_STATE",
]);

assert.equal(CLIENT_OBSERVATION_FIELDS.length, 5);
assert.equal(SERVER_AUTHORITATIVE_FIELDS.includes("authority_status"), true);
assert.equal(VERSION_STAMP_SCHEMA.length, 5);

const stamp = createVersionStamp({ content_version: "2.0.0" });
assert.equal(validateVersionStamp(stamp), true);
assert.equal(stamp.content_version, "2.0.0");
assert.equal(stamp.schema_version, CONTRACT_VERSIONS.SCHEMA_VERSION);

assert.equal(isAuthoritativeStatus("SERVER_VERIFIED"), true);
assert.equal(isAuthoritativeStatus("CLIENT_FINAL"), false);
assert.equal(normalizeAuthorityStatus("CLIENT_FINAL"), AUTHORITY_STATUS.PROVISIONAL_CLIENT);

const obs = extractClientObservations({ isCorrect: false, score: 0, skillId: "alg_1" });
assert.equal(obs.client_is_correct, false);
assert.equal(obs.client_score, 0);
assert.equal(obs.client_skill_id, "alg_1");

console.log("backend/tests/authorityContract.test.js: ALL CHECKS PASSED");
