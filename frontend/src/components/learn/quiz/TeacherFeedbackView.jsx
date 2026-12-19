import React from "react";
import Markdown from "../../content/Markdown";
import ContentSection from "../../content/ContentSection";
import StepList from "../../content/StepList";
import StepItem from "../../content/StepItem";
import QuestionDisplay from "../../feedback/QuestionDisplay";
import StudentApproach from "../../feedback/StudentApproach";
import ErrorExplanation from "../../feedback/ErrorExplanation";
import CorrectMethod from "../../feedback/CorrectMethod";
import RememberRule from "../../feedback/RememberRule";
import StandardAnswer from "../../feedback/StandardAnswer";

/**
 * TeacherFeedbackView
 *
 * One continuous, full-screen teaching document structured through whitespace
 * and typography — NOT floating cards, rounded boxes, colored background panels,
 * or decorative borders.
 *
 * Structure:
 * 01 · QUESTION
 * 02 · YOUR APPROACH
 * 03 · DIAGNOSIS (WHY YOUR THINKING BROKE)
 * 04 · THE RIGHT WAY (Tabular 01, 02 numbered steps demonstrating corrected method)
 * 05 · RULE TO REMEMBER
 * 06 · STANDARD ANSWER (if not redundant)
 * 07 · CHECK YOUR THINKING (targeted verification probe)
 */
