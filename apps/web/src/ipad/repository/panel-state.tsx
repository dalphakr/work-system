import type { UseQueryResult } from "@tanstack/react-query";
import { Empty } from "@work-system/ui/components/ui/empty";
import { LoadErrorEmpty } from "@work-system/ui/screens/structured-data/structured-data-states";
import { type ReactNode, useState } from "react";
import { msg } from "../../features/local/client";

const panel =
  "flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto overscroll-contain";
const state = "my-auto flex-none justify-start wrap-anywhere";

export function PanelMessage({
  message,
  role,
  children,
}: {
  message: string;
  role?: "status" | "alert";
  children?: ReactNode;
}) {
  return (
    <div className={panel}>
      <Empty role={role} className={state}>
        <p className="max-w-sm text-sm">{message}</p>
        {children}
      </Empty>
    </div>
  );
}

export function PanelLoad({
  query,
  children,
}: {
  query: Pick<UseQueryResult, "error" | "isError" | "isPending" | "refetch">;
  children: ReactNode;
}) {
  // A retry without cached data clears the query error until the response arrives.
  const [retryMessage, setRetryMessage] = useState<string>();
  const message = query.isError
    ? msg(query.error)
    : query.isPending
      ? retryMessage
      : undefined;
  if (message === undefined) return children;
  return (
    <div className={panel} aria-busy={retryMessage !== undefined}>
      <LoadErrorEmpty
        className={state}
        message={message}
        onRetry={() => {
          if (retryMessage !== undefined) return;
          setRetryMessage(message);
          void query.refetch().finally(() => setRetryMessage(undefined));
        }}
      />
    </div>
  );
}
