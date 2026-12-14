import type { ScreenProps } from "../../feature";
import { GitHubSettings } from "../projects/github";

export function GitHubAccount(props: ScreenProps) {
  return (
    <section aria-label="GitHub account" className="[&>section]:p-0">
      <GitHubSettings {...props} location={{ kind: "github" }} />
    </section>
  );
}
