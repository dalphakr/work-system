import {
  CircleAlertIcon,
  CloudOffIcon,
  LoaderCircleIcon,
  TriangleAlertIcon,
} from "lucide-react";
import type { ReactNode } from "react";
import { duration } from "./transcription";

export function StatusPanel({
  title,
  durationMs,
  icon,
  modelName,
  reason,
  error,
  step,
  children,
}: {
  title: string;
  durationMs: number;
  icon?: "loading" | "partial" | "offline" | "error";
  modelName?: string;
  reason?: string;
  error?: string;
  step?: number;
  children?: ReactNode;
}) {
  const Icon =
    step || icon === "loading"
      ? LoaderCircleIcon
      : icon === "partial"
        ? TriangleAlertIcon
        : icon === "offline"
          ? CloudOffIcon
          : icon === "error"
            ? CircleAlertIcon
            : undefined;
  return (
    <section
      className="tx-receipt"
      aria-label="Recording status"
      aria-description={modelName}
    >
      <div className="tx-ready">
        <div role={icon === "error" ? "alert" : "status"} aria-atomic="true">
          <div className="tx-identity">
            {Icon && (
              <Icon
                size={16}
                aria-hidden
                className={
                  Icon === LoaderCircleIcon
                    ? "spin"
                    : icon === "partial"
                      ? "tx-partial"
                      : icon === "error"
                        ? "tx-error"
                        : undefined
                }
              />
            )}
            <b>{title}</b>
            <span className="tx-duration">{duration(durationMs)}</span>
          </div>
          {reason && <p className="tx-reason">{reason}</p>}
          {error && (
            <p role="alert" className="tx-error">
              {error}
            </p>
          )}
        </div>
        {step ? (
          <div className="tx-step">
            <span aria-hidden>
              {[1, 2, 3].map((n) => (
                <span
                  className="tx-milestone"
                  key={n}
                  data-pass={n < step || undefined}
                  data-current={n === step || undefined}
                />
              ))}
            </span>
            <span>{step} of 3</span>
          </div>
        ) : (
          children
        )}
      </div>
    </section>
  );
}
