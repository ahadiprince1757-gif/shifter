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
  feedbackDto: propFeedbackDto = null,
  authorityStatus: propAuthorityStatus = null,
  failureKind: propFailureKind = null,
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
  if (!diagnosis && !propFeedbackDto && !diagnosis?.feedbackDto) return null;

  const feedbackDto = propFeedbackDto || diagnosis?.feedbackDto || null;
  const authorityStatus =
    propAuthorityStatus ||
    diagnosis?.authorityStatus ||
    feedbackDto?.authorityStatus ||
    null;
  const failureKind =
    propFailureKind ||
    feedbackDto?.failureKind ||
    diagnosis?.failureKind ||
    null;
  const evaluationState =
    diagnosis?.evaluationState ||
    feedbackDto?.evaluationState ||
    null;

  if (
    authorityStatus === "auth_required" ||
    failureKind === "auth_error" ||
    evaluationState === "authentication_required"
  ) {
    return (
      <div className="feedback-document-root" aria-label="Authentication Required">
        <div className="type-h3" style={{ color: "var(--state-warning, #d97706)", marginBottom: "var(--space-2)" }}>
          {feedbackDto?.feedback?.message || "Sign-in required to verify your answer."}
        </div>
        <p className="type-body" style={{ color: "var(--text-primary)" }}>
          {feedbackDto?.feedback?.explanation || "Your session has expired or is missing. Please sign in again and retry."}
        </p>
      </div>
    );
  }

  if (authorityStatus === "authority_rejected") {
    return (
      <div className="feedback-document-root" aria-label="Submission Rejected">
        <div className="type-h3" style={{ color: "var(--state-error, #dc2626)", marginBottom: "var(--space-2)" }}>
          Submission could not be verified
        </div>
        <p className="type-body" style={{ color: "var(--text-primary)" }}>
          {feedbackDto?.feedback?.message || "The server rejected this submission. Please check your submission and retry."}
        </p>
        {feedbackDto?.feedback?.explanation && (
          <p className="type-body" style={{ color: "var(--text-secondary)", fontSize: "13px", marginTop: "var(--space-1)" }}>
            {feedbackDto.feedback.explanation}
          </p>
        )}
      </div>
    );
  }

  if (
    evaluationState === "authority_unavailable" ||
    failureKind === "backend_error" ||
    failureKind === "request_timeout" ||
    failureKind === "rate_limited" ||
    failureKind === "invalid_server_response" ||
    failureKind === "network_unreachable"
  ) {
    const defaultByKind = {
      backend_error: {
        title: "Verification service is temporarily unavailable.",
        body: "The server encountered an error while checking your answer. Your work is saved locally—please retry.",
      },
      request_timeout: {
        title: "The server took too long to respond.",
        body: "Your answer was saved locally. Please retry in a moment.",
      },
      rate_limited: {
        title: "Too many submissions in a short time.",
        body: "Please wait a moment before retrying your submission.",
      },
      invalid_server_response: {
        title: "Received an unexpected response from the server.",
        body: "Your answer was saved locally, but the server response could not be verified. Please retry.",
      },
      network_unreachable: {
        title: "Unable to reach the verification server.",
        body: "Your device appears online, but the server could not be reached. Please retry.",
      },
    };
    const fallbackCopy = defaultByKind[failureKind] || defaultByKind.backend_error;
    return (
      <div className="feedback-document-root" aria-label="Verification Unavailable">
        <div className="type-h3" style={{ color: "var(--state-warning, #d97706)", marginBottom: "var(--space-2)" }}>
          {feedbackDto?.feedback?.message || fallbackCopy.title}
        </div>
        <p className="type-body" style={{ color: "var(--text-primary)" }}>
          {feedbackDto?.feedback?.explanation || fallbackCopy.body}
        </p>
      </div>
    );
  }

  if (
    failureKind === "offline" ||
    (authorityStatus === "provisional" && !failureKind) ||
    evaluationState === "unsupported_offline_evaluation"
  ) {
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

  // Breakdown step info if multi-line working exists (NEVER blame the last line by default)
  const breakStepIndex = stepAnalysis?.whereYourWorkingBrokeDown?.stepIndex ?? null;
  const breakStudentStep = stepAnalysis?.whereYourWorkingBrokeDown?.studentStep || null;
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

  // ==========================================================================
  // GLOBAL FEEDBACK INTERFACE (UNIFIED 9-SECTION AUTHORITATIVE DTO RENDERER)
  // ==========================================================================
  if (feedbackDto && authorityStatus === "authoritative") {
    const fb = feedbackDto.feedback || {};
    const sol = fb.instructionalSolution || {};
    const ce = fb.counterExample || uf?.response?.counterExample || null;
    const corrective = fb.correctiveInstruction || null;
    const hasCorrective =
      !feedbackDto.isCorrect &&
      corrective &&
      (corrective.status === "available" || corrective.status === "partially_available") &&
      Array.isArray(corrective.corrections) &&
      corrective.corrections.length > 0;
    const demonstrated = Array.isArray(fb.demonstratedUnderstanding)
      ? fb.demonstratedUnderstanding.map((d) => (typeof d === "string" ? d : d?.label || d?.skillId)).filter(Boolean)
      : [];
    const unproven = Array.isArray(fb.unprovenUnderstanding)
      ? fb.unprovenUnderstanding.map((u) => (typeof u === "string" ? u : u?.label || u?.skillId)).filter(Boolean)
      : [];
    const missingReqs = Array.isArray(feedbackDto.missingRequirements)
      ? feedbackDto.missingRequirements
      : [];
    const repairInfo = feedbackDto.repair || null;
    const hist = fb.historyContext || null;
    const solutionSteps =
      Array.isArray(sol.steps) && sol.steps.length > 0
        ? sol.steps
        : Array.isArray(fb.correction)
        ? fb.correction
        : [];
    const finalAns = sol.finalResult || expectedAnswer;

    return (
      <div className="feedback-document-root" aria-label="Universal Feedback Document">
        {/* SECTION 1 — RESULT AND UNDERSTANDING STATUS */}
        <ContentSection title="RESULT & UNDERSTANDING STATUS">
          <div
            className="type-h3"
            style={{
              color: feedbackDto.isCorrect
                ? "var(--state-success, #16a34a)"
                : feedbackDto.diagnosis?.status === "insufficient_evidence"
                ? "var(--state-warning, #d97706)"
                : "var(--text-primary)",
              marginBottom: "var(--space-1)",
            }}
          >
            {fb.message}
          </div>
          {studentAns && (
            <p className="type-body" style={{ color: "var(--text-secondary)", fontSize: "13px" }}>
              Submitted: <strong>{studentAns}</strong> · Status: {feedbackDto.evaluationState} ({feedbackDto.authorityStatus})
            </p>
          )}
          {missingReqs.length > 0 && (
            <p className="type-body" style={{ color: "var(--state-warning, #d97706)", fontSize: "13px", marginTop: "4px" }}>
              Missing requirements: {missingReqs.join(", ")}
            </p>
          )}
        </ContentSection>

        {/* SECTION 2 — WHAT YOU UNDERSTOOD CORRECTLY */}
        {(demonstrated.length > 0 || unproven.length > 0) && (
          <ContentSection title="WHAT YOU UNDERSTOOD CORRECTLY">
            {demonstrated.map((item, idx) => (
              <p key={idx} className="type-body" style={{ margin: "2px 0" }}>
                ✓ {item}
              </p>
            ))}
            {unproven.map((item, idx) => (
              <p key={`up_${idx}`} className="type-body" style={{ color: "var(--text-secondary)", fontSize: "13px", margin: "4px 0 0" }}>
                Note: {item}
              </p>
            ))}
          </ContentSection>
        )}

        {/* SECTION 3 — WHERE, WHY & HOW (CORRECTIVE INSTRUCTION ENGINE) */}
        {hasCorrective ? (
          corrective.corrections.map((corr, cIdx) => (
            <ContentSection
              key={corr.correctionId || cIdx}
              title={corrective.corrections.length > 1 ? `CORRECTION ${cIdx + 1}` : "HOW TO CORRECT THIS"}
            >
              {corr.where && (
                <div style={{ marginBottom: "var(--space-2)" }}>
                  <div className="type-meta" style={{ textTransform: "uppercase", marginBottom: "2px" }}>
                    WHERE
                  </div>
                  <p className="type-body" style={{ margin: 0 }}>
                    <code>{corr.where.learnerText}</code>
                    {corr.where.locationType ? ` (${corr.where.locationType})` : ""}
                  </p>
                </div>
              )}
              {corr.why?.explanation && (
                <div style={{ marginBottom: "var(--space-2)" }}>
                  <div className="type-meta" style={{ textTransform: "uppercase", marginBottom: "2px" }}>
                    WHY
                  </div>
                  <div className="type-body">
                    <Markdown>{corr.why.explanation}</Markdown>
                  </div>
                </div>
              )}
              {corr.how && Array.isArray(corr.how.steps) && corr.how.steps.length > 0 && (
                <div style={{ marginBottom: "var(--space-2)" }}>
                  <div className="type-meta" style={{ textTransform: "uppercase", marginBottom: "4px" }}>
                    HOW
                  </div>
                  {corr.how.correctedStep && (
                    <p className="type-body" style={{ marginBottom: "4px" }}>
                      <strong>Corrected step:</strong> <code>{corr.how.correctedStep}</code>
                    </p>
                  )}
                  <StepList>
                    {corr.how.steps.map((st, sIdx) => (
                      <StepItem key={sIdx} number={st.order || sIdx + 1}>
                        <span>{st.instruction}: </span>
                        <code>{st.expression}</code>
                      </StepItem>
                    ))}
                  </StepList>
                  {corr.how.finalAnswer?.value != null && (
                    <p className="type-body" style={{ marginTop: "4px" }}>
                      <strong>Final answer:</strong> {corr.how.finalAnswer.value}
                      {corr.how.finalAnswer.unit ? ` ${corr.how.finalAnswer.unit}` : ""}
                    </p>
                  )}
                </div>
              )}
              {corr.remember && <RememberRule ruleText={corr.remember} title="PRINCIPLE TO REMEMBER" />}
            </ContentSection>
          ))
        ) : (
          <>
            {/* SECTION 3 — WHERE YOUR RESPONSE NEEDS CORRECTION */}
            {!feedbackDto.isCorrect && (ce || feedbackDto.diagnosis?.error?.whatFailed?.length > 0) && (
              <ContentSection title="WHERE YOUR RESPONSE NEEDS CORRECTION">
                {ce && (
                  <div style={{ marginBottom: "var(--space-2)" }}>
                    {ce.yourCalculation && (
                      <p className="type-body" style={{ margin: "2px 0" }}>
                        <strong>Your calculation:</strong> <code>{ce.yourCalculation}</code>
                      </p>
                    )}
                    {ce.correctApplication && (
                      <p className="type-body" style={{ margin: "2px 0" }}>
                        <strong>Correct application:</strong> <code>{ce.correctApplication}</code>
                      </p>
                    )}
                  </div>
                )}
                {Array.isArray(feedbackDto.diagnosis?.error?.whatFailed) &&
                  feedbackDto.diagnosis.error.whatFailed.map((f, idx) => (
                    <p key={idx} className="type-body" style={{ color: "var(--state-error, #dc2626)", margin: "2px 0" }}>
                      • {f}
                    </p>
                  ))}
              </ContentSection>
            )}

            {/* SECTION 4 — UNDERSTAND WHY IT IS INCORRECT */}
            {fb.explanation && (
              <ContentSection title="UNDERSTAND WHY">
                <div className="type-body">
                  <Markdown>{fb.explanation}</Markdown>
                </div>
              </ContentSection>
            )}

            {/* SECTION 5 — THE CORRECT APPROACH */}
            {(solutionSteps.length > 0 || finalAns || sol.limitationNote) && (
              <ContentSection title="THE CORRECT APPROACH">
                {sol.approach && (
                  <p className="type-body" style={{ marginBottom: "var(--space-2)" }}>
                    {sol.approach}
                  </p>
                )}
                {solutionSteps.length > 0 && <CorrectMethod steps={solutionSteps} title="" />}
                {finalAns && !feedbackDto.isCorrect && (
                  <p className="type-body" style={{ marginTop: "var(--space-2)" }}>
                    <strong>Expected result:</strong> {finalAns}
                  </p>
                )}
                {sol.limitationNote && solutionSteps.length === 0 && (
                  <p className="type-body" style={{ color: "var(--text-secondary)", fontSize: "13px" }}>
                    {sol.limitationNote}
                  </p>
                )}
              </ContentSection>
            )}

            {/* SECTION 6 — PRINCIPLE TO REMEMBER */}
            {fb.reminder && <RememberRule ruleText={fb.reminder} title="PRINCIPLE TO REMEMBER" />}
          </>
        )}

        {/* SECTIONS 7 & 8 — TARGETED REPAIR & VERIFICATION */}
        {repairInfo && repairInfo.repairObjective && !feedbackDto.isCorrect && (
          <ContentSection title="YOUR TARGETED REPAIR">
            <p className="type-body" style={{ margin: "2px 0" }}>
              {repairInfo.repairObjective}
            </p>
            {repairInfo.retestRequired && repairInfo.retestSkillId && (
              <p className="type-body" style={{ color: "var(--text-secondary)", fontSize: "13px", marginTop: "4px" }}>
                Next verification skill: {repairInfo.retestSkillId}
              </p>
            )}
          </ContentSection>
        )}

        {/* SECTION 9 — YOUR LEARNING HISTORY */}
        {hist && hist.contextNote && hist.state !== "first_occurrence" && (
          <ContentSection title="YOUR LEARNING HISTORY">
            <p className="type-body" style={{ color: "var(--text-secondary)", fontSize: "13px" }}>
              {hist.contextNote}
            </p>
          </ContentSection>
        )}
      </div>
    );
  }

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
