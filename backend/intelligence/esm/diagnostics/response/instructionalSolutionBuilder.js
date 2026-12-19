/**
 * Instructional Solution & Content-Format Engine (Phases 1–4)
 *
 * Classifies the question's instructional content format and constructs a
 * structured, verified `instructionalSolution` without manufacturing missing
 * solution content.
 */

export const CONTENT_FORMATS = Object.freeze({
  CALCULATION: "calculation",
  FORMULA: "formula",
  CHEMICAL_FORMULA: "chemical_formula",
  CHEMICAL_REACTION: "chemical_reaction",
  GRAMMAR: "grammar",
  VOCABULARY: "vocabulary",
  BIOLOGY_PROCESS: "biological_process",
  CLASSIFICATION: "classification",
  WRITTEN_RESPONSE: "written_response",
  GENERAL: "general",
});

export function detectContentFormat({ subject = "", question = {}, evaluation = null } = {}) {
  const subj = String(subject || question?.subject || "").toLowerCase();
  const qText = String(question?.q || question?.stem || "");

  if (Array.isArray(question?.expectedSequence) && question.expectedSequence.length > 0) {
    return subj.includes("bio") ? CONTENT_FORMATS.BIOLOGY_PROCESS : CONTENT_FORMATS.CALCULATION;
  }
  if (subj.includes("chem")) {
    if (/->|→|balance|equation|react/i.test(qText)) return CONTENT_FORMATS.CHEMICAL_REACTION;
    if (/molar mass|formula|atom|subscript/i.test(qText)) return CONTENT_FORMATS.CHEMICAL_FORMULA;
  }
  if (subj.includes("phys")) {
    if (/formula|speed|velocity|force|acceleration|energy|power|voltage|current/i.test(qText)) {
      return CONTENT_FORMATS.FORMULA;
    }
    return CONTENT_FORMATS.CALCULATION;
  }
  if (subj.includes("eng")) {
    if (/tense|rewrite|grammar|punctuation|sentence|verb|agreement/i.test(qText)) {
      return CONTENT_FORMATS.GRAMMAR;
    }
    if (/meaning|synonym|antonym|define|vocabulary/i.test(qText)) {
      return CONTENT_FORMATS.VOCABULARY;
    }
    return CONTENT_FORMATS.WRITTEN_RESPONSE;
  }
  if (subj.includes("bio")) {
    if (/classify|kingdom|phylum|group|type of/i.test(qText)) return CONTENT_FORMATS.CLASSIFICATION;
    if (/explain|function|process|role|why/i.test(qText)) return CONTENT_FORMATS.WRITTEN_RESPONSE;
  }
  if (subj.includes("math")) {
    return CONTENT_FORMATS.CALCULATION;
  }
  if (evaluation?.method?.includes("sequence")) return CONTENT_FORMATS.BIOLOGY_PROCESS;
  return CONTENT_FORMATS.GENERAL;
}

function normalizeSteps(rawSteps, rawSol) {
  const out = [];
  if (Array.isArray(rawSteps)) {
    for (const s of rawSteps) {
      const clean = String(s || "").trim();
      if (clean && clean.toLowerCase() !== "nan" && clean.toLowerCase() !== "undefined") {
        out.push(clean);
      }
    }
  }
  if (out.length === 0 && typeof rawSol === "string" && rawSol.trim()) {
    for (const line of rawSol.split(/\r?\n/)) {
      const clean = line.trim();
      if (clean && clean.toLowerCase() !== "nan" && clean.toLowerCase() !== "undefined") {
        out.push(clean);
      }
    }
  }
  return out;
}

export function buildInstructionalSolution({
  subject = "",
  question = {},
  evaluation = null,
  diagnosis = null,
  repairPlan = null,
} = {}) {
  const contentFormat = detectContentFormat({ subject, question, evaluation });
  const isUnsupported = evaluation?.evaluationState === "unsupported_evaluation";

  if (isUnsupported) {
    return {
      contentFormat,
      completenessStatus: "unavailable",
      approach: null,
      steps: [],
      formulas: [],
      units: null,
      terminology: [],
      finalResult: null,
      limitationNote: "Automated worked solution is unavailable for this open-ended response.",
    };
  }

  let steps = normalizeSteps(question?.steps, question?.sol);
  if (steps.length === 0 && Array.isArray(question?.expectedSequence) && question.expectedSequence.length > 0) {
    steps = question.expectedSequence.map((item, idx) => `Stage ${idx + 1}: ${item}`);
  }
  if (steps.length === 0 && Array.isArray(diagnosis?.repair?.steps) && diagnosis.repair.steps.length > 0) {
    steps = normalizeSteps(diagnosis.repair.steps, null);
  }
  if (steps.length === 0 && Array.isArray(repairPlan?.steps) && repairPlan.steps.length > 0) {
    steps = normalizeSteps(repairPlan.steps, null);
  }

  const finalResultRaw =
    evaluation?.correctAnswer ||
    question?.ans ||
    question?.answer ||
    question?.correctAnswer ||
    "";
  const finalResult =
    finalResultRaw &&
    String(finalResultRaw).trim().toLowerCase() !== "nan" &&
    String(finalResultRaw).trim().toLowerCase() !== "undefined"
      ? String(finalResultRaw).trim()
      : null;

  const approach =
    (typeof question?.why === "string" && question.why.trim()) ||
    (typeof diagnosis?.repair?.explanation === "string" && diagnosis.repair.explanation.trim()) ||
    null;

  const unitMatch = finalResult ? finalResult.match(/\b([a-zA-Z°/%]+(?:\s*\/\s*[a-zA-Z]+)?)$/) : null;
  const units = unitMatch ? unitMatch[1] : null;

  const terminology = Array.isArray(question?.requiredConcepts)
    ? question.requiredConcepts.map(String)
    : [];

  const formulas = [];
  if (typeof question?.formula === "string" && question.formula.trim()) {
    formulas.push(question.formula.trim());
  }

  let completenessStatus = "unavailable";
  if (steps.length > 0 && (finalResult || terminology.length > 0)) {
    completenessStatus = "complete";
  } else if (steps.length > 0 || finalResult || approach || terminology.length > 0) {
    completenessStatus = "partial";
  }

  return {
    contentFormat,
    completenessStatus,
    approach,
    steps,
    formulas,
    units,
    terminology,
    finalResult,
    limitationNote:
      completenessStatus === "unavailable"
        ? "Verified worked solution steps are not available for this item."
        : null,
  };
}
