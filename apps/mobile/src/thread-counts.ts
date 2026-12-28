// Only a complete visible list or an explicit viewer total can supply a
// number. An omitted total after the read is distinct from an ongoing read.
export function sectionCount(
  status: "pending" | "success" | "error",
  visible: number,
  hasMore = false,
  viewerTotal?: number,
): number | "loading" | undefined {
  if (status === "pending") return "loading";
  if (status === "error") return;
  if (!hasMore) return visible;
  if (viewerTotal !== undefined && viewerTotal > visible) return viewerTotal;
}

export function countLabel(
  label: string,
  count: ReturnType<typeof sectionCount>,
) {
  if (count === "loading") return `${label}, count loading`;
  if (count !== undefined) return `${label} ${count}`;
}
