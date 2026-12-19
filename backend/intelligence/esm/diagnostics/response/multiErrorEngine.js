/**
 * Multi-Error Detection, Grouping, Dependency Analysis, Prioritization & Repair Sequencing
 * (Phase 2 — Milestone 3)
 *
 * Core Principle:
 * Identify every supported error. Prioritize intelligently. Preserve everything else.
 *
 * Safeguards:
 * - Never promote PROBABLE or INCONCLUSIVE findings to CONFIRMED.
 * - Never merge findings solely by skillId or error label.
 * - Detect dependency cycles safely without infinite traversal.
 * - Preserve Diagnosed Skill === Repair Skill === Retest Skill.
 */

import { planMinimalIntervention, MINIMAL_INTERVENTION_LEVELS } from "./minimalInterventionPlanner.js";
import { offlineSkillGraph } from "../../domain/curriculum/OfflineSkillGraph.js";

export const FINDING_CERTAINTY = Object.freeze({
  CONFIRMED: "CONFIRMED",
  PROBABLE: "PROBABLE",
  INCONCLUSIVE: "INCONCLUSIVE",
  UNSUPPORTED: "UNSUPPORTED",
});

export const PRIORITY_CATEGORIES = Object.freeze({
  BLOCKING: "blocking",
  PRIMARY: "primary",
  SECONDARY: "secondary",
  DEFERRED: "deferred",
  UNRESOLVED: "unresolved",
  UNSUPPORTED: "unsupported",
});

export const DEPENDENCY_RELATIONSHIPS = Object.freeze({
  DEPENDS_ON: "depends_on",
  PRECEDES: "precedes",
  INDEPENDENT_OF: "independent_of",
  OVERLAPS_WITH: "overlaps_with",
  UNCERTAIN_RELATIONSHIP: "uncertain_relationship",
});

function normalizeCertainty(raw) {
  const s = String(raw || "").toUpperCase();
  if (s === "CONFIRMED" || s === "DIAGNOSED") return FINDING_CERTAINTY.CONFIRMED;
  if (s === "PROBABLE") return FINDING_CERTAINTY.PROBABLE;
  if (s === "UNSUPPORTED" || s === "UNSUPPORTED_EVALUATION") return FINDING_CERTAINTY.UNSUPPORTED;
  return FINDING_CERTAINTY.INCONCLUSIVE;
}

function normalizeCauseFamily(errorType = "") {
  const t = String(errorType || "").toLowerCase();
  if (/arithmetic|calculation_slip|addition_slip|multiplication_slip|step_sequence/.test(t)) {
    return "arithmetic_step";
  }
  if (/unit|required_unit/.test(t)) return "unit_alignment";
  if (/formula|operation_selection|rate_operation_inversion/.test(t)) return "formula_selection";
  if (/substitution/.test(t)) return "substitution";
  if (/symbol|chemical_symbol/.test(t)) return "chemical_symbol";
  if (/balanc|conservation/.test(t)) return "equation_balancing";
  if (/terminology|concept|missing_concept|required_explanation/.test(t)) return "terminology";
  if (/sign|transposition/.test(t)) return "sign_error";
  return t || "general";
}

