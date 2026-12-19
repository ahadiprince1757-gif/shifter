/**
 * Concrete Counter-Example, Evidence-Grounded Contrast & Understanding Preservation
 *
 * Vertical Slice 1 of Phase 2 Universal Feedback Intelligence.
 * Rules:
 * - Uses the learner's actual numbers/expressions when available in evidence.
 * - Never claims to read unobserved mental beliefs ("You believe..."); describes observable working.
 * - Never fabricates a counter-example when evidence is insufficient.
 */

function clean(val) {
  return String(val ?? "").trim();
}

function extractBodmasNumbers(questionText = "", studentAnswer = "", userWork = "") {
  const combined = `${questionText}\n${userWork}`;
  const addMult = combined.match(/(-?\d+(?:\.\d+)?)\s*\+\s*(-?\d+(?:\.\d+)?)\s*[×*x]\s*(-?\d+(?:\.\d+)?)/i);
  if (!addMult) return null;

  const a = Number(addMult[1]);
  const b = Number(addMult[2]);
  const c = Number(addMult[3]);
  if (!Number.isFinite(a) || !Number.isFinite(b) || !Number.isFinite(c)) return null;

  const leftToRight = Number(((a + b) * c).toFixed(6));
  const correctVal = Number((a + b * c).toFixed(6));
  const ansNum = Number(String(studentAnswer).replace(/[^0-9.-]/g, ""));

  if (Number.isFinite(ansNum) && Math.abs(ansNum - leftToRight) < 1e-6) {
    return {
      a,
      b,
      c,
      leftToRight,
      correctVal,
    };
  }
  return null;
}

function extractRateNumbers(questionText = "", studentAnswer = "", expectedAnswer = "") {
  const distMatch = String(questionText).match(/(\d+(?:\.\d+)?)\s*(km|m|miles?|mi)\b/i);
  const timeMatch = String(questionText).match(/(\d+(?:\.\d+)?)\s*(hours?|hrs?|h|seconds?|secs?|s)\b/i);
  if (!distMatch || !timeMatch) return null;

  const d = Number(distMatch[1]);
  const t = Number(timeMatch[1]);
  if (!Number.isFinite(d) || !Number.isFinite(t) || t === 0) return null;

  const mult = d * t;
  const ansNum = Number(String(studentAnswer).replace(/[^0-9.-]/g, ""));
  if (Number.isFinite(ansNum) && Math.abs(ansNum - mult) < 1e-6) {
    return {
      d,
      dUnit: distMatch[2],
      t,
      tUnit: timeMatch[2],
      mult,
      expected: clean(expectedAnswer) || `${d / t}`,
    };
  }
  return null;
}

