import { useLayoutEffect, useRef } from "react";
import { messageOf } from "./api";
import {
  type ContextAction,
  type SummaryPart,
  summaryResetCopy,
} from "./context-summary";
import { appleUI, isForeground, native, observe, randomId } from "./native";
import { Confirm } from "./ui";
import { useApp } from "./workspace";

type Revision = {
  editedBy: string | null;
  updatedAt: string;
  summary: string;
};

export function useContextReset(
  part: SummaryPart,
  revision: Revision | null | undefined,
  run: (action: ContextAction) => Promise<boolean>,
) {
  const { api, me, entryId, show, close, toast } = useApp();
  const memberId = me.member.id;
  const active = useRef<(() => void) | null>(null);
  const { editedBy, updatedAt, summary } = revision ?? {};

  // A background read may return an identical object. Bind consent to the
  // displayed revision and access, not to unrelated workspace redraws.
  useLayoutEffect(() => {
    const retire = () => active.current?.();
    const visibility = () => {
      if (!isForeground()) retire();
    };
    const signal = api.lifetime.signal;
    signal.addEventListener("abort", retire);
    document.addEventListener("visibilitychange", visibility);
    return () => {
      signal.removeEventListener("abort", retire);
      document.removeEventListener("visibilitychange", visibility);
      retire();
    };
  }, [api, entryId, memberId, part, editedBy, updatedAt, summary]);

  return () => {
    if (
      active.current ||
      !editedBy ||
      !updatedAt ||
      api.lifetime.signal.aborted ||
      !isForeground()
    )
      return;
    const token = randomId();
    const own = memberId === editedBy;
    function settle(accepted: boolean, dismiss: boolean) {
      if (active.current !== cancel) return;
      active.current = null;
      stop();
      if (dismiss) {
        if (appleUI)
          void native("dismissContextReset", { token }).catch(() => {});
        else close();
      }
      if (
        accepted &&
        editedBy &&
        updatedAt &&
        isForeground() &&
        !api.lifetime.signal.aborted
      )
        void run({ kind: "reset", updatedAt, editedBy });
    }
    const cancel = () => settle(false, true);
    active.current = cancel;
    const stop = observe((event) => {
      if (event.event === "pause") return cancel();
      if (!appleUI || event.event !== "control" || event.token !== token)
        return;
      if (event.key === "resetContext" || event.key === "cancelContextReset")
        settle(event.key === "resetContext", false);
    });

    if (appleUI) {
      // Only presentation is a bridge request. The decision has no timeout.
      void native("confirmContextReset", { token, part, own }).catch(
        (error) => {
          if (active.current !== cancel) return;
          cancel();
          toast(messageOf(error));
        },
      );
      return;
    }

    const { title, description } = summaryResetCopy(part, own);
    show(
      title,
      <div
        className="ctx-reset-confirm"
        ref={(node) => {
          // Cancel, Back and backdrop taps remove the dialog via the shell.
          if (!node) settle(false, false);
        }}
      >
        <Confirm
          action="Reset"
          danger
          description={description}
          onAccept={() => settle(true, true)}
        />
      </div>,
      { dialog: true },
    );
  };
}
