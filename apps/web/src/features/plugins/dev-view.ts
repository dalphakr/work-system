import {
  pluginCommands,
  pluginOpenResult,
} from "@work-system/protocol/plugins";

// The sidecar binds the human session before running the first tool. Keep the
// local runtime handle and the server grant in the same open response.
export const devView = pluginOpenResult.extend({
  hostViewId: pluginCommands.bindDevView.output.shape.viewId,
  hostContext: pluginCommands.bindDevView.output.shape.hostContext,
});
