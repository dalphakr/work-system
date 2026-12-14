import { useQuery, useQueryClient } from "@tanstack/react-query";
import { serverCodexCommands as server } from "@work-system/protocol/server-codex";
import { Dialog } from "@work-system/ui/components/ui/dialog";
import {
  SignInAgainDialogContent,
  type SignInAgainState,
} from "@work-system/ui/patterns/ai-model/add-model-form";
import { useEffect, useRef, useState } from "react";
import { copyText } from "../../clipboard";
import type { ScreenProps } from "../../feature";
import { useFrameToastManager } from "../../frame-toast";
import { accountKey, isErrorCode } from "./api";
import type { WorkspaceModel } from "./model-form";
import { openVerificationLink } from "./verification-link";

type Status = ReturnType<typeof server.status.output.parse>;
type Props = Pick<ScreenProps, "command" | "session"> & {
  model: WorkspaceModel;
  workspaceDefaultId?: string;
  onClose: () => void;
};

export function ServerRelogin({
  command,
  session,
  model,
  workspaceDefaultId,
  onClose,
}: Props) {
  const aiModelId = model.id;
  // Match the model shown on the card, including a workspace default override.
  const target =
    model.models.find((option) => option.modelId === workspaceDefaultId) ??
    model.models[0];
  const client = useQueryClient();
  const notifications = useFrameToastManager();
  const [original] = useState(() =>
    model.models.filter((option) => option.enabled),
  );
  const [acceptedRisk, setAcceptedRisk] = useState(false);
  const [started, setStarted] = useState(false);
  const [loginId, setLoginId] = useState<string>();
  const [startError, setStartError] = useState("");
  const [notice, setNotice] = useState("");
  const start = useRef<Promise<Status> | null>(null);
  const closing = useRef(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!started) return;
    let active = true;
    // The dialog opens on an explicit action and starts after risk consent (04 12-22).
    // Reuse the start across effect remounts.
    start.current ??= command(server.startServerLogin, {
      aiModelId,
      acceptedRisk: true,
    });
    void start.current
      .then((result) => {
        if (!active || closing.current) return;
        if (result.aiModelId !== aiModelId || !result.loginId)
          throw new Error("The server did not return this sign-in attempt.");
        setLoginId(result.loginId);
      })
      .catch((error: Error) => {
        if (active) setStartError(error.message);
      });
    return () => {
      active = false;
    };
  }, [aiModelId, command, attempt, started]);
  const key = [...accountKey(session), "server-codex", aiModelId, loginId];
  const receipt = useQuery({
    queryKey: [...key, "receipt"],
    enabled: !!loginId,
    queryFn: ({ signal }) =>
      command(server.status, { aiModelId, loginId }, signal),
    retry: false,
    refetchInterval: (query) =>
      query.state.data?.state === "pending" && !query.state.error
        ? 2000
        : false,
  });
  const status = receipt.data;
  const matches =
    !!loginId && status?.aiModelId === aiModelId && status.loginId === loginId;
  const applied =
    matches && status.state === "signed_in" && status.applied === true;
  const catalog = useQuery({
    queryKey: [...key, "catalog"],
    enabled: applied,
    queryFn: ({ signal }) =>
      command(server.listModels, { aiModelId, loginId }, signal),
    retry: false,
  });
  const { workspace, member } = session;
  useEffect(() => {
    if (applied) {
      void client.invalidateQueries({
        queryKey: ["account", workspace.id, member.id, "models"],
      });
      void client.invalidateQueries({
        queryKey: [
          "account",
          workspace.id,
          member.id,
          "server-codex",
          aiModelId,
          "status",
        ],
      });
    }
  }, [applied, client, workspace.id, member.id, aiModelId]);
  let connection: SignInAgainState = started
    ? { state: "connecting", retrying: attempt > 0 }
    : { state: "consent" };
  if (!started) {
    connection = { state: "consent" };
  } else if (
    (receipt.error && receipt.isFetching) ||
    (catalog.error && catalog.isFetching)
  ) {
    connection = { state: "connecting", retrying: true };
  } else if (startError || receipt.error || catalog.error) {
    connection = {
      state: "failed",
      message: isErrorCode(receipt.error, "not_found")
        ? (client.getQueryData<string>([
            ...accountKey(session),
            "server-login-error",
            loginId,
          ]) ?? "This sign-in ended. Try again.")
        : startError ||
          receipt.error?.message ||
          catalog.error?.message ||
          "Sign-in failed.",
    };
  } else if (applied && catalog.data) {
    const ids = new Set(catalog.data.models.map((m) => m.id));
    connection = {
      state: "done",
      account: {
        email: status.accountEmail ?? "a ChatGPT account",
        plan: status.plan ?? undefined,
      },
      previousEmail:
        status.accountEmail &&
        status.previousAccountEmail !== status.accountEmail
          ? (status.previousAccountEmail ?? undefined)
          : undefined,
      removedModels: original
        .filter((m) => !ids.has(m.modelId))
        .map((m) => m.alias),
    };
  } else if (matches && status.state === "pending") {
    connection = {
      state: "device_code",
      url: status.verificationUrl ?? undefined,
      code: status.userCode ?? undefined,
    };
  } else if (status && !applied) {
    connection = {
      state: "failed",
      message: "This sign-in could not be confirmed. Try again.",
    };
  }
  function retry() {
    setNotice("");
    if (catalog.error && applied) {
      void catalog.refetch();
      return;
    }
    if (loginId && receipt.error && !isErrorCode(receipt.error, "not_found")) {
      void receipt.refetch();
      return;
    }
    start.current = null;
    setLoginId(undefined);
    setStartError("");
    setAttempt((n) => n + 1);
  }
  async function cancel() {
    if (closing.current) return;
    closing.current = true;
    try {
      const started = await start.current?.catch(() => undefined);
      if (!applied && started?.loginId && started.aiModelId === aiModelId) {
        await command(server.cancelServerLogin, { loginId: started.loginId });
      }
      onClose();
    } catch (error) {
      if (isErrorCode(error, "not_found")) onClose();
      else
        setNotice(
          error instanceof Error ? error.message : "Couldn't cancel sign-in.",
        );
    } finally {
      closing.current = false;
    }
  }
  return (
    <div
      className="contents"
      onClickCapture={(e) =>
        openVerificationLink(e, status?.verificationUrl ?? undefined, setNotice)
      }
    >
      <Dialog
        open
        onOpenChange={(open) => {
          if (!open) void cancel();
        }}
      >
        <SignInAgainDialogContent
          connection={connection}
          target={{
            alias: target?.alias,
            modelId: target?.modelId ?? model.defaultModelId,
          }}
          acceptedRisk={acceptedRisk}
          onAcceptedRiskChange={setAcceptedRisk}
          onConnect={() => {
            if (acceptedRisk) setStarted(true);
          }}
          onRetry={retry}
          onCancel={() => void cancel()}
          onDone={onClose}
          onCopy={(text) =>
            void copyText(text)
              .then(() =>
                notifications?.add({ title: "Code copied", type: "success" }),
              )
              .catch(() => setNotice("Select and copy the code."))
          }
        />
      </Dialog>
      {notice && <p role="alert">{notice}</p>}
    </div>
  );
}
