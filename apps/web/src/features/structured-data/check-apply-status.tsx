import { useQueryClient } from "@tanstack/react-query";
import { getApplyReceipt } from "@work-system/protocol/data-apply";
import { Button } from "@work-system/ui/components/ui/button";
import { useRef, useState } from "react";
import { failureReason } from "../../action-failure";
import type { ScreenProps } from "../../feature";
import { useFrameToastManager } from "../../frame-toast";
import { historyAccessChanged } from "../../history-access";
import { LocalCommandError, localCommand } from "../local/client";
import { projectKey } from "../projects/data";
import { finishApplyVersions } from "./apply-conflicts";
import { deviceScope } from "./device-edits";

export function CheckApplyStatus({
  p,
  rdb,
  requests,
}: {
  p: ScreenProps;
  rdb: string;
  requests: readonly { requestId: string }[];
}) {
  const client = useQueryClient(),
    toast = useFrameToastManager();
  const checking = useRef(false);
  const [busy, setBusy] = useState(false);
  async function check() {
    if (checking.current || !requests.length) return;
    checking.current = true;
    setBusy(true);
    const scope = deviceScope(p.session, rdb, "original");
    let waiting = false;
    const reasons = new Set<string>();
    try {
      for (const { requestId } of requests) {
        const { receipt } = getApplyReceipt.output.parse(
          await localCommand("local.data.getApplyReceipt", {
            ...scope,
            requestId,
          }),
        );
        if (!receipt) {
          waiting = true;
          continue;
        }
        if (receipt.requestId !== requestId)
          throw new Error("Couldn't verify this apply request.");
        finishApplyVersions(
          p.session,
          rdb,
          requestId,
          receipt.state === "conflicts" ? receipt.conflicts : [],
        );
        if (receipt.state === "conflicts")
          for (const conflict of receipt.conflicts)
            reasons.add(conflict.reason);
      }
      if (reasons.size)
        toast?.add({
          title: "Conflicts with original data",
          description: [...reasons].join(", "),
          type: "error",
        });
      else
        toast?.add({
          title: waiting
            ? "Still waiting for an apply receipt."
            : "Apply status confirmed.",
        });
    } catch (error) {
      if (
        error instanceof LocalCommandError &&
        ["forbidden", "not_found", "wrong_account", "unauthorized"].includes(
          error.code,
        )
      ) {
        window.dispatchEvent(new Event(historyAccessChanged));
      } else
        toast?.add({
          title: "Couldn't check apply status.",
          description: failureReason(error),
          type: "error",
        });
    } finally {
      await Promise.all([
        client.invalidateQueries({ queryKey: projectKey(p) }),
        ...["table-rows", "table-history"].map((kind) =>
          client.invalidateQueries({
            queryKey: [kind, p.session.workspace.id, p.session.member.id],
          }),
        ),
      ]);
      checking.current = false;
      setBusy(false);
    }
  }
  return (
    <Button
      size="lg"
      variant="outline"
      disabled={busy}
      onClick={() => void check()}
    >
      Check apply status
    </Button>
  );
}
