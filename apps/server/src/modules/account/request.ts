import { AsyncLocalStorage } from "node:async_hooks";
import type { RequestState } from "./auth.js";
export type CreatedInvitation = {
  id: string;
  email: string;
  link: string | null;
};
export const requests = new AsyncLocalStorage<
  RequestState & {
    sessionId: string;
    createdInvitationId?: string;
    createdInvitation?: CreatedInvitation;
  }
>();
export function currentRequest() {
  const state = requests.getStore();
  if (!state) throw new Error("Missing authenticated request");
  return state;
}
