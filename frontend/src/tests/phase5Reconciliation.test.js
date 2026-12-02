import { describe, it, expect, beforeEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  RemoteHydrationService,
  computeKeysetOverlapFloor,
  canonicalJsonStringify,
  mergeNotesDeterministically,
} from "../infrastructure/sync/RemoteHydrationService.js";
import { migrateLegacyProgressForUser } from "../infrastructure/persistence/LegacyProgressMigration.js";
import { circuitBreaker, CIRCUIT_STATE } from "../infrastructure/network/CircuitBreaker.js";
import { gradeAnswer } from "../api.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function makeMemoryStore(initial = [], keyFn = (r) => r.id) {
  const rows = [...initial];
  return {
    rows,
    async toArray() {
      return rows.map((r) => ({ ...r }));
    },
    async get(key) {
      const target = Array.isArray(key) ? JSON.stringify(key) : key;
      return rows.find((r) => {
        const k = keyFn(r);
        return (Array.isArray(k) ? JSON.stringify(k) : k) === target;
      }) || null;
    },
    async put(record) {
      const target = Array.isArray(keyFn(record)) ? JSON.stringify(keyFn(record)) : keyFn(record);
      const idx = rows.findIndex((r) => {
        const k = keyFn(r);
        return (Array.isArray(k) ? JSON.stringify(k) : k) === target;
      });
      if (idx >= 0) rows[idx] = { ...rows[idx], ...record };
      else rows.push({ ...record });
    },
    async add(record) {
      rows.push({ id: rows.length + 1, ...record });
    },
  };
}

