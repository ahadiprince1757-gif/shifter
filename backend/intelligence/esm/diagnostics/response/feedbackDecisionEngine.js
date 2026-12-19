/**
 * Universal Feedback Decision Engine & Quality Validator
 *
 * Implements:
 * - Conditional feedback selection (no mandatory 6-section boilerplate)
 * - Compression policy (no repeated statements, no redundant rules)
 * - Universal Feedback Contract ({ assessment, evidence, diagnosis, response, correctAnswer })
 * - Quality validation before rendering
 */

import {
  LEARNING_DIAGNOSIS_STATES,
  DIAGNOSIS_CATEGORIES,
} from "../../domain/contracts/LearningDiagnosisContract.js";
import { buildCounterExampleAndContrast } from "./counterExampleGenerator.js";
import { selectControlledAssessmentStatement } from "./communicationTemplates.js";

function cleanSentence(text) {
  const s = String(text || "").trim();
  if (!s || s.toLowerCase() === "nan" || s.toLowerCase() === "undefined") return "";
  return s.replace(/\.{2,}$/, ".");
}

function isSimpleQuestion(question, evidence, repair) {
  const hasWorking = Boolean(String(evidence?.working || "").trim());
  const stepCount = Array.isArray(question?.steps) ? question.steps.length : 0;
  const repairSteps = Array.isArray(repair?.steps) ? repair.steps.length : 0;
  return !hasWorking && stepCount <= 1 && repairSteps <= 1;
}

function dedupeRuleAgainstExplanation(rule, explanation) {
  const r = cleanSentence(rule);
  const e = cleanSentence(explanation);
  if (!r) return null;
  if (e && (e.toLowerCase().includes(r.toLowerCase()) || r.toLowerCase() === e.toLowerCase())) {
    return null;
  }
  return r;
}

export function validateUniversalFeedback(contract) {
  if (!contract || typeof contract !== "object") return false;
  const { assessment, response } = contract;
  if (!assessment || !response) return false;
  if (!cleanSentence(response.assessmentStatement)) return false;

  // Never confirm reasoning validity when invalid reasoning was detected
  if (assessment.reasoningValid === false && /all steps.*correct|method.*correct/i.test(response.assessmentStatement)) {
    return false;
  }
  return true;
}

