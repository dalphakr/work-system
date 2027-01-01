import { duration } from "@work-system/ui/patterns/transcription/format";
import {
  CircleAlert,
  CloudOff,
  LoaderCircle,
  TriangleAlert,
} from "lucide-react";
import type { ReactNode } from "react";
import "./posts.css";

export function RecordingStatus({
  title,
  organize,
  modelName,
  durationMs,
  reason,
  error,
  icon,
  step,
  children,
}: {
  title: string;
  organize?: boolean;
  modelName?: string;
  durationMs: number;
  reason?: string;
  error?: string;
  icon?: "loading" | "error" | "offline" | "partial";
  step?: number;
  children?: ReactNode;
}) {
  const Icon =
    step || icon === "loading"
      ? LoaderCircle
      : icon === "error"
        ? CircleAlert
        : icon === "offline"
          ? CloudOff
          : icon === "partial"
            ? TriangleAlert
            : undefined;
  return (
    <section
      className="recording-post"
      aria-label="Recording status"
      aria-description={modelName}
    >
      <div
        className="recording-surface"
        data-transcription={organize ? "organize" : undefined}
      >
        <div
          role={icon === "error" ? "alert" : "status"}
          aria-atomic="true"
          className="min-w-0 wrap-anywhere"
        >
          <div className="recording-identity">
            {Icon && (
              <Icon
                aria-hidden
                size={16}
                strokeWidth={1.75}
                className={
                  Icon === LoaderCircle
                    ? "motion-safe:animate-spin"
                    : icon === "error"
                      ? "text-destructive"
                      : icon === "partial"
                        ? "text-badge-amber-foreground"
                        : undefined
                }
              />
            )}
            <span className="font-medium">{title}</span>
            <span className="recording-duration">
              {durationMs > 0 && durationMs < 1000
                ? "<1 s"
                : duration(durationMs)}
            </span>
          </div>
          {reason && (
            <div
              className={
                Icon
                  ? "mt-1 ml-6 text-muted-foreground"
                  : "mt-1 text-muted-foreground"
              }
            >
              {reason}
            </div>
          )}
          {error && (
            <p role="alert" className="mt-1 text-destructive">
              {error}
            </p>
          )}
        </div>
        {step ? (
          <div className="recording-step">
            <span className="flex flex-1 gap-1" aria-hidden>
              {[1, 2, 3].map((n) => (
                <span
                  key={n}
                  className={`h-1 flex-1 rounded-full ${n < step ? "bg-foreground" : n === step ? "bg-muted-foreground" : "bg-input"}`}
                />
              ))}
            </span>
            <span>
              <span className="sr-only">Step </span>
              {step} of 3
            </span>
          </div>
        ) : (
          children
        )}
      </div>
    </section>
  );
}
