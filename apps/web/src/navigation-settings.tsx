import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { FloatingClickOutside } from "@work-system/protocol/account";
import {
  type navigation,
  settingsCommands,
} from "@work-system/protocol/account-settings";
import {
  type NavigationEdit,
  NavigationSettingsContent,
} from "@work-system/ui/screens/settings/navigation-settings";
import type { z } from "zod";
import { failureText } from "./action-failure";
import { callCommand } from "./api";
import type { Session } from "./feature";
import type { SidebarMode } from "./layout";
import { defaultAction } from "./navigation";
export type Preferences = z.output<typeof navigation>;
export const meKey = (session: Session) =>
  ["account", session.workspace.id, session.member.id, "me"] as const;

function preferenceInput(
  edit: NavigationEdit,
): z.input<typeof settingsCommands.preferences.input> {
  switch (edit.field) {
    case "reset":
      return { reset: true };
    case "sidebar-mode":
      return { sidebarOpenMode: edit.value };
    case "floating-click-outside":
      return { floatingClickOutside: edit.value };
    default:
      return { navigation: { [edit.field]: edit.value } };
  }
}

export function NavigationSettings({
  preferences,
  session,
  sidebarMode,
  floatingClickOutside,
}: {
  preferences: Preferences;
  sidebarMode: SidebarMode;
  floatingClickOutside: FloatingClickOutside;
  session: Session;
}) {
  const client = useQueryClient();
  const change = useMutation({
    mutationFn: (edit: NavigationEdit) =>
      callCommand(settingsCommands.preferences, preferenceInput(edit)),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: meKey(session) });
    },
  });
  // Preview the submitted choice only in this dialog. A failed request falls
  // back to the saved props without applying the change to workspace navigation.
  const draft = change.isPending
    ? preferenceInput(change.variables)
    : undefined;
  const displayed =
    draft && "reset" in draft
      ? settingsCommands.preferences.output.parse({ navigation: {} })
      : {
          sidebarOpenMode: draft?.sidebarOpenMode ?? sidebarMode,
          floatingClickOutside:
            draft?.floatingClickOutside ?? floatingClickOutside,
          navigation: { ...preferences, ...draft?.navigation },
        };
  return (
    <NavigationSettingsContent
      sidebarMode={displayed.sidebarOpenMode}
      floatingClickOutside={displayed.floatingClickOutside}
      actionFor={(area, gesture) =>
        displayed.navigation[`${area}.${gesture}`] ??
        defaultAction(area, gesture)
      }
      pending={change.isPending}
      onChange={(edit) => change.mutate(edit)}
      error={
        change.isError
          ? {
              field: change.variables.field,
              message: failureText(
                change.variables.field === "reset"
                  ? "Couldn't reset navigation settings."
                  : "Couldn't save this setting.",
                change.error,
              ),
            }
          : undefined
      }
    />
  );
}
