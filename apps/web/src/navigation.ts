import type { ElementKind, NavigateOptions, OpenTarget } from "./feature";
export type Area =
  | "main"
  | "mainSplitLeft"
  | "mainSplitRight"
  | "floating"
  | "drawer";
export type Gesture = ElementKind | "longPress";
export type Action = keyof typeof targets;
const targets = {
  newTab: "new-tab",
  split: "split",
  inPlace: "current",
  drawer: "drawer",
  floating: "floating",
  none: undefined,
} satisfies Record<string, OpenTarget | undefined>;
export function defaultAction(area: Area, gesture: Gesture): Action {
  if (gesture === "longPress") return area === "drawer" ? "none" : "drawer";
  if (area === "floating") return gesture === "thread" ? "inPlace" : "newTab";
  if (area === "drawer") return "inPlace";
  if (gesture === "button") return "newTab";
  if (gesture === "thread")
    return area === "mainSplitRight" ? "inPlace" : "split";
  return area === "main" ? "split" : "newTab";
}
/** Select a destination before considering a matching standalone tab. */
export function openingPolicy(
  area: Area,
  options: NavigateOptions,
  postedFile: boolean,
  preferences: Readonly<Record<string, Action>>,
): {
  target: OpenTarget | undefined;
  reuseStandalone: boolean;
  preserveAttachmentPosition?: true;
} {
  if (options.target) return { target: options.target, reuseStandalone: false };
  const gesture = options.gesture ?? options.element ?? "button";
  const mainList = area === "main" || area === "mainSplitLeft";
  const attachment = gesture === "file" && postedFile;
  if (attachment && mainList)
    return {
      target: "split",
      reuseStandalone: false,
      preserveAttachmentPosition: true,
    };

  const saved = preferences[`${area}.${gesture}`];
  let action = defaultAction(area, gesture);
  let localDestination =
    area === "drawer" || (area === "floating" && gesture === "thread");
  if (area === "drawer" && attachment) {
    // Posted files retain their S-61 placement outside the two main list positions.
    action = "split";
    localDestination = false;
  } else if (
    area === "floating" &&
    gesture === "link" &&
    options.intent === "bodyThreadReference"
  ) {
    action = "drawer";
    localDestination = true;
  } else if (
    gesture === "button" &&
    options.intent === "schemaTable" &&
    (mainList || area === "mainSplitRight")
  ) {
    action = mainList ? "split" : "inPlace";
    localDestination = true;
  }
  const target = targets[saved ?? action];
  if (area === "drawer" && (gesture === "longPress" || target === "drawer"))
    return { target: undefined, reuseStandalone: false };
  return {
    target,
    reuseStandalone: !options.gesture && !localDestination,
  };
}
