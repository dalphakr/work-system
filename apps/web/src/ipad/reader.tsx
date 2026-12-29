import {
  DropdownMenuCheckboxItem,
  DropdownMenuItem,
} from "@work-system/ui/components/ui/dropdown-menu";
import { EyeIcon, ReplaceIcon, SaveIcon, SearchIcon } from "lucide-react";
import { useMemo, useSyncExternalStore } from "react";
import type { Session } from "../feature";
import { displayOptions } from "../features/plugins/display-options";
import type { DocumentMenu } from "../features/plugins/file-menu";
import type { PluginView } from "../features/plugins/gateway";
import { useFrameToastManager } from "../frame-toast";
import "./reader.css";

// Use the same persisted options as the app's Display settings. The bridge
// forwards changes to every open editor, including the current selection.
function TextOptions({
  session,
  view,
}: {
  session: Session;
  view: PluginView;
}) {
  const manager = useFrameToastManager();
  const options = view.displayOptions;
  const store = useMemo(
    () =>
      displayOptions(
        session.workspace.id,
        session.member.id,
        view.pluginId,
        options,
      ),
    [session.workspace.id, session.member.id, view.pluginId, options],
  );
  const snapshot = useSyncExternalStore(
    store.subscribe,
    store.snapshot,
    store.snapshot,
  );
  const values: Record<string, boolean> = JSON.parse(snapshot);
  return options?.map((option) => (
    <DropdownMenuCheckboxItem
      key={option.key}
      checked={values[option.key]}
      onCheckedChange={(checked) => {
        if (!store.set(option.key, checked))
          manager?.add({
            type: "error",
            title: "Couldn't save this setting on this device.",
          });
      }}
    >
      <EyeIcon />
      {option.label}
    </DropdownMenuCheckboxItem>
  ));
}

// Place commands in the one file menu shared by normal, floating and Drawer tabs.
export function ReaderCommands({
  session,
  view,
  menu,
  onSave,
}: {
  session: Session;
  view: PluginView;
  menu?: DocumentMenu;
  onSave?: () => void;
}) {
  const text = view.resource.uri === "ui://text-editor/file.html";
  return (
    <>
      {onSave && (!text || menu?.data.save) && (
        <DropdownMenuItem onClick={onSave}>
          <SaveIcon />
          Save
        </DropdownMenuItem>
      )}
      {text &&
        menu?.data.items.map((item) =>
          item.id === "find" || item.id === "replace" ? (
            <DropdownMenuItem
              key={item.id}
              disabled={item.disabled}
              onClick={() => menu.invoke(item.id)}
            >
              {item.id === "find" ? <SearchIcon /> : <ReplaceIcon />}
              {item.label}
            </DropdownMenuItem>
          ) : null,
        )}
      {text && <TextOptions session={session} view={view} />}
    </>
  );
}
