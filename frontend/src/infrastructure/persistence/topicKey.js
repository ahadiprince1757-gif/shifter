/**
 * Canonical Deterministic Topic Key Contract (Phase 3B/3C)
 *
 * Eliminates fragile `topics.ilike(title)` remote lookups and NULL `topic_id`
 * uniqueness failures across `user_mistakes`, `progress`, `spaced_reviews`,
 * `user_notes`, and `question_attempts`.
 *
 * Format: `${normalizeSegment(subjectId)}|${normalizeSegment(chapterKey)}|${normalizeTitle(topicTitle)}`
 * Example: `math|numbers|Number Systems`
 */

function normalizeSegment(value, fallback = "general") {
  const cleaned = String(value ?? "").trim().toLowerCase();
  return cleaned || fallback;
}

function normalizeTitle(value) {
  return String(value ?? "").trim().replace(/\s+/g, " ");
}

/**
 * Builds the deterministic canonical topic_key.
 * Prefers an explicit immutable `canonicalTopicId` when provided (forward-compatible
 * with Phase 4 immutable curriculum identifiers), otherwise builds deterministic
 * `${sid}|${cid}|${normalizedTitle}` (verified 0 collisions across all 2,494
 * curriculum subtopics). Never double-prefixes an already pipe-delimited topicKey.
 */
export function buildTopicKey(
  subjectId,
  chapterKey,
  topicTitle,
  { canonicalTopicId = null } = {}
) {
  const explicitId = String(canonicalTopicId ?? "").trim();
  if (explicitId) {
    return explicitId;
  }

  const rawTitle = normalizeTitle(topicTitle);
  if (!rawTitle) return "";

  if (rawTitle.includes("|")) {
    const parts = rawTitle.split("|");
    if (parts.length >= 3) {
      const sid = normalizeSegment(parts[0], normalizeSegment(subjectId));
      const cid = normalizeSegment(parts[1], normalizeSegment(chapterKey));
      const title = normalizeTitle(parts.slice(2).join("|"));
      return title ? `${sid}|${cid}|${title}` : "";
    }
  }

  return `${normalizeSegment(subjectId)}|${normalizeSegment(chapterKey)}|${rawTitle}`;
}

export function parseTopicKey(topicKey) {
  const raw = String(topicKey ?? "").trim();
  if (!raw || !raw.includes("|")) {
    return { subjectId: "general", chapterKey: "general", topicTitle: raw };
  }
  const parts = raw.split("|");
  return {
    subjectId: normalizeSegment(parts[0]),
    chapterKey: normalizeSegment(parts[1]),
    topicTitle: normalizeTitle(parts.slice(2).join("|")),
  };
}
