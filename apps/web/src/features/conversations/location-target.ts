import type { ThreadLocationTarget } from "@work-system/protocol/conversations";
import type { ScreenLocation } from "../../feature.ts";
import {
  databaseCommentsLocation,
  metricViewCommentsLocation,
  schemaCommentsLocation,
  tableCommentsLocation,
} from "../structured-data/location.ts";

/**
 * 05 SR-07, 8.14, 8.17: maps a file or data comment channel target to its
 * dedicated comments screen location, falling back to a regular channel.
 */
export function screenLocationForTarget(
  channelId: string,
  locationLabel: string,
  target: ThreadLocationTarget | null | undefined,
): ScreenLocation {
  if (!target) return { kind: "channel", id: channelId, title: locationLabel };
  switch (target.kind) {
    case "file":
      return {
        kind: "fileComments",
        id: JSON.stringify({
          projectId: target.projectId,
          path: target.path,
        }),
        title: "Comments",
      };
    case "rdb":
      return databaseCommentsLocation(target.databaseSlug);
    case "schema":
      return schemaCommentsLocation(target.databaseSlug, target.schema);
    case "table":
      return tableCommentsLocation(
        target.databaseSlug,
        target.schema,
        target.table,
      );
    case "metric_view":
      return metricViewCommentsLocation(target.databaseSlug, target.metricView);
  }
}