export function collectSupportedFindings({
  findings: explicitFindings = null,
  diagnosis = null,
  evaluation = null,
  evidence = null,
  question = {},
} = {}) {
  const diagnosedSkillId =
    diagnosis?.skill?.id ||
    diagnosis?.diagnosedSkillId ||
    diagnosis?.diagnosis?.smallestSkill ||
    question?.skillId ||
    null;

  if (Array.isArray(explicitFindings) && explicitFindings.length > 0) {
    return explicitFindings.map((f, idx) => ({
      findingId: f.findingId || `finding_${String(idx + 1).padStart(3, "0")}`,
      errorType: f.errorType || "diagnosed_error",
      causeFamily: f.causeFamily || normalizeCauseFamily(f.errorType),
      skillId: f.skillId || diagnosedSkillId,
      certainty: normalizeCertainty(f.certainty),
      evidenceLocation: f.evidenceLocation || null,
      evidenceReferences: Array.isArray(f.evidenceReferences) ? [...f.evidenceReferences] : [],
      dependencyIds: Array.isArray(f.dependencyIds) ? [...f.dependencyIds] : [],
      isDownstreamConsequence: Boolean(f.isDownstreamConsequence),
      isFoundational: Boolean(f.isFoundational),
      explanation: f.explanation || null,
      status: f.status || "identified",
    }));
  }

  const collected = [];
  const isCorrect = Boolean(evaluation?.isCorrect);
  const isUnsupported = evaluation?.evaluationState === "unsupported_evaluation";

  if (isUnsupported) {
    collected.push({
      findingId: "finding_001",
      errorType: "unsupported_evaluation",
      causeFamily: "unsupported",
      skillId: diagnosedSkillId,
      certainty: FINDING_CERTAINTY.UNSUPPORTED,
      evidenceLocation: "whole_response",
      evidenceReferences: [],
      dependencyIds: [],
      isDownstreamConsequence: false,
      isFoundational: false,
      explanation: "Evaluation is not supported for this response format.",
      status: "unsupported",
    });
    return collected;
  }

  if (isCorrect && evaluation?.isWorkCorrect !== false) {
    return collected;
  }

  const diagState = diagnosis?.state || null;
  const candidateFindings = Array.isArray(diagnosis?.candidateFindings)
    ? diagnosis.candidateFindings
    : [];

  if (candidateFindings.length > 0) {
    for (let idx = 0; idx < candidateFindings.length; idx++) {
      const cf = candidateFindings[idx];
      collected.push({
        findingId: cf.findingId || `finding_${String(idx + 1).padStart(3, "0")}`,
        errorType: cf.errorType || cf.category || "diagnosed_error",
        causeFamily: normalizeCauseFamily(cf.errorType || cf.category),
        skillId: cf.skillId || diagnosedSkillId,
        certainty: normalizeCertainty(cf.certainty || diagState),
        evidenceLocation: cf.evidenceLocation || "whole_response",
        evidenceReferences: Array.isArray(cf.evidenceReferences) ? [...cf.evidenceReferences] : [],
        dependencyIds: [],
        isDownstreamConsequence: false,
        isFoundational: /formula|operation_selection|rate_operation_inversion/i.test(
          String(cf.errorType || "")
        ),
        explanation: cf.explanation || null,
        status: "identified",
      });
    }
  } else {
    const brokenAt = diagnosis?.diagnosis?.brokenAt || diagnosis?.brokenAt || null;
    const category = diagnosis?.diagnosis?.category || null;
    const evIds = Array.isArray(diagnosis?.diagnosis?.evidenceIds)
      ? [...diagnosis.diagnosis.evidenceIds]
      : [];
    const stepIdx =
      Number.isInteger(evaluation?.firstInvalidActionIndex) && evaluation.firstInvalidActionIndex >= 0
        ? `step_${evaluation.firstInvalidActionIndex + 1}`
        : "whole_response";

    if (diagState === "DIAGNOSED" || diagState === "PROBABLE" || diagState === "INCONCLUSIVE") {
      collected.push({
        findingId: "finding_001",
        errorType: brokenAt || category || "diagnosed_error",
        causeFamily: normalizeCauseFamily(brokenAt || category),
        skillId: diagnosedSkillId,
        certainty: normalizeCertainty(diagState),
        evidenceLocation: stepIdx,
        evidenceReferences: evIds,
        dependencyIds: [],
        isDownstreamConsequence: false,
        isFoundational: /formula|operation_selection|rate_operation_inversion/i.test(
          String(brokenAt || "")
        ),
        explanation: diagnosis?.diagnosis?.explanation || null,
        status: "identified",
      });
    }
  }

  const reqViolated = Array.isArray(evaluation?.requirementsViolated)
    ? evaluation.requirementsViolated
    : [];
  const missingReqs = Array.isArray(evaluation?.missingRequirements)
    ? evaluation.missingRequirements
    : [];

  if (
    (reqViolated.includes("required_unit") || missingReqs.includes("required_unit")) &&
    !collected.some((f) => f.causeFamily === "unit_alignment")
  ) {
    collected.push({
      findingId: `finding_${String(collected.length + 1).padStart(3, "0")}`,
      errorType: "unit_mismatch",
      causeFamily: "unit_alignment",
      skillId: diagnosedSkillId,
      certainty: FINDING_CERTAINTY.CONFIRMED,
      evidenceLocation: "final_unit",
      evidenceReferences: ["required_unit"],
      dependencyIds: [],
      isDownstreamConsequence: false,
      isFoundational: false,
      explanation: "Required unit is missing or mismatched.",
      status: "identified",
    });
  }

  if (
    (reqViolated.includes("required_explanation") || missingReqs.includes("required_explanation")) &&
    !collected.some((f) => f.causeFamily === "terminology")
  ) {
    collected.push({
      findingId: `finding_${String(collected.length + 1).padStart(3, "0")}`,
      errorType: "missing_terminology",
      causeFamily: "terminology",
      skillId: diagnosedSkillId,
      certainty: FINDING_CERTAINTY.CONFIRMED,
      evidenceLocation: "explanation",
      evidenceReferences: ["required_explanation"],
      dependencyIds: [],
      isDownstreamConsequence: false,
      isFoundational: false,
      explanation: "Required terminology or explanation concept is missing.",
      status: "identified",
    });
  }

  return collected;
}