export function buildCounterExampleAndContrast({
  diagnosis = null,
  evidence = null,
  evaluation = null,
  question = {},
  studentAnswer = "",
  userWork = "",
  expectedAnswer = "",
} = {}) {
  const brokenAt = diagnosis?.brokenAt || diagnosis?.specificError || "";
  const category = diagnosis?.category || "";
  const qText = clean(question?.q || question?.stem || "");
  const ans = clean(studentAnswer || evidence?.studentAnswer || "");
  const work = clean(userWork || evidence?.working || "");
  const expected = clean(expectedAnswer || question?.ans || "");

  // 1. Understanding Preservation from verified evidence
  const preserved = [];
  if (Array.isArray(evidence?.verified)) {
    for (const v of evidence.verified) {
      if (v?.meaning) preserved.push(String(v.meaning).trim());
    }
  }
  if (Array.isArray(evaluation?.sequenceAnalysis?.previousCorrectActions)) {
    for (const act of evaluation.sequenceAnalysis.previousCorrectActions) {
      if (act?.inputEvidence) {
        preserved.push(`Valid step ${act.sequenceNumber}: ${act.inputEvidence}`);
      }
    }
  }

  // 2. BODMAS / Order of Operations Counter-Example
  const bodmas = extractBodmasNumbers(qText, ans, work);
  if (
    bodmas ||
    /bodmas|order_of_operations|addition_before_multiplication/i.test(brokenAt)
  ) {
    if (bodmas) {
      preserved.push(`Arithmetic calculation ((${bodmas.a} + ${bodmas.b}) × ${bodmas.c} = ${bodmas.leftToRight})`);
      return {
        counterExample: {
          yourCalculation: `(${bodmas.a} + ${bodmas.b}) × ${bodmas.c} = ${bodmas.leftToRight}`,
          correctApplication: `${bodmas.a} + (${bodmas.b} × ${bodmas.c}) = ${bodmas.correctVal}`,
          contrastStatement:
            "Your working applies addition before multiplication. Multiplication takes priority over addition unless brackets change the order.",
          rule: "Multiplication is performed before addition unless brackets change the order.",
        },
        demonstratedUnderstanding: Array.from(new Set(preserved)),
      };
    }
  }

  // 3. Rate / Speed Operation Inversion Counter-Example (ported from Python MisconceptionDetector)
  const rate = extractRateNumbers(qText, ans, expected);
  if (rate || /rate_operation_inversion/i.test(brokenAt)) {
    if (rate) {
      preserved.push(`Arithmetic calculation (${rate.d} × ${rate.t} = ${rate.mult})`);
      return {
        counterExample: {
          yourCalculation: `${rate.d} × ${rate.t} = ${rate.mult}`,
          correctApplication: `${rate.d} ÷ ${rate.t} = ${rate.expected}`,
          contrastStatement: `Your working multiplies ${rate.d} ${rate.dUnit} by ${rate.t} ${rate.tUnit}. If you travel ${rate.d} ${rate.dUnit} in ${rate.t} ${rate.tUnit}, you cannot be traveling ${rate.mult} ${rate.dUnit} in a single unit of time — the entire trip was only ${rate.d} ${rate.dUnit}.`,
          rule: "Speed distributes total distance across total time: Speed = Distance ÷ Time.",
        },
        demonstratedUnderstanding: Array.from(new Set(preserved)),
      };
    }
  }

  // 4. Fraction Denominator Addition Counter-Example
  const fracMatch = `${qText}\n${work}`.match(/(\d+)\/(\d+)\s*\+\s*(\d+)\/(\d+)/);
  if (
    fracMatch &&
    (/fraction_add_denominators|added_numerators_and_denominators/i.test(brokenAt) ||
      ans === `${Number(fracMatch[1]) + Number(fracMatch[3])}/${Number(fracMatch[2]) + Number(fracMatch[4])}`)
  ) {
    const [, n1, d1, n2, d2] = fracMatch.map(Number);
    const badN = n1 + n2;
    const badD = d1 + d2;
    return {
      counterExample: {
        yourCalculation: `(${n1} + ${n2}) / (${d1} + ${d2}) = ${badN}/${badD}`,
        correctApplication: expected ? `${n1}/${d1} + ${n2}/${d2} = ${expected}` : "Use a common denominator before adding numerators.",
        contrastStatement: `Your working adds numerators and denominators separately, giving ${badN}/${badD} (${(badN / badD).toFixed(2)}), which is smaller than ${n1}/${d1} (${(n1 / d1).toFixed(2)}) alone. Adding a positive fraction must produce a larger value.`,
        rule: "Fractions must share a common denominator before their numerators are added.",
      },
      demonstratedUnderstanding: Array.from(
        new Set([...preserved, "Identified the numerators and denominators of both fractions"])
      ),
    };
  }

  // 5. Unit Mismatch Understanding Preservation (ported from Python RepairPlanner unit_alignment)
  if (
    brokenAt === "unit_mismatch" ||
    category === "MISSING_UNIT" ||
    (Array.isArray(evaluation?.missingRequirements) && evaluation.missingRequirements.includes("unit"))
  ) {
    preserved.push("Numerical calculation is consistent with the required value");
    return {
      counterExample: expected
        ? {
            yourCalculation: ans || "(missing unit)",
            correctApplication: expected,
            contrastStatement:
              "Your numerical value is on track, but the required unit is missing or does not match the question's unit.",
            rule: "Always check and include the required unit in your final answer.",
          }
        : null,
      demonstratedUnderstanding: Array.from(new Set(preserved)),
    };
  }

  return {
    counterExample: null,
    demonstratedUnderstanding: Array.from(new Set(preserved)),
  };
}
