/**
 * Offline Prerequisite Skill Graph (Phase 4.4)
 *
 * Deterministic offline mirror of backend/services/skillGraph.js semantics
 * supporting REQUIRES, SUPPORTS, and PRECEDES edges, cycle detection,
 * and prerequisite resolution without network calls.
 */

export const RELATIONSHIP_SEMANTICS = Object.freeze({
  REQUIRES: Object.freeze({
    canSupportHypothesis: true,
    canBlockProgression: true,
    hypothesisPriority: 100,
  }),
  SUPPORTS: Object.freeze({
    canSupportHypothesis: true,
    canBlockProgression: false,
    hypothesisPriority: 60,
  }),
  PRECEDES: Object.freeze({
    canSupportHypothesis: false,
    canBlockProgression: false,
    hypothesisPriority: 0,
  }),
});

export const DEFAULT_OFFLINE_EDGES = Object.freeze([
  // Dotted ontology edges (mirrored from backend/services/skillGraph.js)
  {
    id: "rel_001",
    fromSkill: "math.algebra.quadratic_equations.factorisation",
    toSkill: "math.algebra.linear_equations.expansion",
    type: "REQUIRES",
    curriculumVersion: "1.0.0",
    active: true,
  },
  {
    id: "rel_002",
    fromSkill: "math.algebra.quadratic_equations.factorisation",
    toSkill: "math.numbers.integers.signed_arithmetic",
    type: "REQUIRES",
    curriculumVersion: "1.0.0",
    active: true,
  },
  {
    id: "rel_007",
    fromSkill: "math.algebra.linear_equations.single_variable",
    toSkill: "math.algebra.linear_equations.expansion",
    type: "REQUIRES",
    curriculumVersion: "1.0.0",
    active: true,
  },
  {
    id: "rel_008",
    fromSkill: "math.algebra.linear_equations.single_variable",
    toSkill: "math.numbers.integers.signed_arithmetic",
    type: "REQUIRES",
    curriculumVersion: "1.0.0",
    active: true,
  },
  {
    id: "rel_010",
    fromSkill: "math.numbers.fractions.addition_subtraction",
    toSkill: "math.numbers.integers.signed_arithmetic",
    type: "REQUIRES",
    curriculumVersion: "1.0.0",
    active: true,
  },

  // Canonical frontend kebab-case skill edges across subjects
  {
    id: "rel_fe_001",
    fromSkill: "math-fractions-addition",
    toSkill: "math-fractions-common-denominator",
    type: "REQUIRES",
    curriculumVersion: "1.0.0",
    active: true,
  },
  {
    id: "rel_fe_002",
    fromSkill: "math-fractions-common-denominator",
    toSkill: "math-fractions-equivalent",
    type: "REQUIRES",
    curriculumVersion: "1.0.0",
    active: true,
  },
  {
    id: "rel_fe_003",
    fromSkill: "math-algebra-linear-equations",
    toSkill: "math-algebra-like-terms",
    type: "REQUIRES",
    curriculumVersion: "1.0.0",
    active: true,
  },
  {
    id: "rel_fe_004",
    fromSkill: "math-algebra-linear-equations",
    toSkill: "math-integers-subtraction",
    type: "SUPPORTS",
    curriculumVersion: "1.0.0",
    active: true,
  },
  {
    id: "rel_fe_005",
    fromSkill: "chem-molar-mass",
    toSkill: "chem-formula-atom-count",
    type: "REQUIRES",
    curriculumVersion: "1.0.0",
    active: true,
  },
  {
    id: "rel_fe_006",
    fromSkill: "phys-kinematics-speed",
    toSkill: "math-arithmetic-division",
    type: "REQUIRES",
    curriculumVersion: "1.0.0",
    active: true,
  },
]);

function isCompetentSkillState(state) {
  if (!state || typeof state !== "object") return false;
  // Historical score alone is NEVER proof of competence; require verified acquisition
  return (
    state.acquisition_status === "independently_verified" ||
    state.acquisition_status === "verified" ||
    state.isCompetent === true
  );
}

