/**
 * Corrective Instruction Engine (Phases 1–5)
 *
 * Transforms confirmed, supported diagnostic findings into structured
 * WHERE / WHY / HOW corrective teaching:
 *   - WHERE: exact evidence-grounded error location (never blames valid final arithmetic)
 *   - WHY: violated rule/principle grounded in observable evidence (no invented intentions)
 *   - HOW: deterministic step-by-step correct method + final answer
 *
 * Statuses:
 *   available | partially_available | unsupported | insufficient_evidence | not_required
 *
 * Rules:
 * - Never generates corrections for fully correct answers (not_required).
 * - Never generates corrections for PROBABLE/INCONCLUSIVE findings (insufficient_evidence).
 * - Never generates corrections for unsupported evaluations (unsupported).
 * - Never fabricates worked steps when deterministic solution knowledge is unavailable.
 */

const ATOMIC_MASSES = Object.freeze({
  H: 1,
  C: 12,
  N: 14,
  O: 16,
  Na: 23,
  Mg: 24,
  Al: 27,
  S: 32,
  Cl: 35.5,
  K: 39,
  Ca: 40,
  Fe: 56,
  Cu: 63.5,
  Zn: 65,
});

const ELEMENT_NAMES = Object.freeze({
  H: "Hydrogen",
  C: "Carbon",
  N: "Nitrogen",
  O: "Oxygen",
  Na: "Sodium",
  Mg: "Magnesium",
  Al: "Aluminium",
  S: "Sulfur",
  Cl: "Chlorine",
  K: "Potassium",
  Ca: "Calcium",
  Fe: "Iron",
  Cu: "Copper",
  Zn: "Zinc",
});

function parseChemicalFormulaCounts(formulaStr = "") {
  const counts = [];
  const regex = /([A-Z][a-z]?)(\d*)/g;
  let match;
  while ((match = regex.exec(formulaStr)) !== null) {
    if (!match[1]) continue;
    const el = match[1];
    const count = match[2] ? parseInt(match[2], 10) : 1;
    if (ATOMIC_MASSES[el] == null) return null;
    counts.push({ element: el, name: ELEMENT_NAMES[el] || el, count, atomicMass: ATOMIC_MASSES[el] });
  }
  return counts.length > 0 ? counts : null;
}

function buildChemistryMolarMassSolution(questionText = "", userWork = "", expectedAnswer = "") {
  const normalizedQ = String(questionText || "")
    .replace(/₀/g, "0").replace(/₁/g, "1").replace(/₂/g, "2").replace(/₃/g, "3")
    .replace(/₄/g, "4").replace(/₅/g, "5").replace(/₆/g, "6").replace(/₇/g, "7")
    .replace(/₈/g, "8").replace(/₉/g, "9");
  const formulaMatch = normalizedQ.match(/\b((?:[A-Z][a-z]?\d*){2,})\b/);
  if (!formulaMatch) return null;
  const formula = formulaMatch[1];
  const parts = parseChemicalFormulaCounts(formula);
  if (!parts) return null;

  const steps = parts.map((p, idx) => ({
    order: idx + 1,
    instruction: `Calculate the ${p.name.toLowerCase()} contribution (${p.count} atom${p.count > 1 ? "s" : ""}).`,
    expression: `${p.count} * ${p.atomicMass} = ${p.count * p.atomicMass}`,
  }));

  const total = parts.reduce((sum, p) => sum + p.count * p.atomicMass, 0);
  const terms = parts.map((p) => p.count * p.atomicMass).join(" + ");
  steps.push({
    order: parts.length + 1,
    instruction: "Add all element contributions.",
    expression: `${terms} = ${total}`,
  });

  const missingElements = parts
    .filter((p) => !new RegExp(`\\b${p.atomicMass}\\b`).test(String(userWork || "")))
    .map((p) => p.name.toLowerCase());

  const correctedExpr = parts.map((p) => (p.count > 1 ? `${p.count} * ${p.atomicMass}` : `${p.atomicMass}`)).join(" + ");
  const unitMatch = String(expectedAnswer || "").match(/(g\s*\/?\s*mol(?:\^?-?1|⁻¹)?)/i);
  const unit = unitMatch ? unitMatch[1].replace(/\s+/g, " ") : "g mol^-1";

  return {
    methodId: "chemistry.molar-mass",
    principleId: "chemistry.formula.atom-count",
    whyExplanation:
      missingElements.length > 0
        ? `${formula} contains ${parts.map((p) => `${p.count} ${p.name.toLowerCase()} atom${p.count > 1 ? "s" : ""}`).join(", ")}. Your working omitted ${missingElements.join(" and ")}, so each element's atomic mass must be multiplied by its atom count and summed.`
        : `Each element in ${formula} contributes its atomic mass multiplied by its subscript atom count.`,
    remember: "Multiply each element's atomic mass by its number of atoms in the formula, then add all contributions.",
    correctedStep: correctedExpr,
    steps,
    finalAnswer: { value: total, unit },
  };
}

