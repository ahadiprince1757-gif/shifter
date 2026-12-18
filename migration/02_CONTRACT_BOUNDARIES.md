# 02 — Shared Contract Boundaries

**Implementation:** [safeDtoSanitizer.js](file:///c:/Users/Admin/OneDrive/Desktop/shifter%202/backend/contracts/safeDtoSanitizer.js), exported via [backend/intelligence/index.js](file:///c:/Users/Admin/OneDrive/Desktop/shifter%202/backend/intelligence/index.js).

---

## 1. Request Boundary (`sanitizeClientEvaluationRequest`)
- Accepts client `submissionId`, `questionId`, `subjectId`, `topicId`, `subtopicId`, `skillId`, `subskillId`, `answer`, `work`, `actions`, `assistanceEvents`, and `mode`.
- **Strips** any client-supplied expected answer, authoritative evaluation criteria, or server authority status before backend execution.

## 2. Response Boundaries
- **`sanitizeEvaluationResultForClient(evalResult)`:** Preserves `isCorrect`, `grade`, `evaluationState`, `isFormCompliant`, `isWorkCorrect`, `firstInvalidActionIndex`, `requirementsSatisfied/Violated`, `missingRequirements`, and learner-facing `sequenceAnalysis` (`sequencePosition`, `violatedRequirement`, `explanation`, `previousCorrectActions`), while omitting internal `analysis` / rule-matching traces.
- **`sanitizeLearningDiagnosisForClient(diag, serverAuthorityStatus)`:** Preserves `diagnosisId`, `state`, `diagnosisStatus`, `subject`, `topic`, `subtopicId`, `diagnosedSkillId`, `violatedRequirement`, `evidenceSufficiency`, `skill`, `repair`, `retest.probe`, `response` (`universalFeedback`), and server-assigned `authority_status` (`SERVER_VERIFIED` / `SERVER_OVERRIDDEN` / `INCONCLUSIVE`). Strips `CandidateFindingContract` traces, internal strategy weights, and raw `evidence` signature metadata.
- **`RepairVerificationContract`:** Enforces `Diagnosed Skill ≡ Repair Skill ≡ Retest Skill` on both client and server.
