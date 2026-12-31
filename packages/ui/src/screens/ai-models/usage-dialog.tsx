import { Button } from "@work-system/ui/components/ui/button";
import {
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@work-system/ui/components/ui/dialog";
import { Field, FieldLabel } from "@work-system/ui/components/ui/field";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@work-system/ui/components/ui/input-group";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@work-system/ui/components/ui/select";
import { Skeleton } from "@work-system/ui/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@work-system/ui/components/ui/table";
import { LoadErrorEmpty } from "@work-system/ui/screens/structured-data/structured-data-states";
import { type ReactNode, useId } from "react";
import type { AIModelLimit } from "./models-screen";

export type UsagePeriod = "this-month" | "last-30-days";

/** What the model was called for (v0.1 04, rule 12-10). */
export type UsagePurpose =
  | "agent_run"
  | "channel_context"
  | "thread_context"
  | "transcription"
  | "issue_title"
  | "pr_description"
  | "pr_summary"
  | "conflict_resolution";

const purposeLabels: Record<UsagePurpose, string> = {
  agent_run: "Agent run",
  channel_context: "Channel context",
  thread_context: "Thread context",
  transcription: "Transcription",
  issue_title: "Issue title",
  pr_description: "PR description",
  pr_summary: "PR summary",
  conflict_resolution: "Conflict resolution",
};

export interface UsageByPurpose {
  purpose: UsagePurpose;
  calls: number;
  /** Leave the token counts out when the harness didn't report them (rule 12-10). */
  inputTokens?: number;
  outputTokens?: number;
}

export interface UsageRecord {
  id: string;
  /** For example `Nov 19, 3:42 PM`. */
  time: string;
  purpose: UsagePurpose;
  /** The model identifier recorded for this call. */
  modelId?: string;
  /** The thread, channel, or pull request it worked on, for example `PRA-001`. */
  target?: string;
  /** Empty for server tasks without a member, such as the daily channel context update. */
  member?: string;
}

interface UsageDetailsProps {
  period: UsagePeriod;
  onPeriodChange?: (period: UsagePeriod) => void;
  limits: ReadonlyArray<AIModelLimit>;
  /** The owner of an API key or local LLM model edits the monthly token limit (rule 12-11). */
  monthlyLimit?: {
    value: string;
    onValueChange: (value: string) => void;
    onSave: () => void;
  };
  byPurpose: ReadonlyArray<UsageByPurpose>;
  /** The last 50 calls, newest first. */
  records: ReadonlyArray<UsageRecord>;
  onOpenTarget?: (record: UsageRecord) => void;
}

export type UsageDialogContentProps = {
  /** The AI Model, for example `ChatGPT · jinsu@teamname.com`. */
  aiModel: string;
} & (
  | ({ state?: "ready" } & UsageDetailsProps)
  | { state: "loading" }
  | { state: "error"; onRetry: () => void }
);

const periodItems: ReadonlyArray<{ value: UsagePeriod; label: string }> = [
  { value: "this-month", label: "This month" },
  { value: "last-30-days", label: "Last 30 days" },
];

function tokens(count?: number) {
  return count === undefined ? "Not reported" : count.toLocaleString("en-US");
}

const countColumns = ["Calls", "Input tokens", "Output tokens"];

function UsageByPurposeHeader() {
  return (
    <TableHeader>
      <TableRow>
        <TableHead>Use</TableHead>
        {countColumns.map((column) => (
          <TableHead key={column} className="text-right">
            {column}
          </TableHead>
        ))}
      </TableRow>
    </TableHeader>
  );
}

function UsageTableSkeleton() {
  return (
    <div role="status" aria-label="Loading usage">
      <Table aria-busy="true" aria-label="Usage by purpose">
        <UsageByPurposeHeader />
        <TableBody aria-hidden="true">
          {["first", "second", "third"].map((row) => (
            <TableRow key={row}>
              <TableCell>
                <Skeleton className="h-4 w-24" />
              </TableCell>
              {countColumns.map((column) => (
                <TableCell key={column}>
                  <Skeleton className="ml-auto h-4 w-12" />
                </TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

/** Usage Dialog of an AI Model: its limits and what it was called for. Figma has no design for it yet. */
export function UsageDialogContent(props: UsageDialogContentProps) {
  const limitFieldId = useId();
  let content: ReactNode;
  if (props.state === "loading") {
    content = <UsageTableSkeleton />;
  } else if (props.state === "error") {
    content = (
      <LoadErrorEmpty
        message="Couldn't load usage."
        onRetry={props.onRetry}
        className="min-h-40"
      />
    );
  } else {
    const {
      period,
      onPeriodChange,
      limits,
      monthlyLimit,
      byPurpose,
      records,
      onOpenTarget,
    } = props;
    const hasModelIds = records.some((record) => Boolean(record.modelId));
    content = (
      <>
        <div className="flex flex-col gap-1 text-sm">
          {limits.map((limit) => (
            <div key={limit.label} className="flex gap-4">
              <span className="w-32 shrink-0 text-muted-foreground">
                {limit.label}
              </span>
              <span className="min-w-0">{limit.value}</span>
            </div>
          ))}
        </div>
        {monthlyLimit && (
          <Field orientation="horizontal">
            <FieldLabel htmlFor={limitFieldId} className="w-32 flex-none">
              Monthly limit
            </FieldLabel>
            <InputGroup className="w-56">
              <InputGroupInput
                id={limitFieldId}
                inputMode="numeric"
                value={monthlyLimit.value}
                onChange={(event) =>
                  monthlyLimit.onValueChange(event.target.value)
                }
              />
              <InputGroupAddon align="inline-end">tokens</InputGroupAddon>
            </InputGroup>
            <Button variant="outline" onClick={monthlyLimit.onSave}>
              Save
            </Button>
          </Field>
        )}
        <Select
          items={periodItems}
          value={period}
          onValueChange={(value) => {
            const item = periodItems.find(
              (candidate) => candidate.value === value,
            );
            if (item) onPeriodChange?.(item.value);
          }}
        >
          <SelectTrigger aria-label="Period" className="w-40">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              {periodItems.map((item) => (
                <SelectItem key={item.value} value={item.value}>
                  {item.label}
                </SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
        {byPurpose.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted-foreground">
            No usage in this period
          </p>
        ) : (
          <>
            <Table>
              <UsageByPurposeHeader />
              <TableBody>
                {byPurpose.map((row) => (
                  <TableRow key={row.purpose}>
                    <TableCell className="whitespace-normal">
                      {purposeLabels[row.purpose]}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {row.calls.toLocaleString("en-US")}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {tokens(row.inputTokens)}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {tokens(row.outputTokens)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            <div className="flex flex-col gap-2">
              <span className="text-sm font-medium">Recent</span>
              <Table aria-label="Recent records">
                <TableHeader>
                  <TableRow>
                    <TableHead>Time</TableHead>
                    <TableHead>Use</TableHead>
                    {hasModelIds && <TableHead>Model</TableHead>}
                    <TableHead>Target</TableHead>
                    <TableHead>Member</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {records.map((record) => (
                    <TableRow key={record.id}>
                      <TableCell className="text-muted-foreground">
                        {record.time}
                      </TableCell>
                      <TableCell className="whitespace-normal">
                        {purposeLabels[record.purpose]}
                      </TableCell>
                      {hasModelIds && (
                        <TableCell className="max-w-48 wrap-anywhere whitespace-normal font-mono text-xs">
                          {record.modelId}
                        </TableCell>
                      )}
                      <TableCell className="max-w-40 whitespace-normal">
                        {record.target ? (
                          <Button
                            variant="link"
                            size="sm"
                            title={record.target}
                            className="line-clamp-2 h-auto max-w-full p-0 text-left wrap-anywhere whitespace-normal"
                            onClick={() => onOpenTarget?.(record)}
                          >
                            {record.target}
                          </Button>
                        ) : record.purpose === "transcription" ? (
                          <span className="text-muted-foreground">Private</span>
                        ) : null}
                      </TableCell>
                      <TableCell>{record.member}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          </>
        )}
      </>
    );
  }

  return (
    <DialogContent className="sm:w-11/12 sm:max-w-2xl">
      <DialogHeader>
        <DialogTitle>Usage</DialogTitle>
        <DialogDescription>{props.aiModel}</DialogDescription>
      </DialogHeader>
      {/* shrink-0 keeps the tables, which scroll sideways, from being squeezed by the column. */}
      <DialogBody className="flex max-h-120 flex-col gap-6 overflow-y-auto *:shrink-0">
        {content}
      </DialogBody>
    </DialogContent>
  );
}
