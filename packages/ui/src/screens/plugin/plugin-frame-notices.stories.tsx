import type { Meta, StoryObj } from "@storybook/react-vite";
import { Button } from "@work-system/ui/components/ui/button";
import { Textarea } from "@work-system/ui/components/ui/textarea";
import { createToastManager } from "@work-system/ui/components/ui/toast";
import { FileIcon } from "@work-system/ui/patterns/files/file-icon";
import { FileTabHeader } from "@work-system/ui/patterns/files/file-tab-header";
import { diagramSrc } from "@work-system/ui/patterns/files/files.fixtures";
import {
  markdownPlugin,
  slidesPlugin,
} from "@work-system/ui/patterns/plugin/plugin.fixtures";
import {
  AttachmentTabHeader,
  showAttachmentReadOnlyNotice,
} from "@work-system/ui/patterns/plugin/plugin-attachment-tab";
import {
  PluginFileTabBody,
  type PluginSourceConflict,
  pluginFileTabPane,
  showPluginFileReadOnlyNotice,
} from "@work-system/ui/patterns/plugin/plugin-file-tab-body";
import { PluginFrameToaster } from "@work-system/ui/patterns/plugin/plugin-image-notice";
import {
  PluginReleaseBanner,
  PluginView,
} from "@work-system/ui/patterns/plugin/plugin-view";
import { Tab } from "@work-system/ui/shell/tab";
import { TabFrame } from "@work-system/ui/shell/tab-frame";
import { useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { expect, fn, userEvent, waitFor, within } from "storybook/test";

const meta = {
  title: "Screens/Plugin/File and attachment frames",
  parameters: { layout: "fullscreen" },
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

const path = "docs/안내.md";
const name = "안내.md";
const original = "The client asked for a dashboard that works on phones first.";
const draft = `${original}\nReview the mobile layout with Anna.`;
const parentPath = ["Project A", "general"];
const fileHeader = {
  layout: "wide",
  projectName: "Project A",
  path,
  branch: "pra-7-dashboard",
  hasCurrentIssue: true,
  commentCount: 2,
} as const;

function Frame({
  narrow,
  label,
  children,
}: {
  narrow?: boolean;
  label?: string;
  children: React.ReactNode;
}) {
  return (
    <section
      aria-label={label}
      className={
        narrow
          ? "relative mx-auto flex h-screen min-w-0 w-full max-w-120 flex-col border-x bg-background"
          : "relative mx-auto flex h-screen min-w-0 w-full max-w-356 flex-col bg-background"
      }
    >
      {children}
    </section>
  );
}

function Editor({
  text,
  readOnly,
  onEdit,
  onAttempt,
  children,
}: {
  text: string;
  readOnly?: boolean;
  onEdit?: (text: string) => void;
  onAttempt?: () => void;
  children?: React.ReactNode;
}) {
  return (
    <div className="mx-auto flex w-full max-w-200 flex-col gap-3 px-6 pt-6">
      <h1 className="text-3xl font-semibold tracking-tight">
        Dashboard redesign spec
      </h1>
      <Textarea
        aria-label={name}
        value={text}
        readOnly={readOnly}
        className="min-h-28 resize-none rounded-none border-0 p-0 text-sm shadow-none"
        onChange={(event) => onEdit?.(event.target.value)}
        onKeyDown={(event) => {
          if (
            readOnly &&
            !event.ctrlKey &&
            !event.metaKey &&
            !event.altKey &&
            event.key.length === 1
          )
            onAttempt?.();
        }}
        onPaste={onAttempt}
        onCompositionStart={onAttempt}
      />
      {children}
    </div>
  );
}

/** A one-shot host notification controlled by a story's play function. */
function useHostEvent(signal?: AbortSignal) {
  return useSyncExternalStore(
    (notify) => {
      signal?.addEventListener("abort", notify);
      return () => signal?.removeEventListener("abort", notify);
    },
    () => signal?.aborted ?? true,
  );
}

type SaveActions = {
  onHostSave: (text: string) => Promise<void>;
  onPluginSave: (text: string) => Promise<void>;
  onDiscard: () => void;
};

function createSaveActions() {
  return {
    onHostSave: fn<SaveActions["onHostSave"]>().mockResolvedValue(undefined),
    onPluginSave:
      fn<SaveActions["onPluginSave"]>().mockResolvedValue(undefined),
    onDiscard: fn(),
  };
}

/** The story host waits for a write acknowledgement before replacing the frozen view. */
function useFrameSave(revoked?: AbortSignal) {
  const pending = useRef<symbol | null>(null);
  const [saving, setSaving] = useState(false);
  useLayoutEffect(() => {
    function invalidate() {
      pending.current = null;
      setSaving(false);
    }
    invalidate();
    revoked?.addEventListener("abort", invalidate);
    return () => {
      revoked?.removeEventListener("abort", invalidate);
      pending.current = null;
    };
  }, [revoked]);

  function canAct() {
    return pending.current === null && !revoked?.aborted;
  }

  async function save(write: () => Promise<void>, onSaved: () => void) {
    if (!canAct()) return;
    const attempt = Symbol();
    pending.current = attempt;
    setSaving(true);
    let acknowledged = false;
    try {
      await write();
      acknowledged = true;
    } catch {
      // Keep the frozen draft and its recovery actions after a rejected write.
    }
    if (pending.current !== attempt) return;
    pending.current = null;
    setSaving(false);
    if (acknowledged && !revoked?.aborted) onSaved();
  }

  return { saving, canAct, save };
}

function UnavailableFrame({
  fileSync = true,
  disabled,
  onHostSave,
  onPluginSave,
  onDiscard,
}: SaveActions & {
  fileSync?: boolean;
  disabled?: AbortSignal;
}) {
  const pluginDown = useHostEvent(disabled);
  const [reopened, setReopened] = useState(false);
  const [text, setText] = useState(draft);
  const { saving, canAct, save } = useFrameSave();
  const plugin = reopened ? markdownPlugin : slidesPlugin;
  const retained = pluginDown && !reopened;

  function discard() {
    if (!canAct()) return;
    onDiscard();
    setText(original);
    setReopened(true);
  }
  function saveDraft() {
    const write = fileSync ? onHostSave : onPluginSave;
    return save(
      () => write(text),
      () => setReopened(true),
    );
  }

  return (
    <Frame>
      <FileTabHeader {...fileHeader} source="local" client="desktop" />
      <fieldset
        className="flex min-h-0 min-w-0 flex-1 flex-col border-0 p-0"
        aria-busy={saving}
        disabled={!fileSync && saving}
      >
        <PluginFileTabBody
          key={plugin.name}
          access="writable"
          path={path}
          source="local"
          plugin={plugin}
          content={{ state: retained ? "unavailable" : "ready" }}
          save={
            retained
              ? fileSync
                ? {
                    state: "unavailable",
                    fileSync: true,
                    retrying: saving,
                    onRetry: saveDraft,
                    onDiscard: discard,
                  }
                : { state: "unavailable", fileSync: false, onDiscard: discard }
              : { state: "active", fileSync: reopened || fileSync }
          }
        >
          {(mode) => (
            <Editor
              text={text}
              readOnly={mode === "frozen"}
              onEdit={mode === "editable" ? setText : undefined}
            >
              {!fileSync && !reopened && (
                <Button
                  variant="outline"
                  size="sm"
                  className="self-start"
                  disabled={saving}
                  onClick={saveDraft}
                >
                  Save
                </Button>
              )}
            </Editor>
          )}
        </PluginFileTabBody>
      </fieldset>
    </Frame>
  );
}

export const FileUnavailable: StoryObj<SaveActions> = {
  args: createSaveActions(),
  render: (args) => <UnavailableFrame {...args} />,
};

function deferredSave() {
  let resolve = () => {};
  let reject = () => {};
  const promise = new Promise<void>((accept, fail) => {
    resolve = accept;
    reject = () => fail(new Error("Write failed"));
  });
  return { promise, resolve, reject };
}

function unavailableSaveStory(fileSync: boolean): StoryObj<SaveActions> {
  return {
    args: createSaveActions(),
    render: (args) => <UnavailableFrame {...args} fileSync={fileSync} />,
    play: async ({ mount }) => {
      const actions = createSaveActions();
      const disabled = new AbortController();
      const failure = deferredSave();
      const success = deferredSave();
      const write = fileSync ? actions.onHostSave : actions.onPluginSave;
      write
        .mockReturnValueOnce(failure.promise)
        .mockReturnValueOnce(success.promise);
      const canvas = await mount(
        <UnavailableFrame
          {...actions}
          fileSync={fileSync}
          disabled={disabled.signal}
        />,
      );
      const editor = canvas.getByRole("textbox", { name });
      await expect(
        editor.closest("[data-slot=plugin-view]"),
      ).toBeInTheDocument();
      await userEvent.type(editor, " Done.");
      const frozen = `${draft} Done.`;
      disabled.abort();
      await waitFor(() => expect(editor).toHaveAttribute("readonly"));
      await expect(canvas.getByRole("textbox", { name })).toBe(editor);
      await userEvent.type(editor, " New edit");
      await userEvent.paste("another edit");
      await expect(editor).toHaveValue(frozen);
      const banner = canvas.getByRole("alert");
      const submit = canvas.getByRole("button", {
        name: fileSync ? "Try again" : "Save",
      });
      const discard = canvas.getByRole("button", { name: "Discard changes" });
      if (fileSync) {
        await userEvent.click(submit);
      } else {
        await expect(
          canvas.queryByRole("button", { name: "Try again" }),
        ).toBeNull();
        await userEvent.tab();
        await expect(submit).toHaveFocus();
        await userEvent.keyboard("{Enter}");
      }
      await waitFor(() => expect(submit).toBeDisabled());
      await expect(discard).toBeDisabled();
      await expect(banner).toBeVisible();
      await expect(editor).toHaveValue(frozen);
      submit.click();
      discard.click();
      await expect(write).toHaveBeenCalledTimes(1);
      await expect(write).toHaveBeenNthCalledWith(1, frozen);
      await expect(actions.onDiscard).not.toHaveBeenCalled();

      failure.reject();
      await waitFor(() => expect(submit).toBeEnabled());
      await expect(discard).toBeEnabled();
      await expect(canvas.getByRole("alert")).toBe(banner);
      await expect(canvas.getByRole("textbox", { name })).toBe(editor);
      await expect(editor).toHaveAttribute("readonly");
      await expect(editor).toHaveValue(frozen);
      await userEvent.click(submit);
      await waitFor(() => expect(discard).toBeDisabled());
      await expect(write).toHaveBeenNthCalledWith(2, frozen);
      await expect(banner).toBeVisible();

      success.resolve();
      await waitFor(() => expect(canvas.queryByRole("alert")).toBeNull());
      await expect(editor).not.toBeInTheDocument();
      const successor = canvas.getByRole("textbox", { name });
      await expect(successor).not.toHaveAttribute("readonly");
      await expect(successor).toHaveValue(frozen);
      await expect(write).toHaveBeenCalledTimes(2);
      await expect(
        fileSync ? actions.onPluginSave : actions.onHostSave,
      ).not.toHaveBeenCalled();
    },
  };
}

export const RetrySave = unavailableSaveStory(true);
export const PluginOwnedSave = unavailableSaveStory(false);

export const DiscardChanges: StoryObj<SaveActions> = {
  ...PluginOwnedSave,
  args: createSaveActions(),
  play: async ({ canvas, args }) => {
    await userEvent.click(
      canvas.getByRole("button", { name: "Discard changes" }),
    );
    await expect(args.onDiscard).toHaveBeenCalledTimes(1);
    await expect(args.onHostSave).not.toHaveBeenCalled();
    await expect(args.onPluginSave).not.toHaveBeenCalled();
    await expect(canvas.queryByRole("alert")).not.toBeInTheDocument();
    await expect(canvas.getByRole("textbox", { name })).toHaveValue(original);
  },
};

function AttachmentFrame({ disabled }: { disabled?: AbortSignal }) {
  const pluginDown = useHostEvent(disabled);
  const plugin = pluginDown ? markdownPlugin : slidesPlugin;
  return (
    <Frame narrow>
      <PluginFileTabBody
        access="read-only"
        resource="attachment"
        path={name}
        source="remote"
        narrow
        header={
          <AttachmentTabHeader
            layout="drawer"
            path={parentPath}
            name={name}
            onDownload={() => {}}
            onOpenThread={() => {}}
            onCopyLink={() => {}}
          />
        }
        viewKey={
          pluginDown ? "markdown-installation-2" : "slides-installation-1"
        }
        readOnlyContent={{
          kind: "plugin",
          view: (
            <PluginView plugin={plugin} content={{ state: "ready" }}>
              <section aria-label={`${plugin.displayName} attachment`}>
                <Editor text={original} readOnly />
              </section>
            </PluginView>
          ),
        }}
      />
    </Frame>
  );
}

export const AttachmentUnavailable: Story = {
  render: () => <AttachmentFrame />,
  play: async ({ mount }) => {
    const disabled = new AbortController();
    const canvas = await mount(<AttachmentFrame disabled={disabled.signal} />);
    const previous = canvas.getByRole("region", { name: "Slides attachment" });
    disabled.abort();
    await waitFor(() => expect(previous).not.toBeInTheDocument());
    await expect(
      canvas.getByRole("region", { name: "Markdown attachment" }),
    ).toBeVisible();
    await expect(canvas.getByRole("textbox", { name })).toHaveValue(original);
    await expect(canvas.getByRole("textbox", { name })).toHaveAttribute(
      "readonly",
    );
    await expect(canvas.queryByRole("alert")).not.toBeInTheDocument();
    await expect(
      canvas.queryByRole("button", { name: "Try again" }),
    ).not.toBeInTheDocument();
    await expect(
      canvas.queryByRole("button", { name: "Discard changes" }),
    ).not.toBeInTheDocument();
  },
};

type RevokedAccess = "none" | "read-only";

function PermissionFrame({
  nextAccess,
  revoked,
  savePending,
  onCloseTab,
}: {
  nextAccess: RevokedAccess;
  revoked?: AbortSignal;
  savePending: () => Promise<void>;
  onCloseTab: () => void;
}) {
  const access = useHostEvent(revoked) ? nextAccess : "writable";
  const { saving, canAct, save } = useFrameSave(revoked);
  const [recoveredText, setRecoveredText] = useState<string | null>(null);
  const pane = pluginFileTabPane(access, {
    title: name,
    icon: <FileIcon path={path} />,
    unsaved: recoveredText === null,
  });
  return (
    <Frame>
      <Tab type="horizontal" state="active" {...pane} onClose={onCloseTab} />
      <TabFrame>
        {access === "none" ? (
          <PluginFileTabBody access="none" onCloseTab={onCloseTab} />
        ) : access === "read-only" ? (
          <PluginFileTabBody
            access={access}
            resource="file"
            source="remote"
            path={path}
            viewKey="markdown-read-only-visit"
            header={
              <FileTabHeader
                {...fileHeader}
                branch="main"
                source="remote"
                client="runtime-disconnected"
              />
            }
            readOnlyContent={{
              kind: "plugin",
              view: (
                <PluginView
                  plugin={markdownPlugin}
                  content={{ state: "ready" }}
                >
                  <article
                    aria-label="Markdown document"
                    className="mx-auto w-full max-w-200 px-6 pt-6"
                  >
                    <p>{original}</p>
                  </article>
                </PluginView>
              ),
            }}
          />
        ) : recoveredText !== null ? (
          <PluginFileTabBody
            access="writable"
            source="local"
            path={path}
            plugin={markdownPlugin}
            save={{ state: "active", fileSync: true }}
            content={{ state: "ready" }}
            header={
              <FileTabHeader {...fileHeader} source="local" client="desktop" />
            }
          >
            <Editor text={recoveredText} onEdit={setRecoveredText} />
          </PluginFileTabBody>
        ) : (
          <PluginFileTabBody
            access={access}
            source="local"
            path={path}
            plugin={slidesPlugin}
            content={{ state: "ready" }}
            header={
              <FileTabHeader {...fileHeader} source="local" client="desktop" />
            }
            save={{
              state: "unavailable",
              fileSync: true,
              retrying: saving,
              onRetry: () => save(savePending, () => setRecoveredText(draft)),
              onDiscard: () => {
                if (canAct()) setRecoveredText(original);
              },
            }}
          >
            {(mode) => (
              <div className="min-h-0 overflow-auto">
                <Editor text={draft} readOnly={mode === "frozen"} />
                <div className="mx-auto grid w-full max-w-200 grid-cols-2 gap-4 px-6 pt-4">
                  <img src={diagramSrc} alt="Dashboard diagram" />
                  <iframe
                    title="Embedded file preview"
                    sandbox=""
                    srcDoc="<p>Dashboard redesign spec</p>"
                    className="w-full border-0"
                  />
                </div>
              </div>
            )}
          </PluginFileTabBody>
        )}
      </TabFrame>
    </Frame>
  );
}

function permissionSaveStory(outcome: RevokedAccess | "recover"): Story {
  const nextAccess = outcome === "recover" ? "read-only" : outcome;
  const initialGrant =
    outcome === "recover" ? new AbortController().signal : undefined;
  return {
    render: () => (
      <PermissionFrame
        nextAccess={nextAccess}
        revoked={initialGrant}
        savePending={async () => {}}
        onCloseTab={fn()}
      />
    ),
    play: async ({ mount, canvasElement }) => {
      const revoked = new AbortController();
      const failure = deferredSave();
      const second = deferredSave();
      const savePending = fn<() => Promise<void>>()
        .mockReturnValueOnce(failure.promise)
        .mockReturnValueOnce(second.promise);
      const onCloseTab = fn();
      const canvas = await mount(
        <PermissionFrame
          nextAccess={nextAccess}
          revoked={revoked.signal}
          savePending={savePending}
          onCloseTab={onCloseTab}
        />,
      );
      const editor = canvas.getByRole("textbox", { name });
      const media = canvas.getByRole("img", { name: "Dashboard diagram" });
      const iframe = canvas.getByTitle("Embedded file preview");
      const submit = canvas.getByRole("button", { name: "Try again" });
      const discard = canvas.getByRole("button", { name: "Discard changes" });
      await userEvent.click(submit);
      await waitFor(() => expect(submit).toBeDisabled());
      await expect(discard).toBeDisabled();
      submit.click();
      discard.click();
      await expect(savePending).toHaveBeenCalledTimes(1);
      failure.reject();
      await waitFor(() => expect(submit).toBeEnabled());
      await expect(discard).toBeEnabled();
      await expect(canvas.getByRole("textbox", { name })).toBe(editor);
      await expect(editor).toHaveAttribute("readonly");
      await expect(editor).toHaveValue(draft);
      await userEvent.click(submit);
      await waitFor(() => expect(discard).toBeDisabled());
      await expect(savePending).toHaveBeenCalledTimes(2);

      if (outcome === "recover") {
        second.resolve();
        await waitFor(() => expect(canvas.queryByRole("alert")).toBeNull());
        const saved = canvas.getByRole("textbox", { name });
        await expect(saved).not.toHaveAttribute("readonly");
        await expect(saved).toHaveValue(draft);
        await expect(
          canvasElement.querySelector("[data-slot=tab-unsaved]"),
        ).toBeNull();
        return;
      }

      revoked.abort();
      await waitFor(() => expect(editor).not.toBeInTheDocument());
      await expect(media).not.toBeInTheDocument();
      await expect(iframe).not.toBeInTheDocument();
      await expect(canvas.queryByRole("alert")).not.toBeInTheDocument();
      await expect(
        canvas.queryByRole("button", { name: "Try again" }),
      ).not.toBeInTheDocument();
      await expect(
        canvas.queryByRole("button", { name: "Discard changes" }),
      ).not.toBeInTheDocument();
      await expect(
        canvasElement.querySelector("[data-slot=tab-unsaved]"),
      ).toBeNull();
      const currentView = () =>
        nextAccess === "none"
          ? canvas.getByRole("button", { name: "Not found" })
          : canvas.getByRole("article", { name: "Markdown document" });
      await waitFor(() => expect(currentView()).toBeVisible());
      const successor = currentView();
      if (nextAccess === "none") {
        second.resolve();
        await second.promise;
      } else {
        second.reject();
        await expect(second.promise).rejects.toThrow("Write failed");
      }
      await waitFor(() => expect(currentView()).toBe(successor));
      await expect(canvasElement).not.toHaveTextContent(
        "Review the mobile layout with Anna.",
      );
      await expect(canvas.queryByRole("textbox", { name })).toBeNull();
      if (nextAccess === "none") {
        await expect(
          canvasElement.querySelector("iframe, img, textarea"),
        ).toBeNull();
        await expect(
          canvas.getByRole("button", { name: "Not found" }),
        ).toBeVisible();
        await expect(
          canvas.getByText("This page doesn't exist or you don't have access."),
        ).toBeVisible();
        await expect(
          canvasElement.querySelector("[data-slot=tab-header]"),
        ).toBeNull();
        await expect(canvas.queryByText(name)).not.toBeInTheDocument();
        await userEvent.click(
          canvas.getByRole("button", { name: "Close tab" }),
        );
        await expect(onCloseTab).toHaveBeenCalledTimes(1);
      } else {
        await expect(
          canvas
            .getByRole("article", { name: "Markdown document" })
            .closest("[data-slot=plugin-view]"),
        ).toBeInTheDocument();
        await expect(canvas.getByText(original)).toBeVisible();
        await expect(canvas.getByText("Read only")).toBeVisible();
        await expect(
          canvas.getByRole("button", { name: /Comments/ }),
        ).toBeVisible();
        await expect(
          canvas.queryByRole("button", { name: "Save" }),
        ).not.toBeInTheDocument();
      }
    },
  };
}

export const FileSaveRecovered = permissionSaveStory("recover");
export const FileReadAccessRevoked = permissionSaveStory("none");
export const FileWriteAccessRevoked = permissionSaveStory("read-only");

export const SourceChanged: StoryObj<{
  onResolve: PluginSourceConflict["onResolve"];
}> = {
  args: { onResolve: fn() },
  render: ({ onResolve }) => (
    <Frame narrow>
      <PluginFileTabBody
        access="writable"
        save={{ state: "active", fileSync: true }}
        header={
          <FileTabHeader
            {...fileHeader}
            layout="narrow"
            source="local"
            client="desktop"
          />
        }
        path={path}
        source="local"
        plugin={markdownPlugin}
        content={{ state: "ready" }}
        narrow
        sourceConflict={{
          folder: "Project A",
          branch: "pra-7-dashboard",
          onResolve,
        }}
      >
        <Editor text={draft} readOnly />
      </PluginFileTabBody>
    </Frame>
  ),
  play: async ({ args, canvas }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Keep editing" }));
    await expect(args.onResolve).toHaveBeenLastCalledWith("keepEditing");
    await userEvent.click(
      canvas.getByRole("button", { name: "Reload from disk" }),
    );
    await expect(args.onResolve).toHaveBeenLastCalledWith("reload");
  },
};

function ReadOnlyFrame({
  location,
  onConnect,
  onReload,
}: {
  location: "desktop" | "runtime-disconnected" | "attachment";
  onConnect: () => void;
  onReload?: () => void;
}) {
  const [manager] = useState(() => createToastManager());
  const attachment = location === "attachment";
  const header = attachment ? (
    <AttachmentTabHeader
      layout="drawer"
      path={parentPath}
      name={name}
      onDownload={() => {}}
      onOpenThread={() => {}}
      onCopyLink={() => {}}
    />
  ) : (
    <FileTabHeader
      {...fileHeader}
      layout="narrow"
      source="remote"
      client={location}
    />
  );
  function editAttempt() {
    if (attachment) showAttachmentReadOnlyNotice(manager);
    else
      showPluginFileReadOnlyNotice(
        location === "desktop"
          ? { kind: "desktop", onConnect }
          : { kind: "runtime-disconnected" },
        manager,
      );
  }
  return (
    <Frame narrow label={attachment ? "Attachment frame" : "Remote file frame"}>
      <PluginFileTabBody
        access="read-only"
        resource={attachment ? "attachment" : "file"}
        source="remote"
        path={attachment ? name : path}
        header={header}
        viewKey={markdownPlugin.name}
        banners={
          onReload && [
            {
              kind: "plugin-release",
              alert: (
                <PluginReleaseBanner
                  plugin={markdownPlugin}
                  onReload={onReload}
                />
              ),
            },
          ]
        }
        narrow
        readOnlyContent={{
          kind: "plugin",
          view: (
            <PluginView plugin={markdownPlugin} content={{ state: "ready" }}>
              <Editor text={original} readOnly onAttempt={editAttempt} />
            </PluginView>
          ),
        }}
      />
      <PluginFrameToaster manager={manager} />
    </Frame>
  );
}

export const AttachmentReadOnly: Story = {
  render: () => <ReadOnlyFrame location="attachment" onConnect={fn()} />,
  play: async ({ canvas }) => {
    await userEvent.type(canvas.getByRole("textbox", { name }), "x");
    await expect(
      await canvas.findByText("Attachments can't be edited."),
    ).toBeVisible();
    await expect(canvas.queryByRole("button", { name: "Connect" })).toBeNull();
    await expect(canvas.getByRole("textbox", { name })).toHaveValue(original);
  },
};

export const RemoteFileDesktop: StoryObj<{ onConnect: () => void }> = {
  args: { onConnect: fn() },
  render: ({ onConnect }) => (
    <ReadOnlyFrame location="desktop" onConnect={onConnect} />
  ),
  play: async ({ args, canvas }) => {
    const editor = canvas.getByRole("textbox", { name });
    await expect(editor.closest("[data-slot=plugin-view]")).toBeInTheDocument();
    await userEvent.type(editor, "x");
    await expect(
      await canvas.findByText("Connect a local folder to edit this file"),
    ).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Connect" }));
    await expect(args.onConnect).toHaveBeenCalledTimes(1);
  },
};

export const RemoteFileRuntimeDisconnected: Story = {
  render: () => (
    <ReadOnlyFrame location="runtime-disconnected" onConnect={fn()} />
  ),
  play: async ({ canvas }) => {
    await userEvent.type(canvas.getByRole("textbox", { name }), "x");
    await expect(
      await canvas.findByText("Restart Work System and try again."),
    ).toBeVisible();
  },
};

export const ReadOnlyRelease: StoryObj<{ onReload: () => void }> = {
  args: { onReload: fn() },
  render: ({ onReload }) => (
    <ReadOnlyFrame
      location="runtime-disconnected"
      onConnect={fn()}
      onReload={onReload}
    />
  ),
  play: async ({ canvas, args }) => {
    await expect(canvas.getByRole("alert")).toHaveTextContent(
      "A new version of Markdown is available.",
    );
    await userEvent.click(canvas.getByRole("button", { name: "Reload" }));
    await expect(args.onReload).toHaveBeenCalledTimes(1);
    await expect(canvas.getByRole("textbox", { name })).toHaveAttribute(
      "readonly",
    );
  },
};

export const SplitFrameNotices: Story = {
  render: () => (
    <div className="flex h-screen gap-2 bg-muted p-2">
      <ReadOnlyFrame location="desktop" onConnect={fn()} />
      <ReadOnlyFrame location="attachment" onConnect={fn()} />
    </div>
  ),
  play: async ({ canvas }) => {
    const file = within(
      canvas.getByRole("region", { name: "Remote file frame" }),
    );
    const attachment = within(
      canvas.getByRole("region", { name: "Attachment frame" }),
    );
    await userEvent.type(file.getByRole("textbox", { name }), "x");
    await expect(
      await file.findByText("Connect a local folder to edit this file"),
    ).toBeVisible();
    await userEvent.type(attachment.getByRole("textbox", { name }), "x");
    await expect(
      await attachment.findByText("Attachments can't be edited."),
    ).toBeVisible();
    await expect(
      attachment.queryByRole("button", { name: "Connect" }),
    ).toBeNull();
    await expect(file.queryByText("Attachments can't be edited.")).toBeNull();
  },
};

/** The existing frame keeps its viewer. A new frame takes the workspace default at the time it opens (PE-11). */
function FileFrames({ defaultView }: { defaultView: "markdown" | "slides" }) {
  const [right, setRight] = useState<"markdown" | "slides" | null>(null);
  const [text, setText] = useState(original);
  function renderFrame(view: "markdown" | "slides", pane: "left" | "right") {
    const plugin = view === "markdown" ? markdownPlugin : slidesPlugin;
    return (
      <TabFrame>
        <PluginFileTabBody
          access="writable"
          save={{ state: "active", fileSync: view === "markdown" }}
          header={
            <FileTabHeader
              {...fileHeader}
              source="local"
              client="desktop"
              onAction={(action) => {
                if (action === "open-in-split-view") setRight(defaultView);
              }}
            />
          }
          path={path}
          source="local"
          plugin={plugin}
          content={{ state: "ready" }}
        >
          <section
            aria-label={`${plugin.displayName} in the ${pane} frame`}
            className="size-full"
          >
            {view === "markdown" ? (
              <Editor text={text} onEdit={setText} />
            ) : (
              <div className="flex h-full flex-col justify-center gap-4 px-8">
                <h1 className="text-3xl font-semibold">
                  Dashboard redesign spec
                </h1>
                <p>{text}</p>
              </div>
            )}
          </section>
        </PluginFileTabBody>
      </TabFrame>
    );
  }
  return (
    <div className="flex h-screen w-full gap-2 bg-muted p-2">
      {renderFrame("markdown", "left")}
      {right && renderFrame(right, "right")}
    </div>
  );
}

export const DefaultChangedBetweenFrames: StoryObj<{
  defaultView: "markdown" | "slides";
}> = {
  args: { defaultView: "slides" },
  argTypes: {
    defaultView: { control: "select", options: ["markdown", "slides"] },
  },
  render: ({ defaultView }) => <FileFrames defaultView={defaultView} />,
  play: async ({ canvas, canvasElement }) => {
    const first = canvas.getByRole("region", {
      name: "Markdown in the left frame",
    });
    const editor = within(first).getByRole("textbox", { name });
    await userEvent.type(editor, " Draft");
    await userEvent.click(canvas.getByRole("button", { name: "More" }));
    const host = within(canvasElement.ownerDocument.body);
    (await host.findByRole("menuitem", { name: /^Open in$/ })).focus();
    await userEvent.keyboard("{ArrowRight}");
    await userEvent.click(
      await host.findByRole("menuitem", { name: /^Split view$/ }),
    );
    await expect(
      await canvas.findByRole("region", { name: "Slides in the right frame" }),
    ).toBeVisible();
    await expect(within(first).getByRole("textbox", { name })).toBe(editor);
    await expect(editor).toHaveValue(`${original} Draft`);
  },
};