function buildMathLinearEquationSolution(questionText = "", userWork = "") {
  const m = String(questionText || "").match(/(-?\d*)\s*x\s*([+-])\s*(\d+)\s*=\s*(-?\d+)/i);
  if (!m) return null;
  const a = m[1] === "" ? 1 : m[1] === "-" ? -1 : Number(m[1]);
  const sign = m[2];
  const b = Number(m[3]);
  const c = Number(m[4]);
  if (!Number.isFinite(a) || a === 0 || !Number.isFinite(b) || !Number.isFinite(c)) return null;

  const inverseOp = sign === "+" ? "-" : "+";
  const rhs = sign === "+" ? c - b : c + b;
  const xVal = rhs / a;

  return {
    methodId: "math.linear-equation",
    principleId: "math.equality.inverse-operation",
    whyExplanation:
      sign === "+"
        ? `Subtracting ${b} from both sides preserves equality. Adding ${b} on the right side changes the equation.`
        : `Adding ${b} to both sides preserves equality. Subtracting ${b} on the right side changes the equation.`,
    remember: "Apply the exact inverse operation to both sides of an equation to keep both sides equal.",
    correctedStep: `${a === 1 ? "" : a}x = ${c} ${inverseOp} ${b}`,
    steps: [
      { order: 1, instruction: "Start from the given equation.", expression: `${a === 1 ? "" : a}x ${sign} ${b} = ${c}` },
      { order: 2, instruction: `Apply the inverse operation (${inverseOp} ${b}) to both sides.`, expression: `${a === 1 ? "" : a}x = ${c} ${inverseOp} ${b}` },
      { order: 3, instruction: "Simplify the right-hand side.", expression: `${a === 1 ? "" : a}x = ${rhs}` },
      ...(a !== 1 ? [{ order: 4, instruction: `Divide both sides by ${a}.`, expression: `x = ${xVal}` }] : []),
    ],
    finalAnswer: { value: xVal, unit: null },
    learnerBrokenLine:
      String(userWork || "")
        .split(/\r?\n/)
        .find((l) => new RegExp(`x\\s*=\\s*${c}\\s*\\${sign}\\s*${b}`, "i").test(l)) || null,
  };
}

function buildPhysicsSpeedSolution(questionText = "") {
  const distMatch = String(questionText || "").match(/(\d+(?:\.\d+)?)\s*(km|metres?|meters?|m)\b/i);
  const timeMatch = String(questionText || "").match(/(\d+(?:\.\d+)?)\s*(hours?|hrs?|h|seconds?|secs?|s)\b/i);
  if (!distMatch || !timeMatch || !/speed/i.test(String(questionText || ""))) return null;

  const d = Number(distMatch[1]);
  const t = Number(timeMatch[1]);
  if (!Number.isFinite(d) || !Number.isFinite(t) || t === 0) return null;

  const dUnit = /^km/i.test(distMatch[2]) ? "km" : "m";
  const tUnit = /^h/i.test(timeMatch[2]) ? "h" : "s";
  const unit = `${dUnit}/${tUnit}`;
  const speed = Number((d / t).toFixed(6));

  return {
    methodId: "physics.kinematics.speed",
    principleId: "physics.speed.distance-over-time",
    whyExplanation: "Speed measures how much distance is covered per unit of time, so distance must be divided by time rather than multiplied.",
    remember: "Speed = Distance / Time. Always divide total distance by total time and include the unit.",
    correctedStep: `speed = ${d} / ${t}`,
    steps: [
      { order: 1, instruction: "Write the speed formula.", expression: "speed = distance / time" },
      { order: 2, instruction: "Substitute distance and time.", expression: `speed = ${d} / ${t}` },
      { order: 3, instruction: "Compute the quotient with units.", expression: `speed = ${speed} ${unit}` },
    ],
    finalAnswer: { value: speed, unit },
  };
}

