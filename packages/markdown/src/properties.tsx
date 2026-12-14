import { useMemo, useState } from "react";
import {
  editProperty,
  type MarkdownProperty,
  markdownProperties,
} from "./frontmatter";

function Value({
  row,
  change,
}: {
  row: MarkdownProperty;
  change: (value: string) => boolean;
}) {
  const [draft, setDraft] = useState<{ text: string; invalid: boolean }>();
  return (
    <textarea
      aria-label={row.key}
      aria-invalid={draft?.invalid || undefined}
      rows={Math.max(1, (draft?.text ?? row.value).split("\n").length)}
      value={draft?.text ?? row.value}
      onChange={(event) => {
        const text = event.currentTarget.value;
        setDraft({ text, invalid: !change(text) });
      }}
      onBlur={() => setDraft(undefined)}
      onKeyDown={(event) => {
        if (event.key === "Escape") event.currentTarget.blur();
      }}
    />
  );
}

export function Properties({
  raw,
  onChange,
}: {
  raw: string;
  onChange?: (source: string) => void;
}) {
  const rows = useMemo(() => markdownProperties(raw), [raw]);
  if (!rows) return <pre className="work-markdown-raw">{raw}</pre>;
  return (
    <details className="work-markdown-properties" open>
      <summary>Properties</summary>
      <table>
        <tbody>
          {rows.map((row) => (
            <tr key={row.key}>
              <th scope="row">{row.key}</th>
              <td>
                {onChange ? (
                  <Value
                    row={row}
                    change={(value) => {
                      const next = editProperty(raw, rows, row, value);
                      if (next === undefined) return false;
                      if (next !== raw) onChange(next);
                      return true;
                    }}
                  />
                ) : (
                  row.value
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </details>
  );
}
