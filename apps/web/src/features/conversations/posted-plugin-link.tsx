import type { MarkdownReference } from "@work-system/markdown";
import { pluginName } from "@work-system/protocol/plugins";
import { AppChip } from "@work-system/ui/patterns/plugin/app-chip";
import { Children, isValidElement, type ReactNode } from "react";
import { copyText } from "../../clipboard";
import type { OpenTarget, ScreenProps } from "../../feature";
import { useFramePlacement } from "../../frame-header";
import { useFrameToastManager } from "../../frame-toast";
import { useInstalledCatalog } from "../plugins/catalog-data";
import { InstalledAppIcon } from "../plugins/installed-app-icon";
import { pluginLocation } from "../plugins/location";

type Origin = Pick<ScreenProps, "session" | "navigate"> & { threadId: string };

function linkText(label: ReactNode): string {
  return Children.toArray(label)
    .map((part) =>
      isValidElement<{ children?: ReactNode }>(part)
        ? linkText(part.props.children)
        : typeof part === "string" || typeof part === "number"
          ? String(part)
          : "",
    )
    .join("");
}

export function postedPluginLink(ref: MarkdownReference, origin: Origin) {
  if (ref.kind !== "link") return;
  const address = /^plugin:\/\/([^/?#]+)(\/[^\s]*)?$/.exec(ref.target);
  if (!address || !pluginName.safeParse(address[1]).success) return;
  const path = address[2] ?? "/";
  const name = address[1];
  if (!name || path.length > 2048) return;
  return (
    <PostedPluginChip
      {...origin}
      name={name}
      path={path}
      href={ref.target}
      label={linkText(ref.label)}
    />
  );
}

function PostedPluginChip(
  p: Origin & { name: string; path: string; href: string; label: string },
) {
  const catalog = useInstalledCatalog(p.session);
  const plugin = catalog.isSuccess
    ? catalog.data.find(
        (row) => row.name === p.name && row.status === "enabled",
      )
    : undefined;
  const placement = useFramePlacement();
  const toast = useFrameToastManager();
  const hasThread = plugin?.entrypoints.some(
    (entry) => entry.type === "thread",
  );
  const available =
    hasThread || plugin?.entrypoints.some((entry) => entry.type === "global");
  function open(target: "default" | OpenTarget, gesture?: "longPress") {
    if (!plugin || !available) return;
    const location = pluginLocation(
      {
        source: "installed",
        pluginId: plugin.id,
        path: p.path,
        ...(hasThread
          ? { entrypoint: "thread", threadId: p.threadId }
          : { entrypoint: "global" }),
      },
      plugin.displayName,
    );
    p.navigate(location, {
      element: "link",
      gesture,
      target: target === "default" ? undefined : target,
    });
  }
  return (
    <AppChip
      plugin={{
        name: p.name,
        displayName: plugin?.displayName ?? p.name,
        icon: plugin && (
          <InstalledAppIcon session={p.session} pluginId={plugin.id} />
        ),
      }}
      label={p.label || undefined}
      path={p.path}
      unavailable={!available}
      frame={placement === "split" ? "main" : placement}
      onOpen={(target) =>
        target === "drawer" ? open("default", "longPress") : open(target)
      }
      onMenuOpen={open}
      onCopyLink={() =>
        void copyText(p.href).catch(() =>
          toast?.add({ type: "error", title: "Couldn't copy link." }),
        )
      }
    />
  );
}
