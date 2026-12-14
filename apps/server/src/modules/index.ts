import { register as agentRuns } from "./agent-runs/index.ts";
import { register as cache } from "./cache/index.ts";
import { register as context } from "./context/index.js";
import { register as fileComments } from "./file-comments/index.js";
import { register as plugins } from "./plugins/index.js";
import { register as search } from "./search/index.js";

import { registerDataHistory } from "./structured-data/history.ts";
import { registerRdbMembership } from "./structured-data/membership.ts";

export const featureModules = [
  agentRuns,
  cache,
  context,
  fileComments,
  plugins,
  search,
  registerRdbMembership,
  registerDataHistory,
];