export function decideUniversalFeedback({
  state,
  evidence,
  diagnosis,
  repair,
  question,
  skill,
  expectedAnswer = "",
  evaluation = null,
}) {
  const studentAns = cleanSentence(evidence?.studentAnswer || "");
  const working = cleanSentence(evidence?.working || "");
  const expected = cleanSentence(expectedAnswer);
  const simple = isSimpleQuestion(question, evidence, repair);

  const structuredSteps = Array.isArray(evidence?.stepAnalysis?.structuredSteps)
    ? evidence.stepAnalysis.structuredSteps
    : [];
  const validSteps = structuredSteps.filter((s) => s.isValid === true).map((s) => s.raw);
  const invalidStep = structuredSteps.find((s) => s.isValid === false) || null;

  const seqAnalysis = evaluation?.sequenceAnalysis || null;
  const seqCorrect = Array.isArray(seqAnalysis?.previousCorrectActions)
    ? seqAnalysis.previousCorrectActions.map((a) => `Valid step ${a.sequenceNumber}: ${a.inputEvidence}`)
    : [];

  const { counterExample, demonstratedUnderstanding } =
    state === LEARNING_DIAGNOSIS_STATES.CORRECT ||
    state === LEARNING_DIAGNOSIS_STATES.INCONCLUSIVE ||
    state === LEARNING_DIAGNOSIS_STATES.PROBABLE
      ? { counterExample: null, demonstratedUnderstanding: [] }
      : buildCounterExampleAndContrast({
          diagnosis,
          evidence,
          evaluation,
          question,
          studentAnswer: studentAns,
          userWork: working,
          expectedAnswer: expected,
        });

  const verifiedMeanings = (evidence?.verified || []).map((v) => cleanSentence(v.meaning)).filter(Boolean);
  const correctElements = Array.from(
    new Set([
      ...validSteps.map((s) => `Valid step: ${s}`),
      ...seqCorrect,
      ...verifiedMeanings,
      ...demonstratedUnderstanding,
    ])
  );
  const incorrectElements = invalidStep
    ? [invalidStep.raw]
    : (evidence?.divergent || []).map((d) => cleanSentence(d.text || d.meaning)).filter(Boolean);
  const missingRequirements = Array.isArray(evaluation?.missingRequirements)
    ? evaluation.missingRequirements
    : (evidence?.missing || []).map((m) => cleanSentence(m.meaning)).filter(Boolean);

  const authoredSteps = Array.isArray(question?.steps)
    ? question.steps.map((s) => cleanSentence(s)).filter(Boolean)
    : [];
  const repairSteps = Array.isArray(repair?.steps)
    ? repair.steps.map((s) => cleanSentence(s)).filter(Boolean)
    : [];
  const candidateSteps = authoredSteps.length > 0 ? authoredSteps : repairSteps;

  const ruleCandidate =
    repair?.ruleToRemember ||
    repair?.principle ||
    question?.why ||
    skill?.coreConcept ||
    "";

  // ── 1. CORRECT ANSWER (and reasoning not invalid) ─────────────────────────
  if (state === LEARNING_DIAGNOSIS_STATES.CORRECT) {
    const whyText = cleanSentence(question?.why);
    const assessmentStatement =
      selectControlledAssessmentStatement({
        status: "CORRECT",
        seed: `${evidence?.submissionId || ""}:${studentAns}`,
      }) || "That's correct!";
    const explanation = !simple && whyText ? whyText : null;
    const workedExample = !simple && candidateSteps.length > 1 ? candidateSteps : null;

    const contract = {
      assessment: {
        status: "CORRECT",
        answerCorrect: true,
        reasoningValid: evaluation?.isWorkCorrect !== false,
        completeness: "COMPLETE",
        evidenceSufficient: true,
      },
      evidence: {
        correctElements,
        incorrectElements: [],
        missingRequirements: [],
        learnerSubmission: { answer: studentAns, work: working },
      },
      diagnosis: null,
      response: {
        assessmentStatement,
        acknowledgement: correctElements[0] || null,
        explanation,
        correction: null,
        reminder: null,
        workedExample,
      },
      correctAnswer: expected || null,
    };

    return contract;
  }

  // ── 2. CORRECT FINAL ANSWER WITH INVALID REASONING ───────────────────────
  if (evaluation?.isCorrect && (evaluation?.evaluationState === "INVALID_REASONING" || invalidStep)) {
    const stepMsg = invalidStep?.explanation || repair?.explanation || "A step in your working is invalid.";
    const assessmentStatement = "Your final answer matches, but your working has an error.";
    const reminder = dedupeRuleAgainstExplanation(ruleCandidate, stepMsg);

    return {
      assessment: {
        status: "INVALID_REASONING",
        answerCorrect: true,
        reasoningValid: false,
        completeness: "COMPLETE",
        evidenceSufficient: true,
      },
      evidence: {
        correctElements,
        incorrectElements,
        missingRequirements: [],
        learnerSubmission: { answer: studentAns, work: working },
      },
      diagnosis: {
        category: diagnosis?.category || "PROCEDURAL_ERROR",
        specificError: diagnosis?.brokenAt || invalidStep?.ruleViolated || "invalid_step",
        explanation: stepMsg,
        confidence: diagnosis?.confidence >= 0.8 ? "HIGH" : "MEDIUM",
      },
      response: {
        assessmentStatement,
        acknowledgement: correctElements.length > 0 ? correctElements[0] : null,
        explanation: stepMsg,
        correction: candidateSteps.length > 0 ? candidateSteps.join(" → ") : null,
        reminder,
        workedExample: candidateSteps.length > 1 ? candidateSteps : null,
      },
      correctAnswer: expected || null,
    };
  }

  // ── 3. MISSING REQUIREMENT (UNSIMPLIFIED FRACTION OR MISSING/WRONG UNIT) ───
  if (
    diagnosis?.brokenAt === "UNSIMPLIFIED_FRACTION" ||
    missingRequirements.includes("simplified_fraction")
  ) {
    const explanation =
      cleanSentence(repair?.explanation) ||
      `${studentAns || "Your fraction"} has the right value, but it is not reduced to lowest terms.`;
    const reminder = dedupeRuleAgainstExplanation(ruleCandidate, explanation);

    return {
      assessment: {
        status: "INCORRECT",
        answerCorrect: false,
        reasoningValid: true,
        completeness: "INCOMPLETE",
        evidenceSufficient: true,
      },
      evidence: {
        correctElements: ["Your fraction has the equivalent value."],
        incorrectElements: studentAns ? [studentAns] : [],
        missingRequirements: ["Simplify to lowest terms"],
        learnerSubmission: { answer: studentAns, work: working },
      },
      diagnosis: {
        category: "FORMAT_REQUIREMENT",
        specificError: "UNSIMPLIFIED_FRACTION",
        explanation,
        confidence: "HIGH",
      },
      response: {
        assessmentStatement: "Your value is equivalent, but you need to simplify the fraction.",
        acknowledgement: "Your fraction has the right value.",
        explanation,
        correction: expected ? `Simplified form: ${expected}` : null,
        reminder,
        workedExample: candidateSteps.length > 0 ? candidateSteps : null,
      },
      correctAnswer: expected || null,
    };
  }

  if (missingRequirements.includes("unit") || diagnosis?.brokenAt === "unit_mismatch") {
    const explanation =
      cleanSentence(evidence?.divergent?.[0]?.meaning) ||
      "Check the unit required by the question.";
    return {
      assessment: {
        status: "INCORRECT",
        answerCorrect: false,
        reasoningValid: true,
        completeness: "INCOMPLETE",
        evidenceSufficient: true,
      },
      evidence: {
        correctElements,
        incorrectElements,
        missingRequirements: ["Required unit"],
        learnerSubmission: { answer: studentAns, work: working },
      },
      diagnosis: {
        category: "MISSING_UNIT",
        specificError: "unit_mismatch",
        explanation,
        confidence: "HIGH",
      },
      response: {
        assessmentStatement: "Check your unit — a required unit is missing or mismatched.",
        acknowledgement: correctElements[0] || null,
        explanation,
        correction: expected ? `Expected answer: ${expected}` : null,
        reminder: null,
        workedExample: null,
        counterExample,
        demonstratedUnderstanding,
      },
      correctAnswer: expected || null,
    };
  }

  // ── 4. INCONCLUSIVE (NO FABRICATED DIAGNOSIS) ────────────────────────────
  if (state === LEARNING_DIAGNOSIS_STATES.INCONCLUSIVE) {
    const cat = diagnosis?.category;
    let assessmentStatement = "Not quite — let's check this carefully.";
    let explanation = expected
      ? `Your answer (${studentAns || "blank"}) does not match ${expected}.`
      : "Your answer does not match the expected result.";

    if (cat === DIAGNOSIS_CATEGORIES.MALFORMED && !studentAns && !working) {
      assessmentStatement = "No answer was submitted.";
      explanation = "Enter your answer or working so I can check it.";
    } else if (cat === DIAGNOSIS_CATEGORIES.MALFORMED) {
      assessmentStatement = "Your response could not be interpreted.";
      explanation = "Write your answer or steps clearly using standard numbers or words.";
    } else if (!working) {
      explanation = expected
        ? `Your answer (${studentAns}) differs from ${expected}. Without written steps, I can't tell which step caused the difference.`
        : "Without written steps, I can't tell which step caused the difference.";
    }

    return {
      assessment: {
        status: !studentAns && !working ? "INCOMPLETE" : "INCONCLUSIVE",
        answerCorrect: false,
        reasoningValid: null,
        completeness: !studentAns && !working ? "INCOMPLETE" : "COMPLETE",
        evidenceSufficient: false,
      },
      evidence: {
        correctElements,
        incorrectElements,
        missingRequirements,
        learnerSubmission: { answer: studentAns, work: working },
      },
      diagnosis: {
        category: cat || "INSUFFICIENT_EVIDENCE",
        specificError: diagnosis?.brokenAt || "insufficient_evidence",
        explanation,
        confidence: "LOW",
      },
      response: {
        assessmentStatement,
        acknowledgement: correctElements[0] || null,
        explanation,
        correction: expected ? `Correct answer: ${expected}` : null,
        reminder: dedupeRuleAgainstExplanation(question?.why, explanation),
        workedExample: candidateSteps.length > 0 ? candidateSteps : null,
      },
      correctAnswer: expected || null,
    };
  }

  // ── 5. DIAGNOSED ERROR / MISCONCEPTION / INCOMPLETE ──────────────────────
  const cat = diagnosis?.category;
  const specificError = diagnosis?.brokenAt || "diagnosed_error";
  const primaryExplanation =
    counterExample?.contrastStatement ||
    cleanSentence(seqAnalysis?.explanation) ||
    cleanSentence(invalidStep?.explanation) ||
    cleanSentence(repair?.explanation) ||
    cleanSentence(evidence?.divergent?.[0]?.meaning) ||
    cleanSentence(diagnosis?.reason?.observed) ||
    (expected ? `Your response differs from ${expected}.` : "Review the step where your method changed.");

  const hasFormulaDemonstrated = demonstratedUnderstanding.some((u) =>
    /formula/i.test(String(u))
  );
  const isArithmeticError = /arithmetic|calculation/i.test(
    `${specificError} ${cat}`
  );
  const assessmentStatement =
    selectControlledAssessmentStatement({
      status: "DIAGNOSED",
      category: cat,
      hasValidSteps:
        (seqAnalysis?.firstErrorIndex >= 0 && seqAnalysis.previousCorrectActions?.length > 0) ||
        validSteps.length > 0,
      hasFormulaDemonstrated,
      isArithmeticError,
      seed: `${evidence?.submissionId || ""}:${specificError}:${studentAns}`,
    }) || "There's an error in your solution.";

  const reminder = dedupeRuleAgainstExplanation(ruleCandidate, primaryExplanation);
  const correction =
    candidateSteps.length === 1
      ? candidateSteps[0]
      : expected
      ? `Target answer: ${expected}`
      : null;

  const contract = {
    assessment: {
      status: cat === DIAGNOSIS_CATEGORIES.INCOMPLETE_ANSWER ? "PARTIAL" : "INCORRECT",
      answerCorrect: false,
      reasoningValid: invalidStep ? false : null,
      completeness: cat === DIAGNOSIS_CATEGORIES.INCOMPLETE_ANSWER ? "INCOMPLETE" : "COMPLETE",
      evidenceSufficient: true,
    },
    evidence: {
      correctElements,
      incorrectElements,
      missingRequirements,
      learnerSubmission: { answer: studentAns, work: working },
    },
    diagnosis: {
      category: cat || "DIAGNOSED",
      specificError,
      explanation: primaryExplanation,
      confidence: diagnosis?.confidence >= 0.8 ? "HIGH" : "MEDIUM",
    },
    response: {
      assessmentStatement,
      acknowledgement: correctElements[0] || null,
      explanation: primaryExplanation,
      correction,
      reminder: counterExample?.rule || reminder,
      workedExample: candidateSteps.length > 1 ? candidateSteps : null,
      counterExample,
      demonstratedUnderstanding,
    },
    correctAnswer: expected || null,
  };

  if (!validateUniversalFeedback(contract)) {
    contract.response.assessmentStatement = expected
      ? `Incorrect — the expected answer is ${expected}.`
      : "Incorrect — review your response.";
  }

  return contract;
}
