/**
 * Deterministic Subject Evaluator Registry (Phase 2)
 */

import { normalizeSubjectKey } from "./UniversalEvaluatorContract.js";

export class EvaluatorRegistry {
  constructor() {
    this.adapters = new Map();
  }

  register(subjectKey, adapter) {
    if (!adapter || typeof adapter.evaluate !== "function") {
      throw new Error("[EvaluatorRegistry] Adapter must implement evaluate(request)");
    }
    this.adapters.set(normalizeSubjectKey(subjectKey), adapter);
    return this;
  }

  get(subjectKey) {
    const key = normalizeSubjectKey(subjectKey);
    return this.adapters.get(key) || null;
  }

  has(subjectKey) {
    return this.adapters.has(normalizeSubjectKey(subjectKey));
  }

  listSubjects() {
    return [...this.adapters.keys()];
  }
}
