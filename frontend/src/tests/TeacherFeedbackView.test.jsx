import React from "react";
import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import TeacherFeedbackView from "../components/learn/quiz/TeacherFeedbackView.jsx";

describe("TeacherFeedbackView — Corrective Instruction & Integrity Rendering", () => {
  it("renders WHERE, WHY, HOW, corrected step, and final answer for an available correction", () => {
    const html = renderToStaticMarkup(
      <TeacherFeedbackView
        diagnosis={{ state: "DIAGNOSED", status: "diagnosed" }}
        authorityStatus="authoritative"
        studentAnswer="44"
        userWork={"12 + 16 * 2\n12 + 32\n44"}
        feedbackDto={{
          submissionId: "sub_tv_1",
          authorityStatus: "authoritative",
          evaluationState: "incorrect",
          isCorrect: false,
          diagnosis: { status: "confirmed", diagnosedSkillId: "chem-molar-mass" },
          feedback: {
            message: "Review the formula components.",
            correctiveInstruction: {
              status: "available",
              corrections: [
                {
                  correctionId: "corr_1",
                  skillId: "chem-molar-mass",
                  where: { locationType: "expression", learnerText: "12 + 16 * 2" },
                  why: { explanation: "Na2CO3 contains two sodium atoms, one carbon atom, and three oxygen atoms." },
                  how: {
                    correctedStep: "2 * 23 + 12 + 3 * 16",
                    steps: [
                      { order: 1, instruction: "Calculate sodium.", expression: "2 * 23 = 46" },
                      { order: 2, instruction: "Calculate carbon.", expression: "1 * 12 = 12" },
                      { order: 3, instruction: "Calculate oxygen.", expression: "3 * 16 = 48" },
                      { order: 4, instruction: "Add contributions.", expression: "46 + 12 + 48 = 106" },
                    ],
                    finalAnswer: { value: 106, unit: "g mol^-1" },
                  },
                  remember: "Multiply each element's atomic mass by its atom count.",
                },
              ],
            },
          },
          repair: {
            repairSkillId: "chem-molar-mass",
            retestSkillId: "chem-molar-mass",
            repairObjective: "Include all formula atoms.",
            retestRequired: true,
          },
        }}
      />
    );

    expect(html).toContain("WHERE");
    expect(html).toContain("12 + 16 * 2");
    expect(html).toContain("WHY");
    expect(html).toContain("Na2CO3 contains two sodium atoms");
    expect(html).toContain("HOW");
    expect(html).toContain("2 * 23 + 12 + 3 * 16");
    expect(html).toContain("106");
    expect(html).toContain("g mol^-1");
    expect(html).not.toContain("Where working diverged");
  });

  it("does not show correction or repair sections for a correct answer", () => {
    const html = renderToStaticMarkup(
      <TeacherFeedbackView
        diagnosis={{ state: "CORRECT", status: "correct" }}
        authorityStatus="authoritative"
        isCorrect={true}
        studentAnswer="44"
        userWork={"12+16*2\n12+32\n44"}
        feedbackDto={{
          submissionId: "sub_tv_ok",
          authorityStatus: "authoritative",
          evaluationState: "correct",
          isCorrect: true,
          diagnosis: { status: "correct", diagnosedSkillId: "chem-molar-mass" },
          feedback: {
            message: "Well done — your answer is correct.",
            demonstratedUnderstanding: [{ skillId: "calculation_execution", label: "Calculation steps", status: "demonstrated", confidence: "confirmed" }],
            correctiveInstruction: { status: "not_required", corrections: [] },
          },
          repair: { interventionType: "affirmation_no_repair", retestRequired: false },
        }}
      />
    );

    expect(html).toContain("Well done — your answer is correct.");
    expect(html).not.toContain("HOW TO CORRECT THIS");
    expect(html).not.toContain("Where working diverged");
    expect(html).not.toContain("YOUR TARGETED REPAIR");
  });

  it("handles multiple corrections and does not invent content when unsupported", () => {
    const multiHtml = renderToStaticMarkup(
      <TeacherFeedbackView
        diagnosis={{ state: "DIAGNOSED", status: "diagnosed" }}
        authorityStatus="authoritative"
        isCorrect={false}
        studentAnswer="bad"
        feedbackDto={{
          submissionId: "sub_tv_multi",
          authorityStatus: "authoritative",
          evaluationState: "incorrect",
          isCorrect: false,
          diagnosis: { status: "confirmed" },
          feedback: {
            message: "Multiple corrections needed.",
            correctiveInstruction: {
              status: "available",
              corrections: [
                {
                  correctionId: "c1",
                  where: { locationType: "expression", learnerText: "step 1" },
                  why: { explanation: "Reason 1" },
                  how: { correctedStep: "fix 1", steps: [{ order: 1, instruction: "Do 1", expression: "1" }] },
                },
                {
                  correctionId: "c2",
                  where: { locationType: "unit", learnerText: "km" },
                  why: { explanation: "Reason 2" },
                  how: { correctedStep: "km/h", steps: [{ order: 1, instruction: "Do 2", expression: "2" }] },
                },
              ],
            },
          },
        }}
      />
    );
    expect(multiHtml).toContain("CORRECTION 1");
    expect(multiHtml).toContain("CORRECTION 2");

    const unsupHtml = renderToStaticMarkup(
      <TeacherFeedbackView
        diagnosis={{ state: "INCONCLUSIVE", status: "inconclusive" }}
        authorityStatus="provisional"
        studentAnswer="essay text"
        feedbackDto={{
          submissionId: "sub_tv_unsup",
          authorityStatus: "provisional",
          evaluationState: "unsupported_offline_evaluation",
          isCorrect: false,
          feedback: { message: "Saved offline for authoritative review when you reconnect." },
        }}
      />
    );
    expect(unsupHtml).toContain("Provisional offline result");
    expect(unsupHtml).not.toContain("HOW TO CORRECT THIS");
  });

  it("renders distinct non-offline messages for backend_error, request_timeout, auth_error, and rate_limited", () => {
    const cases = [
      { kind: "backend_error", status: "backend_error", evalState: "authority_unavailable", expectedText: "temporarily unavailable" },
      { kind: "request_timeout", status: "request_timeout", evalState: "authority_unavailable", expectedText: "took too long" },
      { kind: "auth_error", status: "auth_required", evalState: "authentication_required", expectedText: "Sign-in required" },
      { kind: "rate_limited", status: "rate_limited", evalState: "authority_unavailable", expectedText: "Too many submissions" },
    ];
    for (const c of cases) {
      const html = renderToStaticMarkup(
        <TeacherFeedbackView
          diagnosis={{}}
          authorityStatus={c.status}
          failureKind={c.kind}
          feedbackDto={{
            submissionId: `sub_${c.kind}`,
            authorityStatus: c.status,
            failureKind: c.kind,
            evaluationState: c.evalState,
            isCorrect: false,
            feedback: {},
          }}
        />
      );
      expect(html).toContain(c.expectedText);
      expect(html).not.toContain("Provisional offline result");
    }
  });
});