function buildEnglishCorrection(question = {}, studentAnswer = "", expectedAnswer = "") {
  const stu = String(studentAnswer || "").trim();
  const exp = String(expectedAnswer || question?.ans || "").trim();
  if (!stu || !exp) return null;

  const stuWords = stu.split(/\s+/);
  const expWords = exp.split(/\s+/);
  const diffIdx = stuWords.findIndex((w, i) => expWords[i] && w.toLowerCase() !== expWords[i].toLowerCase());
  const learnerToken = diffIdx >= 0 ? stuWords[diffIdx] : stu;
  const expectedToken = diffIdx >= 0 ? expWords[diffIdx] : exp;

  const isAgreement =
    /\b(was|were|is|are|has|have)\b/i.test(learnerToken) &&
    /\b(was|were|is|are|has|have)\b/i.test(expectedToken);

  return {
    methodId: "english.grammar",
    principleId: isAgreement ? "english.grammar.subject-verb-agreement" : "english.grammar.form",
    locationType: diffIdx >= 0 ? "word" : "sentence",
    learnerText: learnerToken,
    whyExplanation: isAgreement
      ? `The verb "${learnerToken}" does not agree with its subject in number; "${expectedToken}" is required here.`
      : `Replace "${learnerToken}" with "${expectedToken}" to satisfy the grammatical requirement.`,
    remember: isAgreement
      ? "Match singular subjects with singular verbs and plural subjects with plural verbs."
      : "Check verb form, tense, capitalization, and end punctuation.",
    correctedStep: exp,
    steps: [
      { order: 1, instruction: "Identify the word or form to correct.", expression: `${learnerToken} -> ${expectedToken}` },
      { order: 2, instruction: "Write the corrected sentence.", expression: exp },
    ],
    finalAnswer: { value: exp, unit: null },
  };
}

function buildBiologyCorrection(question = {}, evaluation = {}, expectedAnswer = "") {
  if (Array.isArray(question?.expectedSequence) && question.expectedSequence.length > 0) {
    return {
      methodId: "biology.process-sequence",
      principleId: "biology.sequence.order",
      locationType: "sequence_step",
      whyExplanation:
        evaluation?.sequenceAnalysis?.explanation ||
        "Biological processes follow a fixed causal sequence; one or more stages were placed out of order.",
      remember: "Verify the chronological order of each biological stage before finalizing.",
      correctedStep: question.expectedSequence.join(" -> "),
      steps: question.expectedSequence.map((stage, idx) => ({
        order: idx + 1,
        instruction: `Stage ${idx + 1}`,
        expression: stage,
      })),
      finalAnswer: { value: question.expectedSequence.join(" -> "), unit: null },
    };
  }

  const reqTerms = Array.isArray(question?.requiredConcepts) ? question.requiredConcepts : [];
  if (reqTerms.length > 0) {
    const missing = Array.isArray(evaluation?.missingRequirements) ? evaluation.missingRequirements : [];
    return {
      methodId: "biology.concept-explanation",
      principleId: "biology.terminology.required-concepts",
      locationType: "requirement",
      whyExplanation:
        missing.length > 0
          ? `Your explanation omitted required biological concept(s): ${missing.join(", ")}.`
          : "Include all required biological structures, functions, and relationships.",
      remember: "State both the biological structure/term and its specific functional role.",
      correctedStep: expectedAnswer || reqTerms.join(", "),
      steps: reqTerms.map((term, idx) => ({
        order: idx + 1,
        instruction: "Include required concept",
        expression: term,
      })),
      finalAnswer: expectedAnswer ? { value: expectedAnswer, unit: null } : null,
    };
  }

  return null;
}

export function validateCorrectionEvidence(finding, evaluation) {
  if (!finding) return { valid: false, reason: "MISSING_FINDING" };
  if (finding.certainty !== "CONFIRMED") return { valid: false, reason: "UNCONFIRMED_FINDING" };
  if (!finding.evidenceLocation) return { valid: false, reason: "MISSING_EVIDENCE_LOCATION" };
  const hasViolation =
    (Array.isArray(evaluation?.requirementsViolated) && evaluation.requirementsViolated.length > 0) ||
    (Array.isArray(evaluation?.missingRequirements) && evaluation.missingRequirements.length > 0) ||
    evaluation?.isWorkCorrect === false ||
    evaluation?.isCorrect === false;
  if (!hasViolation) return { valid: false, reason: "NO_VIOLATED_REQUIREMENT" };
  return { valid: true, reason: null };
}

