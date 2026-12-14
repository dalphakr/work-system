/** Run editor save/discard guards in order. Each editor can resolve its request once. */
export function confirmFrameCloses(
  target: EventTarget,
  frames: readonly string[],
  onFinish: (approved: boolean) => void,
  onWait: () => void = () => {},
) {
  let index = 0;
  let finished = false;
  function finish(approved: boolean) {
    if (finished) return;
    finished = true;
    onFinish(approved);
  }
  function next() {
    while (index < frames.length) {
      const frameId = frames[index++];
      let dispatching = true;
      let decision: boolean | undefined;
      function decide(approved: boolean) {
        if (decision !== undefined || finished) return;
        decision = approved;
        if (!dispatching) {
          if (approved) next();
          else finish(false);
        }
      }
      const clean = target.dispatchEvent(
        new CustomEvent("work-system:before-close-frame", {
          cancelable: true,
          detail: {
            frameId,
            close: () => decide(true),
            cancel: () => decide(false),
          },
        }),
      );
      dispatching = false;
      if (!clean) {
        onWait();
        if (decision === false) {
          finish(false);
          return;
        }
        if (decision === undefined) return;
      } else {
        // A listener that allowed an immediate close cannot veto it later.
        decision = true;
      }
    }
    finish(true);
  }
  next();
}

/**
 * Ask the same mounted editors as a tab close, without removing their frames.
 * An asynchronous confirmQuit, such as running agents on this device (04 3-11),
 * holds the exit from the start and asks after the editors agree.
 */
export function guardAppExit(
  target: EventTarget,
  frames: readonly string[],
  event: Event,
  flush: () => void,
  allowUnload: () => boolean = () => true,
  confirmQuit?: () => Promise<boolean>,
) {
  if (
    !(event instanceof CustomEvent) ||
    event.defaultPrevented ||
    !event.cancelable ||
    typeof event.detail?.finish !== "function"
  )
    return;
  const onFinish = event.detail.finish;
  let waiting = false;
  function wait() {
    if (waiting) return;
    waiting = true;
    event.preventDefault();
  }
  function finish(proceed: boolean) {
    if (proceed) flush();
    if (waiting) onFinish(proceed);
  }
  if (confirmQuit) wait();
  confirmFrameCloses(
    target,
    frames,
    (approved) => {
      if (!approved || !confirmQuit)
        return finish(approved && (!waiting || allowUnload()));
      confirmQuit().then(
        (quit) => finish(quit && allowUnload()),
        () => finish(false),
      );
    },
    wait,
  );
}
