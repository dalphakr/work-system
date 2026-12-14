/// <reference types="vite/client" />
import after from "./samples/flow-after.svg?raw";
import before from "./samples/flow-before.svg?raw";

/** docs/assets/flow.svg before and after B added the Review step: an SVG that Media opens and Git diffs as text (07 CF-22). */
export const flowSvg = {
  path: "docs/assets/flow.svg",
  before: {
    contents: before,
    src: new URL("./samples/flow-before.svg", import.meta.url).href,
  },
  after: {
    contents: after,
    src: new URL("./samples/flow-after.svg", import.meta.url).href,
  },
};
