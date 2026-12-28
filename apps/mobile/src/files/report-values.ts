import { groupDigits } from "../data/values";

export function numericResult(column: { kind: string; name: string }) {
  return column.kind === "number" && !/(^|_)id$/i.test(column.name);
}

export function resultText(
  column: { kind: string; name: string },
  text: string,
) {
  return numericResult(column) ? groupDigits(text) : text;
}

export function resultHeading(name: string) {
  if (name.length <= 10) return [name];
  let split = 0;
  for (let i = 0; i < name.length; i++) {
    if (
      name[i] === "_" &&
      Math.abs(i + 1 - name.length / 2) < Math.abs(split - name.length / 2)
    )
      split = i + 1;
  }
  return split ? [name.slice(0, split), name.slice(split)] : [name];
}

export function resultAge(timestamp: string, now = Date.now()) {
  const minutes = Math.floor((now - Date.parse(timestamp)) / 60000);
  if (minutes < 1) return "Just now";
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)} hr ago`;
  return new Date(timestamp).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}
