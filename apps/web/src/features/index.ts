import { feature as account } from "./account/index.js";
import { feature as conversations } from "./conversations/index.js";
import { feature as local } from "./local/index.js";
import { feature as plugins } from "./plugins/index.js";
import { feature as projects } from "./projects/index.js";
import { feature as search } from "./search/index.js";

import { feature as structuredData } from "./structured-data/index.js";

export const featureModules = [
  account,
  conversations,
  local,
  plugins,
  projects,
  search,
  structuredData,
];
