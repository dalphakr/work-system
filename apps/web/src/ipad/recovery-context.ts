import { createContext } from "react";
import type { RegistrationIdentity } from "../registered-workspaces";

export type EntryPhase = "opening" | "ready" | "account" | "failed";

export const TabletRecovery = createContext<{
  report(phase: EntryPhase): void;
  hidden: boolean;
  chooseServer(): void;
  email?: string;
  resuming: boolean;
  onRegistrationAction(
    row: RegistrationIdentity,
    action: "switch" | "update-address" | "remove",
  ): void;
} | null>(null);
