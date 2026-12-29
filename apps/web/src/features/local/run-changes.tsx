import { useQuery } from "@tanstack/react-query";
import {
  NativeSelect,
  NativeSelectOption,
} from "@work-system/ui/components/ui/native-select";
import { LocalChangeDiff } from "@work-system/ui/screens/pr/local-change-diff";
import { TabHeader } from "@work-system/ui/shell/tab-header";
import { FileDiff } from "lucide-react";
import { useState } from "react";
import { z } from "zod";
import type { ScreenProps } from "../../feature";
import {
  FrameHeader,
  frameLayouts,
  useFramePlacement,
} from "../../frame-header";
import { LocalDiffContent } from "../projects/local-change-diff";
import { readLocalPatch } from "../projects/local-patch";
import { change, hasProjectRuntime, localCommand } from "./client";

export const runChangesLocation = z.object({
  threadId: z.uuid(),
  runId: z.uuid(),
  answerId: z.uuid(),
});
const response = z.object({
  projectId: z.string(),
  name: z.string(),
  branch: z.string(),
  changes: z.array(change),
  selected: z.string().nullable(),
  diff: z.string().nullable(),
});

export function RunChangesScreen(
  p: ScreenProps & { run: z.infer<typeof runChangesLocation> },
) {
  const [path, setPath] = useState<string>();
  const layout = frameLayouts(useFramePlacement()).header;
  const q = useQuery({
    queryKey: [
      "run-local-changes",
      p.session.workspace.id,
      p.session.member.id,
      p.run,
      path,
    ],
    queryFn: async () =>
      response.parse(
        await localCommand("local.agent.getRunChanges", {
          ...p.run,
          path,
          expectedMemberId: p.session.member.id,
          expectedWorkspaceId: p.session.workspace.id,
        }),
      ),
    enabled: hasProjectRuntime(),
    networkMode: "always",
    retry: false,
    refetchInterval: 15000,
  });
  const data = q.error ? undefined : q.data;
  const header = (
    <FrameHeader>
      <TabHeader
        layout={layout}
        path={data ? [data.name, data.branch || "Detached HEAD"] : []}
        current={{ label: "Local changes", icon: <FileDiff /> }}
      />
    </FrameHeader>
  );
  if (!hasProjectRuntime())
    return (
      <>
        {header}
        <p role="alert">Open this change on the device that ran the Agent.</p>
      </>
    );
  if (q.error)
    return (
      <LocalChangeDiff
        state="error"
        header={header}
        onRetry={() => void q.refetch()}
      />
    );
  if (!data) return <LocalChangeDiff state="loading" header={header} />;
  const current = data.changes.find((file) => file.path === data.selected);
  if (!current || data.diff === null)
    return <LocalChangeDiff state="empty" header={header} />;
  return (
    <LocalDiffContent
      header={
        <>
          {header}
          {data.changes.length > 1 && (
            <NativeSelect
              aria-label="Changed file"
              value={current.path}
              onChange={(e) => setPath(e.currentTarget.value)}
            >
              {data.changes.map((file) => (
                <NativeSelectOption key={file.path} value={file.path}>
                  {file.path}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          )}
        </>
      }
      connection={p}
      data={{
        change: current,
        files: [readLocalPatch({ path: current.path, diff: data.diff })],
      }}
    />
  );
}