export function groupAndDeduplicateFindings(findings = []) {
  const groups = [];
  const groupedFindings = [];

  for (const f of findings) {
    const match = groups.find(
      (g) =>
        g.evidenceLocation &&
        f.evidenceLocation &&
        g.evidenceLocation === f.evidenceLocation &&
        g.causeFamily === f.causeFamily &&
        g.certainty === f.certainty
    );

    if (match) {
      match.memberFindingIds.push(f.findingId);
      for (const ref of f.evidenceReferences || []) {
        if (!match.evidenceReferences.includes(ref)) {
          match.evidenceReferences.push(ref);
        }
      }
    } else {
      const group = {
        groupId: `grp_${String(groups.length + 1).padStart(3, "0")}`,
        representativeFindingId: f.findingId,
        memberFindingIds: [f.findingId],
        evidenceLocation: f.evidenceLocation,
        causeFamily: f.causeFamily,
        certainty: f.certainty,
        evidenceReferences: [...(f.evidenceReferences || [])],
      };
      groups.push(group);
      groupedFindings.push({
        ...f,
        groupedFindingIds: group.memberFindingIds,
      });
    }
  }

  return { groups, groupedFindings };
}

export function analyzeErrorDependencies(findings = [], skillGraph = offlineSkillGraph) {
  const byId = new Map(findings.map((f) => [f.findingId, f]));
  const edges = [];

  // Build explicit & skill-graph supported edges
  for (const f of findings) {
    for (const depId of f.dependencyIds || []) {
      if (byId.has(depId)) {
        edges.push({
          from: f.findingId,
          to: depId,
          type: DEPENDENCY_RELATIONSHIPS.DEPENDS_ON,
        });
      }
    }
  }

  // Implicit causal rule: downstream arithmetic consequence after foundational formula error
  const formulaRoots = findings.filter(
    (f) => f.certainty === FINDING_CERTAINTY.CONFIRMED && f.causeFamily === "formula_selection"
  );
  for (const root of formulaRoots) {
    for (const other of findings) {
      if (other.findingId === root.findingId) continue;
      if (other.isDownstreamConsequence && !other.dependencyIds?.includes(root.findingId)) {
        edges.push({
          from: other.findingId,
          to: root.findingId,
          type: DEPENDENCY_RELATIONSHIPS.DEPENDS_ON,
        });
      }
    }
  }

  // Check skill graph REQUIRES relationships across distinct skills
  if (skillGraph && typeof skillGraph.getPrerequisites === "function") {
    for (const a of findings) {
      if (!a.skillId) continue;
      const prereqs = skillGraph.getPrerequisites(a.skillId) || [];
      for (const b of findings) {
        if (a.findingId === b.findingId || !b.skillId) continue;
        if (prereqs.some((p) => p.toSkill === b.skillId && p.type === "REQUIRES")) {
          if (!edges.some((e) => e.from === a.findingId && e.to === b.findingId)) {
            edges.push({
              from: a.findingId,
              to: b.findingId,
              type: DEPENDENCY_RELATIONSHIPS.DEPENDS_ON,
            });
          }
        }
      }
    }
  }

  // Cycle detection via DFS
  const adj = new Map();
  for (const e of edges) {
    if (!adj.has(e.from)) adj.set(e.from, []);
    adj.get(e.from).push(e.to);
  }

  let cycleDetected = false;
  const visited = new Set();
  const stack = new Set();

  function dfs(nodeId) {
    if (stack.has(nodeId)) {
      cycleDetected = true;
      return;
    }
    if (visited.has(nodeId)) return;
    visited.add(nodeId);
    stack.add(nodeId);
    for (const next of adj.get(nodeId) || []) {
      dfs(next);
    }
    stack.delete(nodeId);
  }

  for (const f of findings) {
    dfs(f.findingId);
  }

  return { edges, cycleDetected };
}

