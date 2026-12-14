import { pluginCommands } from "@work-system/protocol/plugins";
import { Alert, AlertDescription } from "@work-system/ui/components/ui/alert";
import { Button } from "@work-system/ui/components/ui/button";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import {
  AllowPluginDialog,
  SetUpPluginDialog,
} from "@work-system/ui/patterns/plugin/plugin-dialogs";
import type { PluginIdentity } from "@work-system/ui/patterns/plugin/plugin-types";
import { PluginView } from "@work-system/ui/patterns/plugin/plugin-view";
import { PluginWidget } from "@work-system/ui/patterns/plugin/plugin-widget";
import type { OpenMenuFrame } from "@work-system/ui/shell/open-menu-items";
import { RotateCwIcon } from "lucide-react";
import { useRef, useState } from "react";
import { callCommand } from "../../api";
import {
  type DevicePrompt,
  type DeviceStatus,
  displayCommand,
  projectFolderOf,
  runFolder,
} from "./device-permission";
import type { PluginItem } from "./gateway";
import { useDevicePermission } from "./use-device-permission";

export function DeviceAllowDialog({
  open,
  plugin,
  prompt,
  projectFolder,
  onOpenChange,
  onCancel,
}: {
  open: boolean;
  plugin: PluginIdentity;
  prompt: DevicePrompt;
  projectFolder?: string;
  onOpenChange: (open: boolean) => void;
  onCancel: () => void;
}) {
  return (
    <AllowPluginDialog
      open={open}
      plugin={plugin}
      command={displayCommand(prompt.status)}
      cwd={runFolder(prompt.status.cwd, projectFolder)}
      source={prompt.status.source}
      addedBy={prompt.status.addedBy}
      onAllow={prompt.allow}
      onOpenChange={onOpenChange}
      onCancel={onCancel}
    />
  );
}

export function DeviceCard({
  plugin,
  prompt,
  projectFolder,
  setup,
  keys,
  frame,
  details,
  refresh,
}: {
  plugin: PluginIdentity;
  prompt?: DevicePrompt;
  /** Where a project-sourced plugin lives in its project. Absent for packages. */
  projectFolder?: string;
  setup?: DeviceStatus;
  keys: string[];
  frame?: OpenMenuFrame;
  details: () => void;
  refresh: () => void;
}) {
  const [dialog, setDialog] = useState(false);
  const [values, setValues] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const busy = useRef(false);
  const close = () => {
    setDialog(false);
    setValues({});
    setError("");
  };
  if (prompt) {
    const content = {
      command: displayCommand(prompt.status),
      cwd: runFolder(prompt.status.cwd, projectFolder),
      source: prompt.status.source,
      addedBy: prompt.status.addedBy,
      onAllow: prompt.allow,
    };
    if (!frame)
      return (
        <PluginView
          plugin={plugin}
          onOpenDetails={details}
          content={{ state: "allow", ...content }}
        />
      );
    return (
      <>
        <PluginWidget
          plugin={plugin}
          frame={frame}
          content={{ state: "allow", onReview: () => setDialog(true) }}
        />
        <DeviceAllowDialog
          open={dialog}
          plugin={plugin}
          prompt={prompt}
          projectFolder={projectFolder}
          onOpenChange={setDialog}
          onCancel={close}
        />
      </>
    );
  }
  if (!setup) return null;
  const content = { state: "setup" as const, onSetUp: () => setDialog(true) };
  return (
    <>
      {frame ? (
        <PluginWidget plugin={plugin} frame={frame} content={content} />
      ) : (
        <PluginView plugin={plugin} content={content} />
      )}
      <SetUpPluginDialog
        open={dialog}
        plugin={plugin}
        keys={keys}
        values={values}
        onValuesChange={setValues}
        onOpenChange={(open) => {
          if (!open && !busy.current) close();
        }}
        onCancel={() => {
          if (!busy.current) close();
        }}
        error={error}
        saving={saving}
        onSave={async () => {
          if (busy.current) return;
          busy.current = true;
          setError("");
          setSaving(true);
          try {
            await callCommand(pluginCommands.memberSecrets, {
              pluginId: setup.pluginId,
              env: values,
            });
            close();
            refresh();
          } catch (cause) {
            setError(
              cause instanceof Error
                ? cause.message
                : "Failed to save your settings.",
            );
          } finally {
            busy.current = false;
            setSaving(false);
          }
        }}
      />
    </>
  );
}

export function DeviceDetailsPermission({
  item,
  dev,
  memberId,
  workspaceId,
  refresh,
}: {
  item: PluginItem;
  dev?: { memberName: string; folder?: string };
  memberId: string;
  workspaceId: string;
  refresh: () => void;
}) {
  const [revision, reload] = useState(0);
  const [reviewing, setReviewing] = useState(false);
  const permission = useDevicePermission(
    item.id,
    JSON.stringify([workspaceId, memberId, item.activeReleaseId, revision]),
    item.activeReleaseId,
    memberId,
    workspaceId,
  );
  const prompt =
    permission && "prompt" in permission ? permission.prompt : undefined;
  if ((permission && "error" in permission) || (!permission && revision > 0))
    return (
      <>
        {permission && "error" in permission && (
          <Alert variant="destructive">
            <AlertDescription>{permission.error}</AlertDescription>
          </Alert>
        )}
        <Button
          className="self-start"
          variant="outline"
          aria-busy={!permission}
          aria-disabled={!permission}
          onClick={() => {
            if (permission) reload((n) => n + 1);
          }}
        >
          {permission ? (
            <RotateCwIcon data-icon="inline-start" />
          ) : (
            <Spinner aria-hidden />
          )}
          Try again
        </Button>
      </>
    );
  if (
    permission &&
    "approved" in permission &&
    permission.approved.missingEnv.length
  )
    return (
      <DeviceCard
        plugin={item}
        setup={permission.approved}
        keys={item.envKeys}
        details={refresh}
        refresh={() => {
          reload((n) => n + 1);
          refresh();
        }}
      />
    );
  if (!prompt) return null;
  const folder = dev?.folder ?? projectFolderOf(item, prompt.status);
  return (
    <>
      <Button variant="outline" onClick={() => setReviewing(true)}>
        {dev ? "Review Agent tool permission" : "Review device permission"}
      </Button>
      <AllowPluginDialog
        open={reviewing}
        plugin={item}
        source={dev?.folder ?? prompt.status.source}
        addedBy={
          dev && prompt.status.addedBy === memberId
            ? dev.memberName
            : prompt.status.addedBy
        }
        command={displayCommand(prompt.status)}
        cwd={runFolder(prompt.status.cwd, folder)}
        onOpenChange={setReviewing}
        onCancel={() => setReviewing(false)}
        onAllow={() => {
          setReviewing(false);
          prompt.allow();
        }}
      />
    </>
  );
}
