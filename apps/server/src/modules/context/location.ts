import type { DataContextLocation } from "@work-system/protocol/context";
import { isDataChannel } from "@work-system/protocol/data-channels";
import type { CommandContext } from "../../registry.ts";
import type { Channel } from "../conversations/access.ts";
import { storedTableChannelAddress } from "../structured-data/channel-hierarchy.ts";
import { readableChannelRdb } from "../structured-data/data-channel-access.ts";

export async function dataChannelLocation(
  ctx: CommandContext,
  channel: Channel,
): Promise<DataContextLocation | undefined> {
  if (!isDataChannel(channel.type)) return;
  const rdb = await readableChannelRdb(ctx, channel);
  if (!rdb) return;
  const base = {
    channelId: channel.id,
    rdbId: rdb.summary.id,
    rdbName: rdb.summary.display_name,
  };
  switch (channel.type) {
    case "rdb":
      return { ...base, type: channel.type };
    case "schema":
      return { ...base, type: channel.type, schema: channel.name };
    case "metric_view":
      return { ...base, type: channel.type, metricView: channel.name };
    case "table": {
      const address = await storedTableChannelAddress(ctx, channel.id);
      if (address)
        return {
          ...base,
          type: channel.type,
          schema: address.schema,
          table: address.table,
        };
    }
  }
}
