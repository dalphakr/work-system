import { confirmFrameCloses } from "./app-exit.ts";
import { close, current, type Layout, samePlace } from "./layout.ts";

export function requestFrameCloses(
  target: EventTarget,
  state: Layout,
  frameIds: readonly string[],
  edit: (update: (layout: Layout) => void) => void,
) {
  const frames = frameIds.flatMap((id) => {
    const frame = state.frames[id];
    if (!frame) return [];
    const drawer = state.drawers[id];
    const owner = state.tabs.find((tab) => tab.panes.includes(id))?.id;
    return [
      {
        id,
        place: current(frame),
        drawer,
        owner,
        drawerPlace:
          drawer && state.frames[drawer]
            ? current(state.frames[drawer])
            : undefined,
      },
    ];
  });
  if (!frames.length) return;
  const guards = frames.flatMap(({ id, drawer }) =>
    drawer ? [id, drawer] : [id],
  );
  confirmFrameCloses(target, guards, (approved) => {
    if (!approved) return;
    edit((layout) => {
      // A delayed discard must still refer to the selected frames and their original drawers.
      for (const { id, place, drawer, owner, drawerPlace } of frames) {
        const live = layout.frames[id];
        const liveDrawer = drawer && layout.frames[drawer];
        if (
          !live ||
          !samePlace(current(live), place) ||
          layout.drawers[id] !== drawer ||
          (owner &&
            !layout.tabs.some(
              (tab) => tab.id === owner && tab.panes.includes(id),
            )) ||
          (drawerPlace &&
            (!liveDrawer || !samePlace(current(liveDrawer), drawerPlace)))
        )
          return;
      }
      for (const { id } of frames) close(layout, id);
    });
  });
}

export function requestFrameClose(
  target: EventTarget,
  state: Layout,
  frameId: string,
  edit: (update: (layout: Layout) => void) => void,
) {
  requestFrameCloses(target, state, [frameId], edit);
}
