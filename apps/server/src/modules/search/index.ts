import { searchCommands } from "@work-system/protocol/search";
import type { Registry } from "../../registry.ts";
import { findChannels, findMembers } from "./channels.ts";
import { findThreads } from "./threads.ts";

export function register(registry: Registry) {
  registry.register(searchCommands.threads, findThreads);
  registry.register(searchCommands.channels, findChannels);
  registry.register(searchCommands.members, findMembers);
}
