import {
  DECISION_ADDED,
  DECISION_UPDATED,
  type ProjectDecision,
  projectDecisions,
} from "@wordhub/contracts";
import type { WordHubStore } from "@wordhub/store";

/** 项目当前的全部决定，含已撤回的，按编号先后排列。 */
export const readDecisions = (
  store: WordHubStore,
  projectId: string,
): ProjectDecision[] =>
  projectDecisions(
    store.listEventsOfTypes(projectId, [DECISION_ADDED, DECISION_UPDATED]),
  );
