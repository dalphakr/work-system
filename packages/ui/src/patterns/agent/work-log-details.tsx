import { Button } from "@work-system/ui/components/ui/button";
import {
  CodeBlock,
  CodeBlockContent,
  CodeBlockFooter,
  CodeBlockHeader,
  CodeBlockTitle,
} from "@work-system/ui/components/ui/code-block";
import { FolderIcon } from "lucide-react";
import {
  type ReactNode,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type {
  WorkLogCommandItem,
  WorkLogToolCallItem,
  WorkLogValue,
} from "./work-log";

const outputLineLimit = 200;

const approvalBasis = {
  "not-needed": "Not needed",
  allowed: "Allowed by you",
  "allowed-for-run": "Allowed for this run",
  "always-allowed": "Always allowed",
};

// Find the preview without splitting or copying the entire stream on each delta.
function outputPreviewStart(output: string) {
  let end = output.endsWith("\n") ? output.length - 1 : output.length;
  for (let lines = 0; lines < outputLineLimit; lines++) {
    if (end <= 0) return 0;
    end = output.lastIndexOf("\n", end - 1);
  }
  return end + 1;
}

function CommandOutput({
  output,
  running,
  muted,
}: {
  output: string;
  running: boolean;
  muted: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const id = useId();
  const pre = useRef<HTMLPreElement>(null);
  const following = useRef(running);
  const start = outputPreviewStart(output);
  const visible = expanded ? output : output.slice(start);

  // Stay with new output unless the reader has scrolled back to inspect it.
  useLayoutEffect(() => {
    if (visible && following.current && pre.current) {
      pre.current.scrollTop = pre.current.scrollHeight;
    }
  }, [visible]);

  return (
    <CodeBlock
      size="sm"
      className={muted ? "text-muted-foreground" : undefined}
    >
      <CodeBlockHeader>
        <CodeBlockTitle className={muted ? "text-muted-foreground" : undefined}>
          Output
        </CodeBlockTitle>
      </CodeBlockHeader>
      <CodeBlockContent
        id={id}
        ref={pre}
        aria-label="Command output"
        className="max-h-60"
        onScroll={({ currentTarget }) => {
          const bottom =
            currentTarget.scrollHeight - currentTarget.clientHeight;
          following.current = bottom - currentTarget.scrollTop <= 1;
        }}
      >
        {visible}
      </CodeBlockContent>
      {start > 0 && (
        <CodeBlockFooter className="justify-between">
          <span className="text-xs">
            {expanded ? "Full output" : "Last 200 lines"}
          </span>
          <Button
            variant="ghost"
            size="xs"
            aria-controls={id}
            aria-expanded={expanded}
            onClick={() => {
              following.current = expanded;
              if (!expanded && pre.current) pre.current.scrollTop = 0;
              setExpanded(!expanded);
            }}
          >
            {expanded ? "Show last 200 lines" : "Show full output"}
          </Button>
        </CodeBlockFooter>
      )}
    </CodeBlock>
  );
}

export function CommandDetails({
  item,
  running,
  muted,
}: {
  item: WorkLogCommandItem;
  running: boolean;
  muted: boolean;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <CodeBlock
        size="sm"
        className={muted ? "text-muted-foreground" : undefined}
      >
        {item.cwd && (
          <CodeBlockHeader className="items-start">
            <FolderIcon aria-hidden className="size-3.5 shrink-0" />
            <span className="min-w-0 font-mono text-xs wrap-anywhere">
              <span className="sr-only">Working directory </span>
              {item.cwd}
            </span>
          </CodeBlockHeader>
        )}
        <CodeBlockContent wrap aria-label="Command" className="max-h-60">
          {item.command}
        </CodeBlockContent>
      </CodeBlock>
      {item.output && (
        <CommandOutput output={item.output} running={running} muted={muted} />
      )}
    </div>
  );
}

export function WorkLogPayload({
  label,
  value,
  muted = false,
}: {
  label: string;
  value: WorkLogValue;
  muted?: boolean;
}) {
  return (
    <CodeBlock
      size="sm"
      className={muted ? "text-muted-foreground" : undefined}
    >
      <CodeBlockHeader>
        <CodeBlockTitle className={muted ? "text-muted-foreground" : undefined}>
          {label}
        </CodeBlockTitle>
      </CodeBlockHeader>
      <CodeBlockContent aria-label={label} className="max-h-60" wrap>
        {typeof value === "string" ? value : JSON.stringify(value, null, 2)}
      </CodeBlockContent>
    </CodeBlock>
  );
}

export function DetailList({
  rows,
  muted = false,
}: {
  rows: readonly { label: string; value?: ReactNode }[];
  muted?: boolean;
}) {
  return (
    <dl
      className={`flex flex-col gap-1 ${muted ? "text-muted-foreground" : "text-foreground"}`}
    >
      {rows
        .filter((row) => row.value != null && row.value !== "")
        .map((row) => (
          <div key={row.label} className="flex flex-wrap gap-x-4">
            <dt className="w-28 shrink-0 text-muted-foreground">{row.label}</dt>
            <dd className="min-w-0 flex-1 whitespace-pre-wrap wrap-anywhere">
              {row.value}
            </dd>
          </div>
        ))}
    </dl>
  );
}

export function ToolCallDetails({
  item,
  muted,
}: {
  item: WorkLogToolCallItem;
  muted: boolean;
}) {
  const progress =
    typeof item.progress === "string"
      ? item.progress
      : item.progress?.join("\n");
  const resultIsError =
    item.error === undefined && (item.failed || item.status === "failed");
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <DetailList
        muted={muted}
        rows={[
          { label: "Server", value: item.server },
          { label: "Tool", value: item.tool },
          { label: "Target", value: item.target },
        ]}
      />
      {item.arguments !== undefined && (
        <WorkLogPayload label="Input" value={item.arguments} muted={muted} />
      )}
      {item.confirmation?.effect !== undefined && (
        <WorkLogPayload label="Effect" value={item.confirmation.effect} />
      )}
      {item.confirmation && (
        <DetailList
          rows={[
            { label: "Reason", value: item.confirmation.reason },
            {
              label: "Approval",
              value: approvalBasis[item.confirmation.approval],
            },
          ]}
        />
      )}
      {progress && (
        <DetailList
          muted={muted}
          rows={[
            { label: "Progress", value: <span role="status">{progress}</span> },
          ]}
        />
      )}
      {item.result !== undefined && (
        <WorkLogPayload
          label={resultIsError ? "Error" : "Result"}
          value={item.result}
          muted={muted}
        />
      )}
      {item.error !== undefined && (
        <WorkLogPayload label="Error" value={item.error} />
      )}
    </div>
  );
}
