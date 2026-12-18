/**
 * Deterministic Mathematical Step Parser & Domain Evaluators (P1-1)
 *
 * Parses student working into structured steps:
 *   { index, raw, lhs, rhs, operation, domain, isValid, ruleViolated, explanation }
 *
 * Covers 5 core math domains deterministically offline:
 *   1. fractions
 *   2. integers_signs
 *   3. linear_equations
 *   4. algebraic_like_terms
 *   5. bodmas
 */

const EPSILON = 1e-6;

function approxEqual(a, b) {
  return Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= EPSILON;
}

/**
 * Tokenize and evaluate an arithmetic/algebraic expression with variable bindings.
 * Supports: numbers, decimals, +, -, *, ×, /, ÷, ^, parentheses, implicit multiplication (2x, 3(x+1)).
 */
function tokenizeExpr(expr) {
  const s = String(expr || "")
    .replace(/×/g, "*")
    .replace(/÷/g, "/")
    .replace(/−/g, "-")
    .trim();

  const tokens = [];
  let i = 0;
  while (i < s.length) {
    const ch = s[i];
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    if (/\d/.test(ch) || (ch === "." && /\d/.test(s[i + 1] || ""))) {
      let numStr = "";
      while (i < s.length && /[\d.]/.test(s[i])) {
        numStr += s[i];
        i += 1;
      }
      const val = Number(numStr);
      if (!Number.isFinite(val)) return null;
      tokens.push({ type: "num", value: val });
      continue;
    }
    if (/[a-zA-Z]/.test(ch)) {
      tokens.push({ type: "var", value: ch.toLowerCase() });
      i += 1;
      continue;
    }
    if ("+-*/^()".includes(ch)) {
      tokens.push({ type: "op", value: ch });
      i += 1;
      continue;
    }
    // Unknown symbol (units, words, etc.) -> not a pure math expr
    return null;
  }

  // Insert implicit multiplication: 2x -> 2 * x, 2( -> 2 * (, )x -> ) * x, )( -> ) * (
  const expanded = [];
  for (let k = 0; k < tokens.length; k += 1) {
    const cur = tokens[k];
    const prev = expanded[expanded.length - 1];
    if (prev) {
      const prevIsVal =
        prev.type === "num" ||
        prev.type === "var" ||
        (prev.type === "op" && prev.value === ")");
      const curIsVal =
        cur.type === "var" ||
        cur.type === "num" ||
        (cur.type === "op" && cur.value === "(");
      if (
        prevIsVal &&
        curIsVal &&
        !(prev.type === "num" && cur.type === "num")
      ) {
        expanded.push({ type: "op", value: "*" });
      }
    }
    expanded.push(cur);
  }
  return expanded;
}

export function evalMathExpr(expr, vars = {}) {
  const tokens = tokenizeExpr(expr);
  if (!tokens || tokens.length === 0) return null;

  let pos = 0;

  function peek() {
    return tokens[pos] || null;
  }
  function consume() {
    const t = tokens[pos];
    pos += 1;
    return t;
  }

  function parseAddSub() {
    let left = parseMulDiv();
    if (left === null) return null;
    while (peek() && peek().type === "op" && (peek().value === "+" || peek().value === "-")) {
      const op = consume().value;
      const right = parseMulDiv();
      if (right === null) return null;
      left = op === "+" ? left + right : left - right;
    }
    return left;
  }

  function parseMulDiv() {
    let left = parsePow();
    if (left === null) return null;
    while (peek() && peek().type === "op" && (peek().value === "*" || peek().value === "/")) {
      const op = consume().value;
      const right = parsePow();
      if (right === null) return null;
      if (op === "/") {
        if (Math.abs(right) < EPSILON) return null;
        left /= right;
      } else {
        left *= right;
      }
    }
    return left;
  }

  function parsePow() {
    const base = parseUnary();
    if (base === null) return null;
    if (peek() && peek().type === "op" && peek().value === "^") {
      consume();
      const exp = parsePow();
      if (exp === null) return null;
      return base ** exp;
    }
    return base;
  }

  function parseUnary() {
    if (peek() && peek().type === "op" && (peek().value === "+" || peek().value === "-")) {
      const op = consume().value;
      const val = parseUnary();
      if (val === null) return null;
      return op === "-" ? -val : val;
    }
    return parsePrimary();
  }

  function parsePrimary() {
    const t = peek();
    if (!t) return null;
    if (t.type === "num") {
      consume();
      return t.value;
    }
    if (t.type === "var") {
      consume();
      if (!(t.value in vars)) return null;
      return vars[t.value];
    }
    if (t.type === "op" && t.value === "(") {
      consume();
      const inside = parseAddSub();
      if (inside === null) return null;
      if (!peek() || peek().type !== "op" || peek().value !== ")") return null;
      consume();
      return inside;
    }
    return null;
  }

  const result = parseAddSub();
  if (result === null || pos !== tokens.length || !Number.isFinite(result)) {
    return null;
  }
  return result;
}

