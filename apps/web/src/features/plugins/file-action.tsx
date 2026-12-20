import { Button } from "@work-system/ui/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@work-system/ui/components/ui/dialog";
import { createRoot } from "react-dom/client";

// The host owns confirmation. A queued operation must not outlive its invitation.
export async function confirmFileAction(
  title: string,
  detail: string,
  action: string,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const body = document.createElement("div");
  document.body.append(body);
  const root = createRoot(body);
  const life = new AbortController();
  try {
    return await new Promise<boolean>((resolve) => {
      signal.addEventListener("abort", () => resolve(false), {
        once: true,
        signal: life.signal,
      });
      root.render(
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) resolve(false);
          }}
        >
          <DialogContent>
            <DialogHeader>
              <DialogTitle className="wrap-anywhere">{title}</DialogTitle>
              <DialogDescription className="wrap-anywhere">
                {detail}
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button variant="outline" onClick={() => resolve(false)}>
                Cancel
              </Button>
              <Button onClick={() => resolve(true)}>{action}</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>,
      );
    });
  } finally {
    life.abort();
    root.unmount();
    body.remove();
  }
}
