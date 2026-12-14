import { historyAccessChanged } from "../../history-access";
import { noticeRefresh } from "../../notification-delivery";
import { savedWidgetReleaseChanged } from "./saved-widget";

export function watchSavedWidget(
  installedId: () => string | undefined,
  invalidate: () => void,
  releaseChanged = invalidate,
) {
  function changed(event: Event) {
    if (
      event instanceof CustomEvent &&
      (!installedId() || event.detail === installedId())
    )
      releaseChanged();
  }
  function threadUpdated(event: Event) {
    if (event instanceof CustomEvent && event.detail === "thread.updated")
      invalidate();
  }
  window.addEventListener(historyAccessChanged, invalidate);
  window.addEventListener("work-system:reconnected", invalidate);
  window.addEventListener(savedWidgetReleaseChanged, changed);
  window.addEventListener(noticeRefresh, threadUpdated);
  return () => {
    window.removeEventListener(historyAccessChanged, invalidate);
    window.removeEventListener("work-system:reconnected", invalidate);
    window.removeEventListener(savedWidgetReleaseChanged, changed);
    window.removeEventListener(noticeRefresh, threadUpdated);
  };
}
