/**
 * English Deterministic Evaluator Adapter (Phase 2)
 * Evaluates grammar/tense/punctuation rules, accepted alternatives, and honest insufficient_evidence
 * for subjective open-ended responses without deterministic rubrics.
 */

import { evaluateAnswer } from "../../../utils/grader.js";
import { GRADE_STATUS } from "../../contracts/EvaluationResultContract.js";
import { createStepEvaluationRecord, STEP_EVALUATION_STATUS } from "../StepEvaluationModel.js";

export class EnglishEvaluatorAdapter {
  constructor() {
    this.id = "eng_deterministic_v1";
    this.version = "1.0.0";
  }

  evaluate(request) {
    const { question, originalAnswer, originalWork } = request;
    const ans = String(originalAnswer || "").trim();
    const expected = question.ans ?? question.answer ?? question.correctAnswer ?? "";

    if (!ans) {
      return {
        isCorrect: false,
        grade: GRADE_STATUS.BLANK,
        studentAnswer: originalAnswer,
        userWork: originalWork,
        correctAnswer: String(expected || ""),
        evaluationState: "incomplete",
        requirementsEvaluated: ["response_provided"],
        requirementsSatisfied: [],
        requirementsViolated: ["response_provided"],
        missingRequirements: ["response_provided"],
        evidenceSufficient: false,
      };
    }

    // Open-ended subjective prompt without deterministic expected answer or rubric
    if (question.subjective === true && !expected && !Array.isArray(question.acceptedAnswers)) {
      return {
        isCorrect: false,
        grade: GRADE_STATUS.UNGRADABLE,
        studentAnswer: originalAnswer,
        userWork: originalWork,
        correctAnswer: "",
        evaluationState: "insufficient_evidence",
        requirementsEvaluated: [],
        requirementsSatisfied: [],
        requirementsViolated: [],
        missingRequirements: [],
        evidenceSufficient: false,
        method: "subjective_not_automated",
      };
    }

    const requirementsEvaluated = ["meaning_and_grammar"];
    const requirementsSatisfied = [];
    const requirementsViolated = [];
    const missingRequirements = [];

    // Check explicit punctuation/capitalization criteria when specified by question
    if (question.requireCapitalization && !/^[A-Z]/.test(ans)) {
      requirementsEvaluated.push("capitalization");
      requirementsViolated.push("capitalization");
      missingRequirements.push("capitalization");
    } else if (question.requireCapitalization) {
      requirementsEvaluated.push("capitalization");
      requirementsSatisfied.push("capitalization");
    }

    if (question.requireEndPunctuation && !/[.!?]$/.test(ans)) {
      requirementsEvaluated.push("end_punctuation");
      requirementsViolated.push("end_punctuation");
      missingRequirements.push("end_punctuation");
    } else if (question.requireEndPunctuation) {
      requirementsEvaluated.push("end_punctuation");
      requirementsSatisfied.push("end_punctuation");
    }

    // Check explicit accepted alternatives first, then exact/strict grammar comparison when expected sentence is given
    const accepted = Array.isArray(question.acceptedAnswers) ? question.acceptedAnswers : [];
    const normAns = ans.toLowerCase().replace(/\s+/g, " ");
    const normExp = String(expected || "").trim().toLowerCase().replace(/\s+/g, " ");
    const matchesAccepted = accepted.some(
      (alt) => String(alt || "").trim().toLowerCase().replace(/\s+/g, " ") === normAns
    );

    let raw;
    if (matchesAccepted) {
      raw = { isCorrect: true, grade: GRADE_STATUS.CORRECT, correctAnswer: String(expected || accepted[0] || "") };
    } else if (normExp && /correct|rewrite|grammar|tense|agreement/i.test(String(question.q || ""))) {
      const stripPunct = (s) => s.replace(/[.!?]+$/g, "").trim();
      const exactGrammarMatch =
        normAns === normExp ||
        (!question.requireEndPunctuation && stripPunct(normAns) === stripPunct(normExp));
      raw = {
        isCorrect: exactGrammarMatch,
        grade: exactGrammarMatch ? GRADE_STATUS.CORRECT : GRADE_STATUS.INCORRECT,
        correctAnswer: String(expected),
      };
    } else {
      raw = evaluateAnswer(originalAnswer, question, originalWork);
    }

    const isGrammarOk = Boolean(raw.isCorrect);
    if (isGrammarOk) requirementsSatisfied.push("meaning_and_grammar");
    else requirementsViolated.push("meaning_and_grammar");

    const allSatisfied = isGrammarOk && requirementsViolated.length === 0;
    const isPartial = !allSatisfied && requirementsSatisfied.length > 0;

    return {
      isCorrect: allSatisfied,
      grade: allSatisfied
        ? GRADE_STATUS.CORRECT
        : isPartial
        ? GRADE_STATUS.PARTIAL
        : GRADE_STATUS.INCORRECT,
      studentAnswer: originalAnswer,
      userWork: originalWork,
      correctAnswer: raw.correctAnswer || String(expected || ""),
      evaluationState: allSatisfied
        ? "correct"
        : isPartial
        ? "partially_correct"
        : "incorrect",
      requirementsEvaluated,
      requirementsSatisfied,
      requirementsViolated,
      missingRequirements,
      actionEvaluations: [
        createStepEvaluationRecord({
          submissionId: request.submissionId,
          sequenceNumber: 1,
          actionType: "english_response",
          inputEvidence: ans,
          expectedRequirement: "meaning_and_grammar",
          evaluationStatus: allSatisfied
            ? STEP_EVALUATION_STATUS.CORRECT
            : isPartial
            ? STEP_EVALUATION_STATUS.PARTIALLY_CORRECT
            : STEP_EVALUATION_STATUS.INCORRECT,
          correctness: allSatisfied,
          errorClassification: allSatisfied ? null : requirementsViolated[0] || "grammar_or_format_error",
          violatedRequirement: allSatisfied ? null : requirementsViolated[0] || null,
          evaluatorId: this.id,
          evaluatorVersion: this.version,
        }),
      ],
      evidenceSufficient: true,
      method: matchesAccepted ? "accepted_alternative" : raw.answerEvaluation?.method || "english_deterministic",
    };
  }
}
