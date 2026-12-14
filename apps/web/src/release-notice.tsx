import { FrameUpdateNotice } from "@work-system/ui/shell/workspace-update-screen";
import { Component, type ReactNode } from "react";
import { isChunkFailure } from "./release";
import { reloadWeb } from "./web-release";

export function ReloadNotice() {
  return <FrameUpdateNotice onReload={reloadWeb} />;
}

export class FrameReleaseBoundary extends Component<
  { children: ReactNode },
  { missingChunk: boolean }
> {
  override state = { missingChunk: false };
  static getDerivedStateFromError(error: unknown) {
    if (!isChunkFailure(error)) throw error;
    return { missingChunk: true };
  }
  override render() {
    return this.state.missingChunk ? <ReloadNotice /> : this.props.children;
  }
}
