import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { accountCommands } from "@work-system/protocol/account";
import { githubCommands } from "@work-system/protocol/projects";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@work-system/ui/components/ui/alert-dialog";
import { ServerSettings as ServerSettingsScreen } from "@work-system/ui/screens/settings/server-settings";
import { useEffect, useState } from "react";
import { failureReason, failureText } from "../../action-failure";
import { CommandError } from "../../api";
import { copyText } from "../../clipboard";
import type { ScreenProps } from "../../feature";
import { serverInfoQuery } from "../../web-release";
import { projectKey } from "../projects/data";
import { accountKey } from "./api";
import { ReadFailure, retryingRead } from "./fields";

declare global {
  interface Window {
    /** The integrated app's own server controls. Present only in the desktop app (02 A-60). */
    workSystemServer?: {
      available(): Promise<boolean>;
      restart(): Promise<void>;
      openLog(): Promise<void>;
    };
  }
}

/** Settings › Workspace › Server on the Mac that runs the integrated server (02 A-60~A-62). */
export function ServerSettings(p: Pick<ScreenProps, "session" | "command">) {
  const client = useQueryClient();
  const key = [...accountKey(p.session), "server-network"];
  const query = useQuery({
    queryKey: key,
    queryFn: ({ signal }) =>
      p.command(accountCommands.getNetworkSettings, {}, signal),
    retry: false,
  });
  const [draft, setDraft] = useState<string>();
  const [checked, setChecked] = useState<{
    address: string | null;
    previous: string | null;
  }>();
  const [confirmLanOff, setConfirmLanOff] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [confirmRestart, setConfirmRestart] = useState(false);
  const controls = useQuery({
    queryKey: ["integrated-server-controls"],
    queryFn: async () => (await window.workSystemServer?.available()) ?? false,
    retry: false,
    staleTime: Number.POSITIVE_INFINITY,
  });
  const restart = useMutation({
    mutationFn: async () => window.workSystemServer?.restart(),
    onSuccess: () => void query.refetch(),
  });
  const openLog = useMutation({
    mutationFn: async () => window.workSystemServer?.openLog(),
  });
  const copy = useMutation({
    mutationFn: (address: string) => copyText(address),
  });
  const copied = copy.isSuccess ? copy.variables : undefined;
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => copy.reset(), 2000);
    return () => clearTimeout(timer);
  }, [copied, copy]);
  const lan = useMutation({
    mutationFn: (enabled: boolean) =>
      p.command(accountCommands.setLanAccess, { enabled }),
    onSuccess: async (result) => {
      client.setQueryData(key, result);
      await client.invalidateQueries({
        queryKey: serverInfoQuery().queryKey,
      });
    },
  });
  const edit = useMutation({
    mutationFn: (input: { address: string | null; mode: "check" | "apply" }) =>
      p.command(accountCommands.setPublicAddress, input),
    onSuccess: async (result, input) => {
      if (input.mode === "check") {
        setChecked({
          address: input.address,
          previous: query.data?.publicAddress ?? null,
        });
        return;
      }
      client.setQueryData(key, result);
      setDraft(undefined);
      setChecked(undefined);
      await Promise.all([
        client.invalidateQueries({ queryKey: serverInfoQuery().queryKey }),
        client.invalidateQueries({
          queryKey: [...projectKey(p), githubCommands.status.name],
        }),
      ]);
    },
    onError: (error) => {
      setChecked(undefined);
      if (error instanceof CommandError && [403, 404].includes(error.status))
        void query.refetch();
    },
  });
  if (query.isError || retryingRead(query))
    return <ReadFailure query={query} />;
  if (!query.data) return <p role="status">Loading settings…</p>;
  const settings = query.data;
  const value = draft ?? settings.publicAddress ?? "";
  const address = value.trim() || null;
  const isOrigin = address === null || validPublicOrigin(address);
  const verified =
    checked?.address === address && checked.previous === settings.publicAddress;
  const lanAllowed = settings.lanAccess !== false;
  const lanAddresses =
    lanAllowed && settings.lanEnabled
      ? [
          ...new Set(
            [settings.lanNameOrigin, ...settings.lanIpOrigins].filter(
              (origin): origin is string => !!origin,
            ),
          ),
        ]
      : [];
  // The address new links use after the public address is cleared (02 A-62).
  const localOrigin = lanAddresses[0] ?? null;
  const addressError = !isOrigin
    ? "Enter an HTTPS address with a host and optional port."
    : edit.isError
      ? edit.variables?.mode === "check"
        ? // The server's refusal already reads "Couldn't verify this workspace. …".
          (failureReason(edit.error) ?? "Couldn't test the connection.")
        : edit.variables?.address === null
          ? failureText("Couldn't clear the public address.", edit.error)
          : failureText("Couldn't save the public address.", edit.error)
      : undefined;
  return (
    <section aria-label="Server settings">
      <ServerSettingsScreen
        status={settings.status}
        onRestart={controls.data ? () => setConfirmRestart(true) : undefined}
        restarting={restart.isPending}
        failure={
          restart.isError
            ? {
                message: [
                  nativeFailure("Couldn't restart the server.", restart.error),
                  openLog.isError
                    ? nativeFailure(
                        "Couldn't open the server log.",
                        openLog.error,
                      )
                    : "",
                ]
                  .filter(Boolean)
                  .join(" "),
                onTryAgain: () => restart.mutate(),
                onViewLog: openLog.isPending
                  ? undefined
                  : () => openLog.mutate(),
              }
            : undefined
        }
        localNetwork={{
          allowed: lanAllowed,
          // A server without the switch only reports the value (02 A-61).
          onAllowedChange:
            settings.lanAccess === undefined || lan.isPending
              ? undefined
              : (allowed) =>
                  allowed ? lan.mutate(true) : setConfirmLanOff(true),
          addresses: lanAddresses,
          onRetry: () => void query.refetch(),
          retrying: query.isFetching,
          error: lan.isError
            ? failureText(
                settings.lanAccess
                  ? "Couldn't turn off local network access."
                  : "Couldn't turn on local network access.",
                lan.error,
              )
            : undefined,
        }}
        publicAddress={{
          saved: settings.publicAddress,
          draft: value,
          onDraftChange: (next) => {
            setDraft(next);
            setChecked(undefined);
            edit.reset();
          },
          error: addressError,
          tested: verified,
          testing: edit.isPending && edit.variables?.mode === "check",
          saving: edit.isPending && edit.variables?.mode === "apply",
          onTest: () => {
            if (address && isOrigin) edit.mutate({ address, mode: "check" });
          },
          onSave: () => edit.mutate({ address, mode: "apply" }),
          onClear: () => setConfirmClear(true),
        }}
        shareAddress={settings.shareOrigin ?? null}
        onCopy={(next) => copy.mutate(next)}
        copied={copied}
        copyFailed={copy.isError ? copy.variables : undefined}
      />
      <AlertDialog open={confirmRestart} onOpenChange={setConfirmRestart}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Restart the server?</AlertDialogTitle>
            <AlertDialogDescription>
              Everyone connected, including teammates on your local network, is
              disconnected until the server starts again.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                setConfirmRestart(false);
                openLog.reset();
                restart.mutate();
              }}
            >
              Restart server
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <AlertDialog open={confirmLanOff} onOpenChange={setConfirmLanOff}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Turn off local network access?</AlertDialogTitle>
            <AlertDialogDescription>
              Teammates on your local network are disconnected and can't connect
              until you turn it back on. This Mac keeps working.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                setConfirmLanOff(false);
                lan.mutate(false);
              }}
            >
              Turn off
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <AlertDialog open={confirmClear} onOpenChange={setConfirmClear}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Clear the public address?</AlertDialogTitle>
            <AlertDialogDescription>
              {localOrigin
                ? `New invites, password resets and Copy link use ${localOrigin}, so only teammates on your local network can open them.`
                : "New invites, password resets and Copy link have no address until you connect to a local network or set a public address."}{" "}
              Links you already shared with {settings.publicAddress} work only
              while that address reaches this server. A GitHub App needs a
              public HTTPS address, so it stops reaching this workspace.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                setConfirmClear(false);
                setDraft(undefined);
                setChecked(undefined);
                edit.mutate({ address: null, mode: "apply" });
              }}
            >
              Clear address
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}

function validPublicOrigin(value: string) {
  if (!/^https:\/\/[^\s/?#@\\]+\/?$/i.test(value)) return false;
  try {
    return !!new URL(value).hostname;
  } catch {
    return false;
  }
}

/** The desktop app's command errors are written for people, so they follow the first sentence (P-257). */
function nativeFailure(first: string, error: unknown) {
  const reason =
    typeof error === "string"
      ? error
      : error instanceof Error
        ? error.message
        : "";
  return reason ? `${first} ${reason}` : first;
}
