import { describe, it, expect } from "vitest";
import { spacedRepo } from "../repository/spacedRepo.js";

function createInMemorySpacedDb() {
  const rows = new Map();
  const outbox = [];
  return {
    rows,
    outbox,
    spaced_reviews: {
      async get([uid, topicId]) {
        return rows.get(`${uid}::${topicId}`) || null;
      },
      async put(record) {
        rows.set(`${record.user_id}::${record.topic_id}`, record);
      },
      where(field) {
        return {
          equals(value) {
            return {
              async toArray() {
                return [...rows.values()].filter((r) => r[field] === value);
              },
            };
          },
        };
      },
    },
    sync_outbox: {
      async get() { return null; },
      async put(item) { outbox.push(item); },
      where(field) {
        return {
          equals(value) {
            return {
              async first() {
                return outbox.find((item) => item[field] === value) || null;
              },
            };
          },
        };
      },
    },
    async transaction(_mode, _tables, fn) {
      return await fn();
    },
  };
}

describe("P0-3: spacedRepo.getAllReviews & learning_state persistence", () => {
  it("persists learning_state and mastery_score and scopes getAllReviews by userId", async () => {
    const mockDb = createInMemorySpacedDb();

    await spacedRepo.updateReviewSchedule("Fractions", false, "medium", {
      sid: "math",
      cid: "fractions",
      userId: "user_1",
      hasConfirmedMisconception: true,
      _db: mockDb,
    });

    await spacedRepo.updateReviewSchedule("Algebra", true, "high", {
      sid: "math",
      cid: "algebra",
      userId: "user_2",
      _db: mockDb,
    });

    const user1Reviews = await spacedRepo.getAllReviews("user_1", { _db: mockDb });
    expect(user1Reviews).toHaveLength(1);
    expect(user1Reviews[0].topic_id).toBe("Fractions");
    expect(user1Reviews[0].learning_state).toBe("misconception");
    expect(user1Reviews[0].mastery_score).toBeLessThan(0.3);

    const user2Reviews = await spacedRepo.getAllReviews("user_2", { _db: mockDb });
    expect(user2Reviews).toHaveLength(1);
    expect(user2Reviews[0].topic_id).toBe("Algebra");
    expect(user2Reviews[0].learning_state).toBe("learning");
    expect(user2Reviews[0].mastery_score).toBeGreaterThan(0.5);
  });
});
