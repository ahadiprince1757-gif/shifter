/**
 * Domain Evaluation Entry Point (Phase 2)
 */

import { EvaluatorRegistry } from "./EvaluatorRegistry.js";
import { UniversalEvaluationCoordinator } from "./UniversalEvaluationCoordinator.js";
import { MathEvaluatorAdapter } from "./adapters/MathEvaluatorAdapter.js";
import { ChemistryEvaluatorAdapter } from "./adapters/ChemistryEvaluatorAdapter.js";
import { PhysicsEvaluatorAdapter } from "./adapters/PhysicsEvaluatorAdapter.js";
import { EnglishEvaluatorAdapter } from "./adapters/EnglishEvaluatorAdapter.js";
import { BiologyEvaluatorAdapter } from "./adapters/BiologyEvaluatorAdapter.js";

const mathAdapter = new MathEvaluatorAdapter();

export const evaluatorRegistry = new EvaluatorRegistry()
  .register("mathematics", mathAdapter)
  .register("chemistry", new ChemistryEvaluatorAdapter())
  .register("physics", new PhysicsEvaluatorAdapter())
  .register("english", new EnglishEvaluatorAdapter())
  .register("biology", new BiologyEvaluatorAdapter())
  .register("general", mathAdapter);

export const universalEvaluationCoordinator = new UniversalEvaluationCoordinator(evaluatorRegistry);

export {
  EvaluatorRegistry,
  UniversalEvaluationCoordinator,
  MathEvaluatorAdapter,
  ChemistryEvaluatorAdapter,
  PhysicsEvaluatorAdapter,
  EnglishEvaluatorAdapter,
  BiologyEvaluatorAdapter,
};
