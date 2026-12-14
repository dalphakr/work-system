import type { ScreenProps } from "../../feature";
import { Timeline } from "../conversations/timeline";

export function IssueDetail(p: ScreenProps) {
  return <Timeline {...p} location={{ ...p.location, kind: "thread" }} />;
}