function mapFindingToEvaluationStub(finding) {
  return {
    isCorrect: false,
    evaluationState:
      finding.certainty === FINDING_CERTAINTY.UNSUPPORTED
        ? "unsupported_evaluation"
        : "incorrect",
    missingRequirements:
      finding.causeFamily === "unit_alignment"
        ? ["required_unit"]
        : finding.causeFamily === "terminology"
        ? ["required_explanation"]
        : [],
    firstInvalidActionIndex: 0,
  };
}

function mapFindingToDiagnosisStub(finding) {
  return {
    state:
      finding.certainty === FINDING_CERTAINTY.CONFIRMED
        ? "DIAGNOSED"
        : finding.certainty === FINDING_CERTAINTY.PROBABLE
        ? "PROBABLE"
        : "INCONCLUSIVE",
    skill: finding.skillId ? { id: finding.skillId } : null,
    diagnosedSkillId: finding.skillId,
    diagnosis: {
      category: finding.errorType,
      brokenAt: finding.errorType,
      smallestSkill: finding.skillId,
      explanation: finding.explanation,
    },
  };
}

export function prioritizeAndSequenceRepairs({
  findings: explicitFindings = null,
  diagnosis = null,
  evaluation = null,
  evidence = null,
  understanding = null,
  repairPlan = null,
  question = {},
  skillGraph = offlineSkillGraph,
} = {}) {
  const diagnosedSkillId =
    diagnosis?.skill?.id ||
    diagnosis?.diagnosedSkillId ||
    diagnosis?.diagnosis?.smallestSkill ||
    repairPlan?.diagnosedSkillId ||
    question?.skillId ||
    null;

  const rawFindings = collectSupportedFindings({
    findings: explicitFindings,
    diagnosis,
    evaluation,
    evidence,
    question,
  });

  const { groups, groupedFindings } = groupAndDeduplicateFindings(rawFindings);
  const { edges, cycleDetected } = analyzeErrorDependencies(groupedFindings, skillGraph);

  const dependsOnMap = new Map();
  const dependedByCount = new Map();
  for (const e of edges) {
    if (e.type === DEPENDENCY_RELATIONSHIPS.DEPENDS_ON) {
      if (!dependsOnMap.has(e.from)) dependsOnMap.set(e.from, []);
      dependsOnMap.get(e.from).push(e.to);
      dependedByCount.set(e.to, (dependedByCount.get(e.to) || 0) + 1);
    }
  }

  const prioritized = groupedFindings.map((f) => {
    const deps = dependsOnMap.get(f.findingId) || [];
    const hasConfirmedRootDep = deps.some((depId) => {
      const root = groupedFindings.find((x) => x.findingId === depId);
      return root && root.certainty === FINDING_CERTAINTY.CONFIRMED;
    });

    let priority = PRIORITY_CATEGORIES.SECONDARY;
    if (f.certainty === FINDING_CERTAINTY.UNSUPPORTED) {
      priority = PRIORITY_CATEGORIES.UNSUPPORTED;
    } else if (
      f.certainty === FINDING_CERTAINTY.PROBABLE ||
      f.certainty === FINDING_CERTAINTY.INCONCLUSIVE
    ) {
      priority = PRIORITY_CATEGORIES.UNRESOLVED;
    } else if (f.isDownstreamConsequence && hasConfirmedRootDep) {
      priority = PRIORITY_CATEGORIES.DEFERRED;
    } else if (
      f.isFoundational ||
      (dependedByCount.get(f.findingId) || 0) > 0 ||
      f.causeFamily === "formula_selection"
    ) {
      priority = PRIORITY_CATEGORIES.BLOCKING;
    }

    return {
      ...f,
      priority,
      dependsOn: deps,
    };
  });

  // Promote highest-ranked actionable finding to primary if no blocking exists
  const actionableConfirmed = prioritized.filter(
    (f) =>
      f.certainty === FINDING_CERTAINTY.CONFIRMED &&
      f.priority !== PRIORITY_CATEGORIES.DEFERRED
  );

  // Rank: blocking first, then fewer unresolved dependencies, then deterministic lexical tie-break
  const rankWeight = (f) => {
    if (f.priority === PRIORITY_CATEGORIES.BLOCKING) return 0;
    if ((f.dependsOn || []).length === 0) return 1;
    return 2;
  };
  actionableConfirmed.sort((a, b) => {
    const rw = rankWeight(a) - rankWeight(b);
    if (rw !== 0) return rw;
    return String(a.findingId).localeCompare(String(b.findingId));
  });

  if (actionableConfirmed.length > 0 && actionableConfirmed[0].priority !== PRIORITY_CATEGORIES.BLOCKING) {
    actionableConfirmed[0].priority = PRIORITY_CATEGORIES.PRIMARY;
  }

  const repairSequence = actionableConfirmed.map((f, idx) => {
    const intervention = planMinimalIntervention({
      diagnosis: mapFindingToDiagnosisStub({
        ...f,
        skillId: diagnosedSkillId || f.skillId,
      }),
      evaluation: mapFindingToEvaluationStub(f),
      understanding,
      repairPlan: {
        ...(repairPlan || {}),
        diagnosedSkillId: diagnosedSkillId || f.skillId,
      },
      question,
    });

    return {
      sequence: idx + 1,
      findingId: f.findingId,
      errorType: f.errorType,
      priority: f.priority,
      interventionType: intervention.interventionType,
      repairSkillId: diagnosedSkillId || intervention.repairSkillId,
      retestSkillId: diagnosedSkillId || intervention.retestSkillId,
      repairObjective: intervention.repairObjective,
      fullConceptReteaching: intervention.fullConceptReteaching,
      retestRequired: intervention.retestRequired,
      status: idx === 0 ? "selected" : "pending",
    };
  });

  const unresolvedFindings = prioritized.filter(
    (f) => f.priority === PRIORITY_CATEGORIES.UNRESOLVED
  );
  const deferredFindings = prioritized.filter(
    (f) => f.priority === PRIORITY_CATEGORIES.DEFERRED
  );
  const unsupportedFindings = prioritized.filter(
    (f) => f.priority === PRIORITY_CATEGORIES.UNSUPPORTED
  );

  let primaryIntervention = repairSequence[0] || null;
  if (!primaryIntervention && unsupportedFindings.length > 0) {
    primaryIntervention = {
      sequence: 1,
      findingId: unsupportedFindings[0].findingId,
      interventionType: MINIMAL_INTERVENTION_LEVELS.UNSUPPORTED_NO_REPAIR,
      repairSkillId: diagnosedSkillId,
      retestSkillId: diagnosedSkillId,
      repairObjective: "Evaluation is not supported for this response format.",
      fullConceptReteaching: false,
      retestRequired: false,
      status: "unsupported",
    };
  } else if (!primaryIntervention && unresolvedFindings.length > 0) {
    primaryIntervention = {
      sequence: 1,
      findingId: unresolvedFindings[0].findingId,
      interventionType: MINIMAL_INTERVENTION_LEVELS.REQUEST_ADDITIONAL_EVIDENCE,
      repairSkillId: diagnosedSkillId,
      retestSkillId: diagnosedSkillId,
      repairObjective: "Show step-by-step working so the exact breakdown can be verified.",
      fullConceptReteaching: false,
      retestRequired: false,
      status: "unresolved",
    };
  }

  return {
    diagnosedSkillId,
    findings: prioritized,
    groups,
    dependencies: edges,
    cycleDetected,
    primaryIntervention,
    repairSequence,
    deferredFindings,
    unresolvedFindings,
    unsupportedFindings,
    retestSkillId: diagnosedSkillId,
  };
}
