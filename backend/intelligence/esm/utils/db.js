import Dexie from "dexie";

// Initialize the database for Tixar learning progress
export const db = new Dexie("TixarProgressDB");

// Version 1 (legacy schema)
db.version(1).stores({
  mastered: "topicKey", // topicKey format: "subjectId|chapterId|topicName"
});

// Version 2: Drop legacy objectStore so primary key can be changed without UpgradeError
db.version(2).stores({
  mastered: null,
});

// Version 3: user-scoped mastered topics with compound primary key
db.version(3).stores({
  mastered: "[userId+topicKey], userId, topicKey",
});

// Non-destructive open error handling (Phase 5 / 3D-5):
// Never silently delete TixarProgressDB on UpgradeError/DatabaseClosedError.
export let legacyDbOpenError = null;
db.open().catch((err) => {
  legacyDbOpenError = err;
  console.warn("[TixarProgressDB] Failed to open legacy database (non-destructive):", err?.message || err);
});

export default db;
