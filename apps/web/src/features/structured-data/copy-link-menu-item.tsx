import { DropdownMenuItem } from "@work-system/ui/components/ui/dropdown-menu";
import { LinkIcon } from "lucide-react";
import { copyText } from "../../clipboard";
import type { ScreenLocation } from "../../feature";
import { useFrameToastManager } from "../../frame-toast";
import { locationUrl } from "../../location-url";

export function CopyLinkMenuItem({ location }: { location: ScreenLocation }) {
  const toast = useFrameToastManager();
  return (
    <DropdownMenuItem
      onClick={() => {
        void copyText(locationUrl(location).href).catch(() =>
          toast?.add({ title: "Couldn't copy the link.", type: "error" }),
        );
      }}
    >
      <LinkIcon aria-hidden />
      Copy link
    </DropdownMenuItem>
  );
}