function extractVariables(expr) {
  const tokens = tokenizeExpr(expr);
  if (!tokens) return [];
  return [...new Set(tokens.filter((t) => t.type === "var").map((t) => t.value))];
}

function evalLeftToRightNoPrecedence(expr) {
  const tokens = tokenizeExpr(expr);
  if (!tokens || tokens.some((t) => t.type === "var" || (t.type === "op" && (t.value === "(" || t.value === ")")))) {
    return null;
  }
  // Collapse unary signs on numbers
  const flat = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const t = tokens[i];
    if (
      t.type === "op" &&
      (t.value === "-" || t.value === "+") &&
      (i === 0 || tokens[i - 1].type === "op") &&
      tokens[i + 1]?.type === "num"
    ) {
      flat.push({ type: "num", value: t.value === "-" ? -tokens[i + 1].value : tokens[i + 1].value });
      i += 1;
    } else {
      flat.push(t);
    }
  }
  if (flat.length < 3 || flat[0].type !== "num") return null;
  let acc = flat[0].value;
  for (let i = 1; i < flat.length; i += 2) {
    const op = flat[i];
    const rhs = flat[i + 1];
    if (!op || op.type !== "op" || !rhs || rhs.type !== "num") return null;
    if (op.value === "+") acc += rhs.value;
    else if (op.value === "-") acc -= rhs.value;
    else if (op.value === "*") acc *= rhs.value;
    else if (op.value === "/") {
      if (Math.abs(rhs.value) < EPSILON) return null;
      acc /= rhs.value;
    } else return null;
  }
  return acc;
}

function parseLinearEquation(lhs, rhs) {
  const vars = [...new Set([...extractVariables(lhs), ...extractVariables(rhs)])];
  if (vars.length !== 1) return null;
  const v = vars[0];
  const f0L = evalMathExpr(lhs, { [v]: 0 });
  const f0R = evalMathExpr(rhs, { [v]: 0 });
  const f1L = evalMathExpr(lhs, { [v]: 1 });
  const f1R = evalMathExpr(rhs, { [v]: 1 });
  const f2L = evalMathExpr(lhs, { [v]: 2 });
  const f2R = evalMathExpr(rhs, { [v]: 2 });
  if ([f0L, f0R, f1L, f1R, f2L, f2R].some((x) => x === null)) return null;

  const d0 = f0L - f0R;
  const d1 = f1L - f1R;
  const d2 = f2L - f2R;
  // Check linearity: d2 - d1 === d1 - d0
  if (!approxEqual(d2 - d1, d1 - d0)) return null;

  const coeff = d1 - d0;
  if (Math.abs(coeff) < EPSILON) return null;
  return {
    variable: v,
    solution: -d0 / coeff,
  };
}

