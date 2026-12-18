/**
 * Universal Curriculum Context Contract (Phase 4.1)
 *
 * Preserves curriculum identity across all subjects, topics, subtopics, and skills
 * without fabricating missing identifiers.
 */

function cleanId(val) {
  if (val === undefined || val === null) return null;
  const s = String(val).trim();
  return s.length > 0 ? s : null;
}

export function createCurriculumContext({
  subjectId = null,
  chapterId = null,
  topicId = null,
  subtopicId = null,
  skillId = null,
  subskillId = null,
  learningObjectiveId = null,
  questionId = null,
  curriculumVersion = null,
} = {}) {
  const ctx = {
    subjectId: cleanId(subjectId),
    chapterId: cleanId(chapterId),
    topicId: cleanId(topicId),
    subtopicId: cleanId(subtopicId),
    skillId: cleanId(skillId),
    subskillId: cleanId(subskillId),
    learningObjectiveId: cleanId(learningObjectiveId),
    questionId: questionId === 0 ? 0 : cleanId(questionId),
    curriculumVersion: cleanId(curriculumVersion),
  };

  const missingFields = [];
  if (!ctx.subjectId) missingFields.push("subjectId");
  if (!ctx.topicId) missingFields.push("topicId");
  if (!ctx.skillId) missingFields.push("skillId");

  return Object.freeze({
    ...ctx,
    missingFields: Object.freeze(missingFields),
    isSkillScoped: Boolean(ctx.skillId),
    isFullySpecified: Boolean(
      ctx.subjectId && ctx.topicId && ctx.subtopicId && ctx.skillId && ctx.learningObjectiveId
    ),
  });
}

export function extractCurriculumContextFromQuestion(question = {}, defaults = {}) {
  const q = question && typeof question === "object" ? question : {};
  const sc = q.skillContract && typeof q.skillContract === "object" ? q.skillContract : {};

  return createCurriculumContext({
    subjectId: defaults.subjectId ?? q.subjectId ?? q.subject_id ?? q.subject ?? null,
    chapterId: defaults.chapterId ?? q.chapterId ?? q.chapter_id ?? q.chapter ?? null,
    topicId: defaults.topicId ?? q.topicId ?? q.topic_id ?? q.topic ?? null,
    subtopicId: defaults.subtopicId ?? q.subtopicId ?? q.subtopic_id ?? q.subtopic ?? null,
    skillId: defaults.skillId ?? q.skillId ?? q.skill_id ?? sc.skillId ?? null,
    subskillId: defaults.subskillId ?? q.subskillId ?? q.subskill_id ?? sc.subskillId ?? null,
    learningObjectiveId:
      defaults.learningObjectiveId ?? q.learningObjectiveId ?? q.learning_objective_id ?? sc.learningObjectiveId ?? null,
    questionId: defaults.questionId ?? q.id ?? q.questionId ?? null,
    curriculumVersion: defaults.curriculumVersion ?? q.curriculumVersion ?? q.content_version ?? null,
  });
}

export function validateCurriculumContext(ctx, { requireSkill = false } = {}) {
  if (!ctx || typeof ctx !== "object") {
    throw new Error("[CurriculumContext] Context object is required");
  }
  if (!ctx.subjectId) {
    throw new Error("[CurriculumContext] subjectId is required");
  }
  if (!ctx.topicId) {
    throw new Error("[CurriculumContext] topicId is required");
  }
  if (requireSkill && !ctx.skillId) {
    throw new Error("[CurriculumContext] skillId is required when requireSkill=true");
  }
  return true;
}
