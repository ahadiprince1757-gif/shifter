import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { requestAccountDeletion } from "../services/accountService.js";
import { getActiveSession } from "../supabase.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function makeMemoryTable(initial = []) {
  const rows = [...initial];
  return {
    rows,
    where(field) {
      return {
        equals(val) {
          return {
            async delete() {
              let removed = 0;
              for (let i = rows.length - 1; i >= 0; i--) {
                if (rows[i][field] === val) {
                  rows.splice(i, 1);
                  removed++;
                }
              }
              return removed;
            },
          };
        },
      };
    },
    async toArray() {
      return [...rows];
    },
    async clear() {
      rows.length = 0;
    },
    async bulkDelete(keys) {
      for (const k of keys) {
        const idx = rows.findIndex((r) =>
          Array.isArray(k)
            ? `${r.userId}|${r.topicKey}` === `${k[0]}|${k[1]}`
            : r.id === k
        );
        if (idx >= 0) rows.splice(idx, 1);
      }
    },
  };
}

describe("Phase 2/3 — Local Account Deletion, Evidence Purge & Multi-Account Isolation", () => {
  it("purges session, outbox, local_attempt_evidence, and user_A Dexie/storage while preserving user_B and shared curriculum", async () => {
    const store = new Map([
      ["shifter_cached_session", JSON.stringify({ access_token: "tok_A", user: { id: "user_A" } })],
      ["shifter_current_user_id", "user_A"],
      ["tixar_onboarded", "true"],
      ["Tixar_mastered_user_A", '["math|num|1"]'],
      ["Tixar_mastered_last_fetch_user_A", "1700000000"],
      ["lastTopic_user_A", '{"subjectId":"math"}'],
      ["tixar_learning_events_user_A", '[{"type":"lesson_opened"}]'],
      ["Tixar_mastered_user_B", '["physics|motion|1"]'],
      ["lastTopic_user_B", '{"subjectId":"physics"}'],
    ]);
    const mockStorage = {
      getItem: (k) => store.get(k) ?? null,
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    };
    const mockSessionStorage = {
      removeItem: () => {},
    };

    const mockDb = {
      curriculum: makeMemoryTable([{ id: "math", name: "Mathematics" }]),
      topics: makeMemoryTable([{ id: 1, title: "Integers" }]),
      sync_metadata: makeMemoryTable([{ table_name: "curriculum", last_synced_at: "2026-12-01" }]),
      sync_outbox: makeMemoryTable([
        { id: 1, user_id: "user_A", entity_type: "attempt" },
        { id: 2, user_id: "user_B", entity_type: "attempt" },
      ]),
      pending_mistake_sync: makeMemoryTable([
        { id: 1, op: "save", user_id: "user_A" },
        { id: 2, op: "save", user_id: "user_B" },
        { id: 3, op: "legacy_unowned" },
      ]),
      change_log: makeMemoryTable([
        { id: 1, type: "progress_update", user_id: "user_A" },
        { id: 2, type: "progress_update", user_id: "user_B" },
      ]),
      local_attempts: makeMemoryTable([
        { id: 101, submission_id: "sub_A1", user_id: "user_A" },
        { id: 202, submission_id: "sub_B1", user_id: "user_B" },
      ]),
      local_attempt_evidence: makeMemoryTable([
        { id: 1, attempt_id: 101, skill_id: "skill_1" },
        { id: 2, attempt_id: "sub_A1", skill_id: "skill_2" },
        { id: 3, attempt_id: 202, skill_id: "skill_3" },
      ]),
      pending_attempts_sync: makeMemoryTable([
        { id: 1, user_id: "user_A" },
        { id: 2, user_id: "user_B" },
      ]),
      local_repair_events: makeMemoryTable([{ id: 1, user_id: "user_A" }]),
      local_learner_skill_state: makeMemoryTable([{ id: 1, user_id: "user_A" }]),
      user_mistakes: makeMemoryTable([
        { id: 1, user_id: "user_A" },
        { id: 2, user_id: "user_B" },
      ]),
      user_progress: makeMemoryTable([
        { id: 1, user_id: "user_A" },
        { id: 2, user_id: "user_B" },
      ]),
      user_achievements: makeMemoryTable([{ id: 1, user_id: "user_A" }]),
      spaced_reviews: makeMemoryTable([{ id: 1, user_id: "user_A" }]),
      user_notes: makeMemoryTable([
        { id: 1, user_id: "user_A" },
        { id: 2, user_id: "user_B" },
      ]),
      user_note_revisions: makeMemoryTable([{ id: 1, user_id: "user_A" }]),
      sync_checkpoints: makeMemoryTable([{ id: 1, user_id: "user_A" }]),
      quarantined_sync_items: makeMemoryTable([{ id: 1, user_id: "user_A" }]),
    };

    const mockLegacyDb = {
      mastered: makeMemoryTable([
        { userId: "user_A", topicKey: "math|num|1" },
        { userId: "user_B", topicKey: "physics|motion|1" },
      ]),
    };

    let calledMethod = null;
    const result = await requestAccountDeletion({
      accessToken: "tok_A",
      userId: "user_A",
      apiBase: "https://api.tixar.test/api",
      fetchFn: async (_url, opts) => {
        calledMethod = opts.method;
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            deleted: true,
            verified: true,
            status: "COMPLETED",
          }),
        };
      },
      database: mockDb,
      legacyDb: mockLegacyDb,
      supabaseClient: { auth: { signOut: async () => {} } },
      storage: mockStorage,
      sessionStorageRef: mockSessionStorage,
    });

    expect(calledMethod).toBe("DELETE");
    expect(result.deleted).toBe(true);
    expect(result.status).toBe("COMPLETED");

    // User A localStorage cleared; User B localStorage preserved
    expect(mockStorage.getItem("shifter_cached_session")).toBeNull();
    expect(mockStorage.getItem("shifter_current_user_id")).toBeNull();
    expect(mockStorage.getItem("tixar_onboarded")).toBeNull();
    expect(mockStorage.getItem("Tixar_mastered_user_A")).toBeNull();
    expect(mockStorage.getItem("tixar_learning_events_user_A")).toBeNull();
    expect(mockStorage.getItem("Tixar_mastered_user_B")).toBe('["physics|motion|1"]');
    expect(mockStorage.getItem("lastTopic_user_B")).toBe('{"subjectId":"physics"}');
    expect(getActiveSession()).toBeNull();

    // Shared curriculum preserved
    expect(mockDb.curriculum.rows.length).toBe(1);
    expect(mockDb.topics.rows.length).toBe(1);
    expect(mockDb.sync_metadata.rows.length).toBe(1);

    // User A records & local_attempt_evidence purged; User B untouched
    expect(mockDb.sync_outbox.rows.map((r) => r.user_id)).toEqual(["user_B"]);
    expect(mockDb.pending_mistake_sync.rows.map((r) => r.user_id)).toEqual(["user_B"]);
    expect(mockDb.change_log.rows.map((r) => r.user_id)).toEqual(["user_B"]);
    expect(mockDb.local_attempts.rows.map((r) => r.user_id)).toEqual(["user_B"]);
    expect(mockDb.local_attempt_evidence.rows.map((r) => r.attempt_id)).toEqual([202]);
    expect(mockDb.user_mistakes.rows.map((r) => r.user_id)).toEqual(["user_B"]);
    expect(mockDb.user_progress.rows.map((r) => r.user_id)).toEqual(["user_B"]);
    expect(mockDb.user_notes.rows.map((r) => r.user_id)).toEqual(["user_B"]);
    expect(mockLegacyDb.mastered.rows.map((r) => r.userId)).toEqual(["user_B"]);
  });

  it("refuses to purge local state or report success when server does not confirm COMPLETED", async () => {
    const store = new Map([["shifter_current_user_id", "user_A"]]);
    const mockStorage = {
      getItem: (k) => store.get(k) ?? null,
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    };
    await expect(
      requestAccountDeletion({
        accessToken: "tok_A",
        userId: "user_A",
        apiBase: "https://api.tixar.test/api",
        fetchFn: async () => ({
          ok: false,
          status: 500,
          json: async () => ({
            error: "Verification incomplete",
            code: "VERIFICATION_INCOMPLETE",
            deletionStatus: "FAILED_RETRYABLE",
          }),
        }),
        database: { local_attempts: makeMemoryTable([{ id: 1, user_id: "user_A" }]) },
        legacyDb: null,
        supabaseClient: { auth: { signOut: async () => {} } },
        storage: mockStorage,
        sessionStorageRef: { removeItem: () => {} },
      })
    ).rejects.toMatchObject({
      code: "VERIFICATION_INCOMPLETE",
      deletionStatus: "FAILED_RETRYABLE",
    });
    expect(store.get("shifter_current_user_id")).toBe("user_A");
  });

  it("never exposes service_role credentials anywhere in frontend/src", () => {
    const srcRoot = path.resolve(__dirname, "..");
    const stack = [srcRoot];
    const matches = [];
    while (stack.length > 0) {
      const dir = stack.pop();
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (entry.name !== "tests") stack.push(full);
        } else if (/\.(js|jsx|ts|tsx)$/.test(entry.name)) {
          const content = fs.readFileSync(full, "utf8");
          if (/SUPABASE_SERVICE_ROLE_KEY|service_role/.test(content)) {
            matches.push(full);
          }
        }
      }
    }
    expect(matches).toEqual([]);
  }, 15000);
});
