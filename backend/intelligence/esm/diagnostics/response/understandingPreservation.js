/**
 * Understanding Preservation Model (Phase 2 — Milestone 2)
 *
 * Distinguishes strictly from evaluated evidence:
 * - demonstratedUnderstanding: skills/steps the learner actually demonstrated
 * - unresolvedUnderstanding: probable/unconfirmed items
 * - unprovenUnderstanding: intermediate skills not evidenced in the submission
 * - failedUnderstanding: skills/steps demonstrated incorrectly
 *
 * Rules:
 * - Never infer intermediate step understanding from a bare final answer alone.
 * - Never claim full reasoning understanding when final answer is right but working is invalid.
 * - Preserve uncertainty when diagnosis is INCONCLUSIVE or unsupported.
 */

function addEntry(list, seen, entry) {
  if (!entry || !entry.skillId) return;
  const key = `${entry.status}:${entry.skillId}`;
  if (seen.has(key)) return;
  seen.add(key);
  list.push(entry);
}

export function buildUnderstandingProfile({
  diagnosis = null,
  evaluation = null,
  evidence = null,
  question = {},
  studentAnswer = "",
  userWork = "",
} = {}) {
  const demonstratedUnderstanding = [];
  const unresolvedUnderstanding = [];
  const unprovenUnderstanding = [];
  const failedUnderstanding = [];
  const seen = new Set();

  const diagState = diagnosis?.state || null;
  const isCorrect = Boolean(evaluation?.isCorrect);
  const isUnsupported = evaluation?.evaluationState === "unsupported_evaluation";
  const hasWork = Boolean(String(userWork || evidence?.working || "").trim());
  const workStr = String(userWork || evidence?.working || "");
  const evidenceIds = Array.isArray(diagnosis?.diagnosis?.evidenceIds)
    ? diagnosis.diagnosis.evidenceIds
    : [];

  if (isUnsupported) {
    return {
      demonstratedUnderstanding,
      unresolvedUnderstanding: [
        {
          skillId: question?.skillId || "unsupported_evaluation",
          label: "Evaluation not supported for this response format",
          evidenceIds: [],
          status: "unresolved",
          confidence: "unsupported",
        },
      ],
      unprovenUnderstanding,
      failedUnderstanding,
    };
  }

  // 1. Observable formula / substitution / unit / step evidence
  const reqSatisfied = Array.isArray(evaluation?.requirementsSatisfied)
    ? evaluation.requirementsSatisfied
    : [];
  const reqViolated = Array.isArray(evaluation?.requirementsViolated)
    ? evaluation.requirementsViolated
    : [];
  const missingReqs = Array.isArray(evaluation?.missingRequirements)
    ? evaluation.missingRequirements
    : [];

  // Formula selection observable in working (e.g. "Formula: speed = distance / time" or "v = d / t")
  const hasFormulaLine =
    /(?:formula\s*:|speed\s*=\s*distance\s*\/\s*time|v\s*=\s*d\s*\/\s*t|area\s*=\s*l\s*[×*]\s*w)/i.test(
      workStr
    );
  const hasSubstitutionLine =
    /(?:substitution\s*:|=\s*\d+(?:\.\d+)?\s*\/\s*\d+(?:\.\d+)?)/i.test(workStr) &&
    !/=\s*0\s*$/.test(workStr);

  if (hasFormulaLine) {
    addEntry(demonstratedUnderstanding, seen, {
      skillId: "formula_selection",
      label: "Formula selection",
      evidenceIds: evidenceIds.slice(0, 1),
      status: "demonstrated",
      confidence: "confirmed",
    });
  }

  if (hasSubstitutionLine && hasFormulaLine) {
    addEntry(demonstratedUnderstanding, seen, {
      skillId: "value_substitution",
      label: "Value substitution",
      evidenceIds: evidenceIds.slice(0, 2),
      status: "demonstrated",
      confidence: "confirmed",
    });
  }

  // Sequence / step-level valid actions
  const prevCorrect = Array.isArray(evaluation?.sequenceAnalysis?.previousCorrectActions)
    ? evaluation.sequenceAnalysis.previousCorrectActions
    : [];
  for (const act of prevCorrect) {
    addEntry(demonstratedUnderstanding, seen, {
      skillId: `step_${act.sequenceNumber}`,
      label: act.inputEvidence ? `Valid step ${act.sequenceNumber}: ${act.inputEvidence}` : `Valid step ${act.sequenceNumber}`,
      evidenceIds: act.actionId ? [act.actionId] : [],
      status: "demonstrated",
      confidence: "confirmed",
    });
  }

  // Verified qualitative / evidence items
  if (Array.isArray(evidence?.verified)) {
    for (const v of evidence.verified) {
      if (v?.meaning) {
        addEntry(demonstratedUnderstanding, seen, {
          skillId: v.conceptId || v.type || "verified_concept",
          label: String(v.meaning).trim(),
          evidenceIds: v.id ? [v.id] : [],
          status: "demonstrated",
          confidence: "confirmed",
        });
      }
    }
  }

  // Unit & calculation requirements
  const expUnitMatch = String(question?.ans || question?.answer || "").trim().match(/([a-zA-Z°/%]+(?:\s*\/\s*[a-zA-Z]+)?)$/);
  const stuUnitMatch = String(studentAnswer || "").trim().match(/([a-zA-Z°/%]+(?:\s*\/\s*[a-zA-Z]+)?)$/);
  const unitTextMatched =
    expUnitMatch &&
    stuUnitMatch &&
    expUnitMatch[1].toLowerCase().replace(/\s+/g, "") ===
      stuUnitMatch[1].toLowerCase().replace(/\s+/g, "");

  if (reqSatisfied.includes("required_unit") || unitTextMatched) {
    addEntry(demonstratedUnderstanding, seen, {
      skillId: "unit_selection",
      label: "Unit selection",
      evidenceIds: [],
      status: "demonstrated",
      confidence: "confirmed",
    });
  }

  if (reqSatisfied.includes("calculation_steps") || (isCorrect && evaluation?.isWorkCorrect === true)) {
    addEntry(demonstratedUnderstanding, seen, {
      skillId: "calculation_execution",
      label: "Calculation steps",
      evidenceIds,
      status: "demonstrated",
      confidence: "confirmed",
    });
  }

  // Correct final answer WITHOUT working -> do NOT claim intermediate step mastery
  if (isCorrect && !hasWork) {
    addEntry(demonstratedUnderstanding, seen, {
      skillId: "final_answer_accuracy",
      label: "Final answer matches expected result",
      evidenceIds: [],
      status: "demonstrated",
      confidence: "confirmed",
    });
    if (Array.isArray(question?.steps) && question.steps.length > 1) {
      addEntry(unprovenUnderstanding, seen, {
        skillId: "intermediate_reasoning",
        label: "Intermediate working steps were not shown",
        evidenceIds: [],
        status: "unproven",
        confidence: "insufficient_evidence",
      });
    }
  }

  // Correct final answer WITH invalid working -> do NOT claim reasoning understanding
  if (isCorrect && evaluation?.isWorkCorrect === false) {
    addEntry(failedUnderstanding, seen, {
      skillId: diagnosis?.diagnosedSkillId || question?.skillId || "reasoning_step",
      label: "Working contains an invalid step despite matching final answer",
      evidenceIds,
      status: "incorrect",
      confidence: "confirmed",
    });
  }

  // Failed / missing requirements when incorrect
  if (!isCorrect) {
    const brokenAt = diagnosis?.diagnosis?.brokenAt || diagnosis?.brokenAt || null;

    if (reqViolated.includes("required_unit") || brokenAt === "unit_mismatch") {
      // Check if numerical value itself was right
      const numMatch =
        String(studentAnswer || "").match(/-?\d+(?:\.\d+)?/)?.[0] &&
        String(question?.ans || "").match(/-?\d+(?:\.\d+)?/)?.[0] &&
        Math.abs(
          Number(String(studentAnswer).match(/-?\d+(?:\.\d+)?/)[0]) -
            Number(String(question.ans).match(/-?\d+(?:\.\d+)?/)[0])
        ) < 1e-5;
      if (numMatch) {
        addEntry(demonstratedUnderstanding, seen, {
          skillId: "numerical_calculation",
          label: "Correct numerical calculation",
          evidenceIds: [],
          status: "demonstrated",
          confidence: "confirmed",
        });
      }
      addEntry(failedUnderstanding, seen, {
        skillId: "unit_alignment",
        label: "Unit selection or conversion",
        evidenceIds,
        status: "incorrect",
        confidence: "confirmed",
      });
    }

    if (diagState === "INCONCLUSIVE" || diagState === "PROBABLE") {
      addEntry(unresolvedUnderstanding, seen, {
        skillId: diagnosis?.skill?.id || question?.skillId || "unresolved_gap",
        label: "Insufficient working evidence to confirm the exact breakdown",
        evidenceIds,
        status: "unresolved",
        confidence: diagState === "PROBABLE" ? "probable" : "insufficient_evidence",
      });
    } else if (diagState === "DIAGNOSED") {
      addEntry(failedUnderstanding, seen, {
        skillId: diagnosis?.skill?.id || brokenAt || question?.skillId || "diagnosed_skill",
        label: diagnosis?.diagnosis?.explanation || brokenAt || "Diagnosed error",
        evidenceIds,
        status: "incorrect",
        confidence: "confirmed",
      });
    } else if (missingReqs.length > 0) {
      for (const req of missingReqs) {
        addEntry(failedUnderstanding, seen, {
          skillId: `missing_${req}`,
          label: `Missing requirement: ${req}`,
          evidenceIds,
          status: "incorrect",
          confidence: "confirmed",
        });
      }
    }
  }

  return {
    demonstratedUnderstanding,
    unresolvedUnderstanding,
    unprovenUnderstanding,
    failedUnderstanding,
  };
}