export class OfflineSkillGraph {
  constructor(edges = DEFAULT_OFFLINE_EDGES, curriculumVersion = "1.0.0") {
    this.edges = (Array.isArray(edges) ? edges : []).filter((e) => e && e.active !== false);
    this.curriculumVersion = curriculumVersion;
  }

  validateGraph() {
    const visited = new Set();
    const stack = new Set();
    const cycles = [];

    const adj = new Map();
    for (const edge of this.edges) {
      if (!RELATIONSHIP_SEMANTICS[edge.type]) {
        return { valid: false, cycles: [], error: `Unknown relationship type: ${edge.type}` };
      }
      if (edge.type === "REQUIRES") {
        if (!adj.has(edge.fromSkill)) adj.set(edge.fromSkill, []);
        adj.get(edge.fromSkill).push(edge.toSkill);
      }
    }

    const dfs = (node, path) => {
      if (stack.has(node)) {
        cycles.push([...path, node]);
        return true;
      }
      if (visited.has(node)) return false;
      visited.add(node);
      stack.add(node);
      for (const next of adj.get(node) || []) {
        dfs(next, [...path, node]);
      }
      stack.delete(node);
      return false;
    };

    for (const node of adj.keys()) {
      dfs(node, []);
    }

    return {
      valid: cycles.length === 0,
      cycles,
      error: cycles.length > 0 ? `Circular REQUIRES dependency detected: ${cycles[0].join(" -> ")}` : null,
    };
  }

  getDirectPrerequisites(skillId, { includeSupports = false } = {}) {
    if (!skillId) return [];
    return this.edges
      .filter(
        (e) =>
          e.fromSkill === skillId &&
          (e.type === "REQUIRES" || (includeSupports && e.type === "SUPPORTS"))
      )
      .sort(
        (a, b) =>
          (RELATIONSHIP_SEMANTICS[b.type]?.hypothesisPriority || 0) -
          (RELATIONSHIP_SEMANTICS[a.type]?.hypothesisPriority || 0)
      );
  }

  getPrerequisites(skillId, { includeSupports = false } = {}) {
    const validation = this.validateGraph();
    if (!validation.valid) {
      const err = new Error(`[OfflineSkillGraph] ${validation.error}`);
      err.code = "CIRCULAR_PREREQUISITE_DEPENDENCY";
      throw err;
    }

    const result = [];
    const seen = new Set([skillId]);
    const queue = [...this.getDirectPrerequisites(skillId, { includeSupports })];

    while (queue.length > 0) {
      const edge = queue.shift();
      if (seen.has(edge.toSkill)) continue;
      seen.add(edge.toSkill);
      result.push(edge);
      const deeper = this.getDirectPrerequisites(edge.toSkill, { includeSupports });
      queue.push(...deeper);
    }

    return result;
  }

  resolvePrerequisiteRepair(diagnosedSkillId, learnerSkillStates = {}) {
    if (!diagnosedSkillId) {
      return {
        originalDiagnosedSkillId: null,
        requiresPrerequisiteRepair: false,
        selectedPrerequisiteSkillId: null,
        prerequisiteChain: [],
        curriculumVersion: this.curriculumVersion,
      };
    }

    const prereqEdges = this.getPrerequisites(diagnosedSkillId, { includeSupports: false });
    const unverifiedPrereqs = prereqEdges.filter(
      (edge) => !isCompetentSkillState(learnerSkillStates[edge.toSkill])
    );

    // Select the deepest foundational unverified REQUIRES prerequisite first
    const selected =
      unverifiedPrereqs.length > 0
        ? unverifiedPrereqs[unverifiedPrereqs.length - 1].toSkill
        : null;

    return {
      originalDiagnosedSkillId: diagnosedSkillId,
      requiresPrerequisiteRepair: Boolean(selected),
      selectedPrerequisiteSkillId: selected,
      prerequisiteChain: prereqEdges.map((e) => e.toSkill),
      curriculumVersion: this.curriculumVersion,
    };
  }
}

export const offlineSkillGraph = new OfflineSkillGraph();