export function buildCorrectiveInstruction({
  question = {},
  submission = {},
  evaluation = null,
  diagnosis = null,
  understandingProfile = null,
  prioritizedFindings = null,
  solutionKnowledge = null,
} = {}) {
  const isCorrect = Boolean(evaluation?.isCorrect);
  const workingStatus = evaluation?.workingStatus || (evaluation?.isWorkCorrect === false ? "invalid" : "valid");
  const isUnsupported = evaluation?.evaluationState === "unsupported_evaluation";

  if (isUnsupported) {
    return { status: "unsupported", corrections: [] };
  }
  if (isCorrect && workingStatus !== "invalid") {
    return { status: "not_required", corrections: [] };
  }

  const findings = Array.isArray(prioritizedFindings?.findings) ? prioritizedFindings.findings : [];
  const confirmedFindings = findings.filter(
    (f) => f.certainty === "CONFIRMED" && f.priority !== "deferred"
  );

  if (confirmedFindings.length === 0) {
    const hasProbableOrInconclusive = findings.some(
      (f) => f.certainty === "PROBABLE" || f.certainty === "INCONCLUSIVE"
    );
    return {
      status: hasProbableOrInconclusive || diagnosis?.state === "INCONCLUSIVE" || diagnosis?.state === "PROBABLE"
        ? "insufficient_evidence"
        : "unsupported",
      corrections: [],
    };
  }

  const subject = String(question?.subject || diagnosis?.subject || "").toLowerCase();
  const qText = String(question?.q || question?.stem || "");
  const studentAnswer = String(submission?.answer ?? submission?.studentAnswer ?? evaluation?.studentAnswer ?? "").trim();
  const userWork = String(submission?.work ?? submission?.userWork ?? evaluation?.userWork ?? "").trim();
  const expectedAnswer = String(evaluation?.correctAnswer || question?.ans || question?.answer || "").trim();

  const corrections = [];

  for (const finding of confirmedFindings) {
    const evCheck = validateCorrectionEvidence(finding, evaluation);
    if (!evCheck.valid) continue;

    let subjectProc = null;
    if (subject.includes("chem")) {
      subjectProc = buildChemistryMolarMassSolution(qText, userWork, expectedAnswer);
    } else if (subject.includes("math")) {
      subjectProc = buildMathLinearEquationSolution(qText, userWork);
    } else if (subject.includes("phys")) {
      subjectProc = buildPhysicsSpeedSolution(qText);
    } else if (subject.includes("eng")) {
      subjectProc = buildEnglishCorrection(question, studentAnswer, expectedAnswer);
    } else if (subject.includes("bio")) {
      subjectProc = buildBiologyCorrection(question, evaluation, expectedAnswer);
    }

    // Fallback to verified canonical question steps if no subject procedure matched
    const canonicalSteps = Array.isArray(solutionKnowledge?.steps) && solutionKnowledge.steps.length > 0
      ? solutionKnowledge.steps.map((s, idx) => ({ order: idx + 1, instruction: `Step ${idx + 1}`, expression: String(s) }))
      : Array.isArray(question?.steps) && question.steps.length > 0
      ? question.steps.map((s, idx) => ({ order: idx + 1, instruction: `Step ${idx + 1}`, expression: String(s) }))
      : [];

    const steps = subjectProc?.steps || canonicalSteps;
    const whyExplanation =
      subjectProc?.whyExplanation ||
      finding.explanation ||
      diagnosis?.diagnosis?.explanation ||
      null;

    // Do not manufacture a correction when neither explanation nor steps exist
    if (!whyExplanation && steps.length === 0) {
      continue;
    }

    const workLines = userWork.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const learnerText =
      subjectProc?.learnerText ||
      subjectProc?.learnerBrokenLine ||
      (finding.causeFamily === "unit_alignment"
        ? studentAnswer
        : workLines[0] || studentAnswer || "(missing)");

    corrections.push({
      findingId: finding.findingId,
      skillId: finding.skillId || diagnosis?.skill?.id || question?.skillId || null,
      where: {
        locationType:
          subjectProc?.locationType ||
          (finding.causeFamily === "unit_alignment"
            ? "unit"
            : workLines.length > 0
            ? "expression"
            : "whole_response"),
        learnerText,
        evidenceLocation: finding.evidenceLocation,
      },
      why: {
        explanation: whyExplanation,
        principleId: subjectProc?.principleId || `${subject || "general"}.${finding.causeFamily || "rule"}`,
      },
      how:
        steps.length > 0
          ? {
              correctedStep: subjectProc?.correctedStep || steps[0]?.expression || expectedAnswer || null,
              steps,
              finalAnswer:
                subjectProc?.finalAnswer ||
                (expectedAnswer ? { value: expectedAnswer, unit: null } : null),
            }
          : null,
      remember:
        subjectProc?.remember ||
        question?.why ||
        diagnosis?.repair?.ruleToRemember ||
        null,
      preservedUnderstanding: Array.isArray(understandingProfile?.demonstratedUnderstanding)
        ? understandingProfile.demonstratedUnderstanding.map((d) => d.label)
        : [],
    });
  }

  if (corrections.length === 0) {
    return { status: "unsupported", corrections: [] };
  }

  const allHaveHow = corrections.every((c) => c.how && Array.isArray(c.how.steps) && c.how.steps.length > 0);
  return {
    status: allHaveHow ? "available" : "partially_available",
    corrections,
  };
}
