import { GitBranch } from "lucide-react";
import { lazy, Suspense } from "react";
import type { ScreenDefinition, ScreenProps } from "../../feature";
import { isIPad } from "../platform";

const GitWorkspace = lazy(() => import("./workspace"));

export const repositoryScreen: ScreenDefinition = {
  kind: "ipad-repository",
  title: "Git",
  icon: GitBranch,
  keepMounted: true,
  component(p: ScreenProps) {
    if (!isIPad()) return null;
    return (
      <Suspense
        fallback={
          <p role="status" className="p-4">
            Loading Git…
          </p>
        }
      >
        <GitWorkspace
          {...p}
          key={JSON.stringify([
            p.session.workspace.id,
            p.session.member.id,
            p.location.id,
          ])}
        />
      </Suspense>
    );
  },
};
