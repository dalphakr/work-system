import { Spinner } from "@work-system/ui/components/ui/spinner";
import { useEffect, useRef } from "react";

/** Asks for the next page when it scrolls into view, and shows a Spinner while it loads. */
export function LoadMore({
  loading,
  onLoadMore,
  label,
}: {
  loading: boolean;
  onLoadMore?: () => void;
  /** Accessible name of the Spinner, such as `Loading more notifications`. */
  label: string;
}) {
  const sentinel = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const element = sentinel.current;
    if (element === null || loading || onLoadMore === undefined) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) onLoadMore();
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [loading, onLoadMore]);

  return (
    <div ref={sentinel} className="flex justify-center py-4">
      {loading && <Spinner aria-label={label} />}
    </div>
  );
}