function detectFractionAdditionFailure(lhs, rhsVal) {
  const m = String(lhs || "")
    .trim()
    .match(/^([+-]?\d+)\s*\/\s*([+-]?\d+)\s*([+-])\s*([+-]?\d+)\s*\/\s*([+-]?\d+)$/);
  if (!m) return null;
  const n1 = Number(m[1]);
  const d1 = Number(m[2]);
  const op = m[3];
  const n2 = Number(m[4]);
  const d2 = Number(m[5]);
  if (d1 === 0 || d2 === 0 || d1 + d2 === 0) return null;
  const naiveNum = op === "+" ? n1 + n2 : n1 - n2;
  const naiveDen = d1 + d2;
  if (approxEqual(rhsVal, naiveNum / naiveDen)) {
    return {
      ruleViolated: "added_numerators_and_denominators_independently",
      explanation: `Combined numerators (${n1} ${op} ${n2}) and denominators (${d1} + ${d2}) directly instead of finding a common denominator.`,
    };
  }
  return null;
}

function detectTranspositionSignFlip(prevLhs, prevRhs, curLhs, curRhs) {
  // Check if a constant term moved across '=' with the same sign instead of inverse sign
  const constMatch = String(prevLhs || "").match(/([+-]\s*\d+(?:\.\d+)?)\s*$/);
  if (!constMatch) return false;
  const term = constMatch[1].replace(/\s+/g, "");
  const sign = term[0];
  const num = term.slice(1);
  const curRhsClean = String(curRhs || "").replace(/\s+/g, "");
  return (
    !String(curLhs || "").includes(num) &&
    curRhsClean.includes(`${sign}${num}`)
  );
}

function detectOperation(lhs) {
  if (/([+-]?\d+\s*\/\s*[+-]?\d+)/.test(lhs)) return "fraction_operation";
  if (/[+\-*/×÷]/.test(lhs)) return "arithmetic_or_algebra";
  return "equivalence";
}

function splitWorkLines(userWork) {
  return String(userWork || "")
    .split(/[\n;]+/)
    .map((line) => line.replace(/^\s*(step\s*\d+\s*[:.)-]|\d+\s*[.)])\s*/i, "").trim())
    .filter(Boolean);
}

/**
 * Parse and deterministically evaluate student working steps.
 */