export default function TeacherFeedbackView({
  diagnosis,
  rawAnswer = "",
  steps = [],
  why = "",
  isPartial = false,
  questionText = "",
  studentAnswer = "",
  userWork = "",
  isCorrect = false,
  subject = "",
  topic = "",
}) {
  if (!diagnosis && !diagnosis?.feedbackDto) return null;

  const feedbackDto = diagnosis?.feedbackDto || null;
  const authorityStatus =
    diagnosis?.authorityStatus ||
    feedbackDto?.authorityStatus ||
    null;
  const evaluationState =
    diagnosis?.evaluationState ||
    feedbackDto?.evaluationState ||
    null;

  if (authorityStatus === "authority_rejected") {
    return (
      <div className="feedback-document-root" aria-label="Submission Rejected">
        <div className="type-h3" style={{ color: "var(--state-error, #dc2626)", marginBottom: "var(--space-2)" }}>
          Submission could not be verified
        </div>
        <p className="type-body" style={{ color: "var(--text-primary)" }}>
          {feedbackDto?.feedback?.message || "The server rejected this submission. Please check your connection or sign in again and retry."}
        </p>
      </div>
    );
  }

  if (authorityStatus === "provisional" || evaluationState === "unsupported_offline_evaluation") {
    const provMsg = feedbackDto?.feedback?.message || diagnosis?.response?.whatYouDid || "Saved offline for authoritative review.";
    const provExplain = feedbackDto?.feedback?.explanation || diagnosis?.response?.whyYourThinkingBroke || null;
    return (
      <div className="feedback-document-root" aria-label="Provisional Offline Feedback">
        <div
          className="type-h3"
          style={{
            color: isCorrect ? "var(--state-success, #16a34a)" : "var(--state-warning, #d97706)",
            marginBottom: "var(--space-2)",
          }}
        >
          {provMsg}
        </div>
        <p className="type-body" style={{ color: "var(--text-secondary)", fontSize: "13px", marginBottom: "var(--space-2)" }}>
          Provisional offline result — authoritative diagnosis will synchronize when you are back online.
        </p>
        {provExplain && (
          <p className="type-body" style={{ color: "var(--text-primary)" }}>
            {provExplain}
          </p>
        )}
      </div>
    );
  }

  const {
    status,
    whatYouDid,
    whyThisIsWrong = [],
    theRightWay = [],
    remember,
    stepAnalysis = null,
    probe = null,
    repair = null,
    evidence = [],
    verification = null,
    diagnosis: diagDetail = null,
    breakPoint = null,
  } = diagnosis;

  const isActuallyCorrect =
    isCorrect === true ||
    status === "correct" ||
    diagnosis.correctness === "correct";

  // Raw submission content preserved exactly
  const submittedWork = (userWork || diagnosis.userWork || "").trim();
  const studentAns = (studentAnswer || diagnosis.studentAnswer || "").trim();
  const parsedStudentSteps = submittedWork
    ? submittedWork.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)
    : [];
  const hasMultiLineWorking = parsedStudentSteps.length > 1;

  // Helper to safely unpack structured explanations
  const unpack = (val) => {
    if (!val) return "";
    if (typeof val === "object") return val;
    const str = String(val).trim();
    if (str.startsWith("{") && str.endsWith("}")) {
      try {
        const p = JSON.parse(str);
        if (p && typeof p === "object") return p;
      } catch {
        return val;
      }
    }
    return val;
  };

  // Authoritative steps
  const stepsList = Array.isArray(theRightWay) && theRightWay.length > 0 ? theRightWay : steps;
  const standardSteps = [];
  for (const item of (Array.isArray(stepsList) ? stepsList : [stepsList])) {
    const u = unpack(item);
    if (u && typeof u === "object") {
      if (Array.isArray(u.steps)) {
        u.steps.forEach((s) => s && standardSteps.push(String(s).trim()));
      } else if (u.sol || u.solution) {
        String(u.sol || u.solution).split(/\r?\n/).forEach((s) => s.trim() && standardSteps.push(s.trim()));
      }
    } else if (u) {
      standardSteps.push(String(u).trim());
    }
  }

  // Authoritative answer (never expose NaN)
  let expectedAnswer = String(rawAnswer || diagnosis.expected?.[0] || diagnosis.correctAnswer || "").trim();
  if (!expectedAnswer || expectedAnswer.toLowerCase() === "nan" || expectedAnswer.toLowerCase() === "undefined") {
    const lastStep = standardSteps[standardSteps.length - 1];
    const match = lastStep && lastStep.match(/(?:=|is)\s*([^.]+)/i);
    expectedAnswer = match ? match[1].trim() : String(diagnosis.ans || "").trim();
    if (expectedAnswer.toLowerCase() === "nan" || expectedAnswer.toLowerCase() === "undefined") {
      expectedAnswer = "";
    }
  }

  // Rule to remember (never expose NaN)
  const unpackedRemember = unpack(remember);
  const cleanRemember =
    unpackedRemember && typeof unpackedRemember === "object"
      ? unpackedRemember.why || unpackedRemember.explain || unpackedRemember.sol || ""
      : remember;
  let rememberText = String(cleanRemember || why || "").trim();
  if (/\bNaN\b/i.test(rememberText)) {
    const safeWhy = String(why || "").trim();
    rememberText = safeWhy && !/\bNaN\b/i.test(safeWhy)
      ? safeWhy
      : (expectedAnswer
          ? `Double check your calculation: the expected result is ${expectedAnswer}.`
          : "Review the step-by-step method to see where your calculation diverged.");
  }
  if (rememberText) {
    rememberText = rememberText.replace(/\.{2,}$/, ".");
  }

  // Verification Probe
  const targetVerification = verification || probe || null;

  // Breakdown step info if multi-line working exists
  const breakStepIndex = stepAnalysis?.whereYourWorkingBrokeDown?.stepIndex ?? parsedStudentSteps.length;
  const breakStudentStep = stepAnalysis?.whereYourWorkingBrokeDown?.studentStep || parsedStudentSteps[parsedStudentSteps.length - 1] || studentAns;
  const correctedStepVal = stepAnalysis?.whereYourWorkingBrokeDown?.correctedStep || expectedAnswer;

  // Normalized why points
  const rawWhyPoints = Array.isArray(whyThisIsWrong)
    ? whyThisIsWrong
    : (whyThisIsWrong ? [whyThisIsWrong] : []);
  const whyPoints = Array.from(new Set(rawWhyPoints.map((p) => String(p).trim()).filter(Boolean)));

  const responseWhy = diagnosis.response?.whyYourThinkingBroke;
  const errorExplanation =
    (responseWhy && String(responseWhy).trim()) ||
    diagDetail?.explanation ||
    breakPoint?.explanation ||
    (whyPoints.length > 0 ? whyPoints[0] : null) ||
    (expectedAnswer
      ? `You entered "${studentAns}", but the calculation leads to "${expectedAnswer}".`
      : "The calculation diverged from the expected result.");

  const verifiedRights = Array.isArray(diagnosis.whatYouDidRight) && diagnosis.whatYouDidRight.length > 0
    ? diagnosis.whatYouDidRight
    : (Array.isArray(diagnosis.response?.whatYouDidRight) && diagnosis.response.whatYouDidRight.length > 0
        ? diagnosis.response.whatYouDidRight
        : []);
  const showWhatYouDidRight = verifiedRights.length > 0 || (hasMultiLineWorking && breakStepIndex > 1);

  // ==========================================================================
  // UNIVERSAL FEEDBACK INTELLIGENCE (DYNAMIC, CONDITIONAL RENDERER)
  // ==========================================================================
  const uf =
    diagnosis.response?.universalFeedback ||
    diagnosis.universalFeedback ||
    feedbackDto?.feedback?.universalFeedback ||
    null;
  if (uf && uf.response) {
    const { assessment = {}, response: ufResp = {}, correctAnswer: ufCorrectAns } = uf;
    const finalAns = ufCorrectAns || expectedAnswer;
    const showSteps = Array.isArray(ufResp.workedExample) && ufResp.workedExample.length > 0;
    const showFinalAnswer =
      Boolean(finalAns) &&
      !assessment.answerCorrect &&
      !(showSteps && ufResp.workedExample.some((s) => String(s).includes(String(finalAns))));

    return (
      <div className="feedback-document-root" aria-label="Universal Feedback Document">
        {/* 1. Short assessment statement */}
        <div
          className="type-h3"
          style={{
            color:
              assessment.status === "CORRECT"
                ? "var(--state-success, #16a34a)"
                : assessment.status === "INVALID_REASONING"
                ? "var(--state-warning, #d97706)"
                : "var(--text-primary)",
            marginBottom: "var(--space-2)",
          }}
        >
          {ufResp.assessmentStatement}
        </div>

        {/* 2. Verified acknowledgement (only when earned) */}
        {ufResp.acknowledgement && (
          <p className="type-body" style={{ color: "var(--text-secondary)", marginBottom: "var(--space-2)" }}>
            {ufResp.acknowledgement}
          </p>
        )}

        {/* 3. Contextual explanation */}
        {ufResp.explanation && (
          <div className="type-body" style={{ color: "var(--text-primary)", marginBottom: "var(--space-3)" }}>
            <Markdown>{ufResp.explanation}</Markdown>
          </div>
        )}

        {/* 4. Multi-line student working trace when present */}
        {hasMultiLineWorking && !assessment.answerCorrect && (
          <div style={{ marginBottom: "var(--space-3)" }}>
            <StepList>
              {parsedStudentSteps.map((line, idx) => {
                const stepNum = idx + 1;
                const isError = stepNum === breakStepIndex;
                return (
                  <StepItem key={idx} number={stepNum} isCorrected={isError}>
                    <code>{line}</code>
                    {isError && (
                      <span style={{ marginLeft: "8px", color: "var(--state-error, #dc2626)", fontSize: "12px", fontWeight: 600 }}>
                        ← Error here
                      </span>
                    )}
                  </StepItem>
                );
              })}
            </StepList>
          </div>
        )}

        {/* 5. Conditional correction or worked steps */}
        {showSteps ? (
          <CorrectMethod steps={ufResp.workedExample} title="How to solve it" />
        ) : ufResp.correction ? (
          <div className="type-body" style={{ color: "var(--text-primary)", marginBottom: "var(--space-2)" }}>
            <strong>Correction: </strong>
            <Markdown>{ufResp.correction}</Markdown>
          </div>
        ) : null}

        {/* 6. Conditional reminder */}
        {ufResp.reminder && (
          <RememberRule ruleText={ufResp.reminder} title="Remember" />
        )}

        {/* 7. Conditional final answer */}
        {showFinalAnswer && (
          <div className="type-body" style={{ marginTop: "var(--space-2)", color: "var(--text-primary)" }}>
            <strong>Answer: </strong>
            <span>{finalAns}</span>
          </div>
        )}
      </div>
    );
  }

  // ==========================================================================
  // PATH 1: CORRECT (Student Reasoning Confirmed)
  // ==========================================================================
  if (isActuallyCorrect) {
    return (
      <div className="feedback-document-root" aria-label="Correct Exercise Feedback">
        {/* 01 · QUESTION */}
        <QuestionDisplay questionText={questionText} />

        {/* 02 · YOUR APPROACH */}
        {hasMultiLineWorking ? (
          <ContentSection title="YOUR APPROACH">
            <div className="type-body" style={{ color: "var(--text-primary)" }}>
              <p style={{ marginBottom: "var(--space-2)", color: "var(--text-secondary)", fontSize: "13px" }}>
                You submitted your working:
              </p>
              <StepList>
                {parsedStudentSteps.map((line, idx) => (
                  <StepItem key={idx} number={idx + 1}>
                    <code>{line}</code>
                  </StepItem>
                ))}
              </StepList>
            </div>
          </ContentSection>
        ) : (
          <StudentApproach
            studentAnswer={studentAns}
            approachSummary={submittedWork || (studentAns ? `You entered "${studentAns}".` : "")}
          />
        )}

        {/* WHAT YOU DID RIGHT */}
        <ContentSection title="WHAT YOU DID RIGHT">
          <div className="type-body" style={{ color: "var(--text-primary)" }}>
            <p>
              {whatYouDid || "Your reasoning and calculation correctly follow the standard method."}
            </p>
          </div>
        </ContentSection>

        {/* THE RIGHT WAY (Always show the full step-by-step worked solution) */}
        {standardSteps.length > 0 && (
          <CorrectMethod steps={standardSteps} title="HOW TO SOLVE IT (STEP-BY-STEP)" />
        )}

        {/* RULE TO REMEMBER */}
        {rememberText && (
          <RememberRule ruleText={rememberText} title="RULE TO REMEMBER" />
        )}

        {/* STANDARD ANSWER */}
        {expectedAnswer && (
          <StandardAnswer answer={expectedAnswer} steps={standardSteps} />
        )}
      </div>
    );
  }

  // ==========================================================================
  // PATH 2: DIAGNOSED / INCONCLUSIVE (Continuous Teaching Document)
  // ==========================================================================
  return (
    <div className="feedback-document-root" aria-label="Feedback Document">
      {/* 01 · QUESTION */}
      <QuestionDisplay questionText={questionText} />

      {/* 02 · YOUR APPROACH */}
      {hasMultiLineWorking ? (
        <ContentSection title="YOUR APPROACH">
          <div className="type-body" style={{ color: "var(--text-primary)" }}>
            <p style={{ marginBottom: "var(--space-2)", color: "var(--text-secondary)", fontSize: "13px" }}>
              You submitted your working:
            </p>
            <StepList>
              {parsedStudentSteps.map((line, idx) => {
                const stepNum = idx + 1;
                const isError = stepNum === breakStepIndex;
                return (
                  <StepItem key={idx} number={stepNum} isCorrected={isError}>
                    <code>{line}</code>
                    {isError && (
                      <span style={{ marginLeft: "8px", color: "var(--state-error, #dc2626)", fontSize: "12px", fontWeight: 600 }}>
                        ← Where working diverged
                      </span>
                    )}
                  </StepItem>
                );
              })}
            </StepList>
          </div>
        </ContentSection>
      ) : (
        <StudentApproach
          studentAnswer={studentAns}
          approachSummary={submittedWork || (studentAns ? `You entered "${studentAns}".` : "")}
        />
      )}

      {/* 03 · WHAT YOU DID RIGHT */}
      {showWhatYouDidRight && (
        <ContentSection title="WHAT YOU DID RIGHT">
          <div className="type-body" style={{ color: "var(--text-primary)" }}>
            {verifiedRights.length > 0 ? (
              verifiedRights.map((item, idx) => (
                <p key={idx} style={{ margin: "4px 0" }}>
                  {item}
                </p>
              ))
            ) : (
              parsedStudentSteps.slice(0, breakStepIndex - 1).map((line, idx) => (
                <p key={idx} style={{ margin: "2px 0" }}>
                  Step {idx + 1} was valid: <code>{line}</code>.
                </p>
              ))
            )}
          </div>
        </ContentSection>
      )}

      {/* 04 · WHY YOUR THINKING BROKE */}
      <ContentSection title="WHY YOUR THINKING BROKE">
        <div className="type-body" style={{ color: "var(--text-primary)" }}>
          {hasMultiLineWorking && breakStudentStep && (
            <p style={{ fontFamily: "monospace", fontWeight: 600, color: "var(--state-error, #dc2626)", marginBottom: "4px" }}>
              {breakStudentStep}
            </p>
          )}
          <Markdown>{errorExplanation}</Markdown>
        </div>
      </ContentSection>

      {/* 05 · THE RIGHT WAY (Tabular deliberate 01, 02 steps) */}
      {standardSteps.length > 0 && (
        <CorrectMethod steps={standardSteps} title="THE RIGHT WAY" />
      )}

      {/* 06 · RULE TO REMEMBER */}
      {rememberText && (
        <RememberRule ruleText={rememberText} title="RULE TO REMEMBER" />
      )}

      {/* 07 · STANDARD ANSWER (omitted if redundant with last step) */}
      {expectedAnswer && (
        <StandardAnswer answer={expectedAnswer} steps={standardSteps} />
      )}
    </div>
  );
}