describe("Phase 5 — Offline / Cross-Device Sync Reconciliation (3D v4.1)", () => {
  beforeEach(() => {
    circuitBreaker.reset();
  });

  it("computes 60s bounded overlap floor and canonical JSON stringification", () => {
    expect(computeKeysetOverlapFloor("2026-12-02T10:01:00.000Z", 60)).toBe(
      "2026-12-02T10:00:00.000Z"
    );
    expect(canonicalJsonStringify({ b: 2, a: { d: 4, c: 3 } })).toBe('{"a":{"c":3,"d":4},"b":2}');
  });

  it("reconciles progress, SM-2 spaced reviews, achievements, and dirty notes while protecting pending outbox items", async () => {
    const db = {
      sync_outbox: makeMemoryStore([
        {
          id: 1,
          user_id: "user_1",
          entity_id: "math|ch1|protected topic",
          status: "PENDING",
          payload: { topic_key: "math|ch1|protected topic" },
        },
      ]),
      user_progress: makeMemoryStore([], (r) => r.id),
      spaced_reviews: makeMemoryStore([], (r) => [r.user_id, r.topic_id]),
      user_achievements: makeMemoryStore([], (r) => [r.user_id, r.achievement_name]),
      user_notes: makeMemoryStore(
        [
          {
            user_id: "user_1",
            topic_id: "Fractions",
            topic_key: "math|ch1|fractions",
            content: "Local unsynced note",
            local_dirty: true,
          },
        ],
        (r) => [r.user_id, r.topic_id]
      ),
      user_note_revisions: makeMemoryStore([], (r) => [r.user_id, r.topic_key, r.revision_hash]),
      quarantined_sync_items: makeMemoryStore([]),
      sync_checkpoints: makeMemoryStore([], (r) => [r.user_id, r.entity_type]),
    };

    const mockSupabase = {
      from(table) {
        return {
          select() { return this; },
          eq() { return this; },
          order() { return this; },
          limit() { return this; },
          gte() { return this; },
          then(resolve) {
            if (table === "progress") {
              return resolve({
                data: [
                  {
                    id: 10,
                    user_id: "user_1",
                    topic_key: "math|ch1|protected topic",
                    topic_title: "Protected Topic",
                    completed: true,
                    mastered: false,
                    updated_at: "2026-12-02T10:00:00.000Z",
                  },
                  {
                    id: 11,
                    user_id: "user_1",
                    topic_key: "math|ch1|integers",
                    topic_title: "Integers",
                    completed: true,
                    mastered: true,
                    mastery_score: 95,
                    updated_at: "2026-12-02T10:05:00.000Z",
                  },
                ],
                error: null,
              });
            }
            if (table === "spaced_reviews") {
              return resolve({
                data: [
                  {
                    id: 20,
                    user_id: "user_1",
                    topic_key: "math|ch1|integers",
                    topic_title: "Integers",
                    ease_factor: 0.4, // Invalid SM-2 ease_factor -> must quarantine
                    interval_days: 3,
                    repetitions: 1,
                    updated_at: "2026-12-02T10:05:00.000Z",
                  },
                ],
                error: null,
              });
            }
            if (table === "user_notes") {
              return resolve({
                data: [
                  {
                    id: 30,
                    user_id: "user_1",
                    topic_key: "math|ch1|fractions",
                    topic_title: "Fractions",
                    content: "Remote device note",
                    updated_at: "2026-12-02T10:06:00.000Z",
                  },
                ],
                error: null,
              });
            }
            if (table === "achievements") {
              return resolve({
                data: [{ achievement_name: "First Step" }, { achievement_name: "Topic Master" }],
                error: null,
              });
            }
            return resolve({ data: [], error: null });
          },
        };
      },
    };

    const service = new RemoteHydrationService({ database: db, supabaseClient: mockSupabase });
    const summary = await service.hydrateUser("user_1");

    expect(summary.hydrated).toBe(true);
    expect(summary.progress.skippedPending).toBe(1);
    expect(summary.progress.applied).toBe(1);
    expect(summary.spaced_reviews.quarantined).toBe(1);
    expect(db.quarantined_sync_items.rows[0].reason).toBe("INVALID_SM2_INVARIANT");
    expect(summary.achievements.added).toBe(2);
    expect(summary.user_notes.merged).toBe(1);
    expect(db.user_notes.rows[0].content).toBe(
      mergeNotesDeterministically("Local unsynced note", "Remote device note")
    );
    expect(db.user_note_revisions.rows.length).toBe(1);
  });

  it("non-destructively migrates TixarProgressDB.mastered into ShifterLocalDB_v2.user_progress", async () => {
    const legacyDb = {
      mastered: makeMemoryStore([
        { userId: "user_1", topicKey: "math|numbers|Order of Operations" },
        { userId: "user_2", topicKey: "physics|motion|Velocity" },
      ]),
    };
    const targetDb = {
      user_progress: makeMemoryStore([], (r) => r.id),
    };

    const res = await migrateLegacyProgressForUser({
      legacyDb,
      targetDb,
      userId: "user_1",
    });

    expect(res.migrated).toBe(1);
    expect(res.verified).toBe(true);
    expect(targetDb.user_progress.rows.length).toBe(1);
    expect(targetDb.user_progress.rows[0].topic_key).toBe("math|numbers|Order of Operations");
    // Legacy DB remains intact
    expect(legacyDb.mastered.rows.length).toBe(2);
  });

  it("wires ClassifiedCircuitBreaker to trip on 5xx, ignore 4xx, and fail fast when OPEN", async () => {
    circuitBreaker.recordFailure({ status: 404, message: "Not Found" });
    expect(circuitBreaker.state).toBe(CIRCUIT_STATE.CLOSED);

    for (let i = 0; i < 3; i++) {
      circuitBreaker.recordFailure({ status: 503, message: "Service Unavailable" });
    }
    expect(circuitBreaker.state).toBe(CIRCUIT_STATE.OPEN);

    await expect(gradeAnswer({ sid: "math", cid: "numbers", topic: "BODMAS", qId: 0, answer: "12" })).rejects.toThrow(
      /CIRCUIT_OPEN/
    );
  });

  it("disarms Dexie.delete('TixarProgressDB') and supports topic_key in useMasteredTopics", () => {
    const utilsDbSrc = fs.readFileSync(path.resolve(__dirname, "../utils/db.js"), "utf8");
    expect(utilsDbSrc).not.toMatch(/Dexie\.delete\("TixarProgressDB"\)/);

    const hookSrc = fs.readFileSync(path.resolve(__dirname, "../hooks/useMasteredTopics.js"), "utf8");
    expect(hookSrc).toMatch(/item\?\.topic_key/);
  });
});