export function evaluateWorkingSteps(userWork, question = {}, userAnswer = "") {
  const work = String(userWork || "").trim();
  if (!work) {
    return {
      provided: false,
      steps: [],
      isWorkCorrect: null,
      firstInvalidStepIndex: -1,
      domain: null,
      ruleViolated: null,
    };
  }

  const qText = String(question?.q || question?.stem || "");
  const rawLines = splitWorkLines(work);
  const steps = [];

  // Extract anchor linear equation from question text if present (e.g. "Solve 2x + 3 = 11")
  let anchorLinearEq = null;
  const qEqMatch = qText.match(/([a-zA-Z0-9\s+\-*/×÷().^]+=[a-zA-Z0-9\s+\-*/×÷().^]+)/);
  if (qEqMatch) {
    const [qLhs, qRhs] = qEqMatch[1].split("=").map((s) => s.trim());
    anchorLinearEq = parseLinearEquation(qLhs, qRhs);
  }

  const isEquationSolvingTask = Boolean(anchorLinearEq) || /\bsolve\b/i.test(qText);
  let lastNumericResult = null;
  let prevEqStep = null;

  for (let i = 0; i < rawLines.length; i += 1) {
    const raw = rawLines[i];
    const eqParts = raw.split("=");

    if (eqParts.length < 2) {
      const exprVal = evalMathExpr(raw);
      if (exprVal !== null) {
        const prevVal = lastNumericResult;
        const isFirstExpr = prevVal === null;
        const isValid = isFirstExpr ? true : approxEqual(exprVal, prevVal);
        lastNumericResult = exprVal;
        steps.push({
          index: steps.length,
          raw,
          lhs: raw,
          rhs: null,
          operation: isFirstExpr ? "expression_setup" : "expression_reduction",
          domain: "arithmetic",
          isValid,
          ruleViolated: isValid ? null : "invalid_arithmetic_step",
          explanation: isValid
            ? null
            : `'${raw}' evaluates to ${exprVal}, which does not match the previous value ${prevVal}.`,
        });
      } else {
        steps.push({
          index: steps.length,
          raw,
          lhs: raw,
          rhs: null,
          operation: "statement",
          domain: "general",
          isValid: null,
          ruleViolated: null,
          explanation: null,
        });
      }
      continue;
    }

    // Handle chained equalities like "1/2 + 1/3 = 3/6 + 2/6 = 5/6"
    for (let p = 0; p < eqParts.length - 1; p += 1) {
      const lhs = eqParts[p].trim();
      const rhs = eqParts[p + 1].trim();
      const stepIndex = steps.length;
      const vars = [...new Set([...extractVariables(lhs), ...extractVariables(rhs)])];

      if (vars.length > 0) {
        const linearEq = isEquationSolvingTask ? parseLinearEquation(lhs, rhs) : null;

        if (linearEq) {
          if (!anchorLinearEq) {
            anchorLinearEq = linearEq;
          }

          const isValid = approxEqual(linearEq.solution, anchorLinearEq.solution);
          let ruleViolated = null;
          let explanation = null;

          if (!isValid) {
            if (prevEqStep && detectTranspositionSignFlip(prevEqStep.lhs, prevEqStep.rhs, lhs, rhs)) {
              ruleViolated = "transposition_sign_flip";
              explanation = "Moved a term across '=' without reversing its sign.";
            } else if (/^[a-zA-Z]$/.test(lhs.replace(/\s+/g, "")) && prevEqStep) {
              ruleViolated = "final_division_arithmetic_slip";
              explanation = `Dividing both sides in '${prevEqStep.raw}' does not yield '${raw}'.`;
            } else {
              ruleViolated = "equation_equivalence_broken";
              explanation = `Equation '${raw}' does not preserve the solution of '${anchorLinearEq.variable} = ${anchorLinearEq.solution}'.`;
            }
          }

          steps.push({
            index: stepIndex,
            raw: eqParts.length === 2 ? raw : `${lhs} = ${rhs}`,
            lhs,
            rhs,
            operation: "linear_equation_step",
            domain: "linear_equations",
            isValid,
            ruleViolated,
            explanation,
          });
          prevEqStep = { lhs, rhs, raw };
          lastNumericResult = linearEq.solution;
          continue;
        }

        // Algebraic simplification / identity check at two test points
        const testPts = [
          { [vars[0]]: 2, ...(vars[1] ? { [vars[1]]: 3 } : {}) },
          { [vars[0]]: 5, ...(vars[1] ? { [vars[1]]: 7 } : {}) },
        ];
        const evals = testPts.map((pt) => [evalMathExpr(lhs, pt), evalMathExpr(rhs, pt)]);
        if (evals.every(([l, r]) => l !== null && r !== null)) {
          const isValid = evals.every(([l, r]) => approxEqual(l, r));
          let ruleViolated = null;
          let explanation = null;
          if (!isValid) {
            const lhsHasConstantAndVar =
              /[a-zA-Z]/.test(lhs) && /(?:^|[+-])\s*\d+(?:\s|$)/.test(lhs);
            ruleViolated =
              vars.length > 1 || lhsHasConstantAndVar
                ? "unlike_terms_combined"
                : "like_terms_coefficient_error";
            explanation =
              ruleViolated === "unlike_terms_combined"
                ? `Cannot combine unlike terms in '${lhs} = ${rhs}'.`
                : `Coefficient arithmetic in '${lhs} = ${rhs}' is incorrect.`;
          }
          steps.push({
            index: stepIndex,
            raw: eqParts.length === 2 ? raw : `${lhs} = ${rhs}`,
            lhs,
            rhs,
            operation: "algebraic_simplification",
            domain: "algebraic_like_terms",
            isValid,
            ruleViolated,
            explanation,
          });
          continue;
        }
      }

      // Pure numeric / fraction / integer / BODMAS evaluation
      const lhsVal = evalMathExpr(lhs);
      const rhsVal = evalMathExpr(rhs);

      if (lhsVal !== null && rhsVal !== null) {
        const isValid = approxEqual(lhsVal, rhsVal);
        lastNumericResult = rhsVal;

        let domain = "arithmetic";
        let ruleViolated = null;
        let explanation = null;

        const hasFractions = /\d+\s*\/\s*\d+/.test(lhs) || /\d+\s*\/\s*\d+/.test(rhs);
        const hasSignedLeading = /^\s*-\s*\d+/.test(lhs) || /-\s*\(\s*-|\+\s*-|-\s*-/.test(lhs);
        const hasMixedPrecedence = /[+-]/.test(lhs.slice(1)) && /[*×/÷]/.test(lhs);

        if (hasFractions) domain = "fractions";
        else if (hasMixedPrecedence) domain = "bodmas";
        else if (hasSignedLeading) domain = "integers_signs";

        if (!isValid) {
          const fracFailure = hasFractions ? detectFractionAdditionFailure(lhs, rhsVal) : null;
          if (fracFailure) {
            domain = "fractions";
            ruleViolated = fracFailure.ruleViolated;
            explanation = fracFailure.explanation;
          } else if (hasMixedPrecedence && approxEqual(evalLeftToRightNoPrecedence(lhs), rhsVal)) {
            domain = "bodmas";
            ruleViolated = "order_of_operations_violation";
            explanation = `Evaluated '${lhs}' left-to-right (${rhsVal}) instead of following BODMAS (${lhsVal}).`;
          } else if (domain === "integers_signs") {
            ruleViolated = "signed_integer_arithmetic_error";
            explanation = `Signed integer calculation '${lhs} = ${rhs}' is incorrect (expected ${lhsVal}).`;
          } else if (domain === "fractions") {
            ruleViolated = "fraction_arithmetic_error";
            explanation = `Fraction calculation '${lhs} = ${rhs}' is incorrect.`;
          } else {
            ruleViolated = "invalid_arithmetic_step";
            explanation = `'${lhs}' evaluates to ${lhsVal}, not ${rhsVal}.`;
          }
        }

        steps.push({
          index: stepIndex,
          raw: eqParts.length === 2 ? raw : `${lhs} = ${rhs}`,
          lhs,
          rhs,
          operation: detectOperation(lhs),
          domain,
          isValid,
          ruleViolated,
          explanation,
        });
        continue;
      }

      steps.push({
        index: stepIndex,
        raw: eqParts.length === 2 ? raw : `${lhs} = ${rhs}`,
        lhs,
        rhs,
        operation: detectOperation(lhs),
        domain: "general",
        isValid: null,
        ruleViolated: null,
        explanation: null,
      });
    }
  }

  // Check working-to-final-answer contradiction if final answer is numeric
  const ansNumeric = evalMathExpr(userAnswer);
  if (
    lastNumericResult !== null &&
    ansNumeric !== null &&
    !approxEqual(lastNumericResult, ansNumeric)
  ) {
    steps.push({
      index: steps.length,
      raw: `Final answer: ${userAnswer}`,
      lhs: String(lastNumericResult),
      rhs: String(ansNumeric),
      operation: "final_answer_consistency",
      domain: steps[steps.length - 1]?.domain || "arithmetic",
      isValid: false,
      ruleViolated: "working_answer_mismatch",
      explanation: `Working resulted in ${lastNumericResult}, which contradicts final answer ${userAnswer}.`,
    });
  }

  const firstInvalidStepIndex = steps.findIndex((s) => s.isValid === false);
  const hasEvaluatedStep = steps.some((s) => s.isValid !== null);
  const isWorkCorrect =
    firstInvalidStepIndex !== -1 ? false : hasEvaluatedStep ? true : null;

  const firstBad = firstInvalidStepIndex !== -1 ? steps[firstInvalidStepIndex] : null;

  return {
    provided: true,
    steps,
    isWorkCorrect,
    firstInvalidStepIndex,
    domain: firstBad?.domain || steps.find((s) => s.domain !== "general")?.domain || null,
    ruleViolated: firstBad?.ruleViolated || null,
  };
}
