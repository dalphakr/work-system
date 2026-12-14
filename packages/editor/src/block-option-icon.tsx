import {
  ChevronsUpDown,
  CodeXml,
  FileText,
  Heading1,
  Heading2,
  Heading3,
  Heading4,
  Heading5,
  Heading6,
  Image,
  Link2,
  List,
  ListChecks,
  ListOrdered,
  MessageSquareWarning,
  Minus,
  Table2,
  TextQuote,
  Type,
} from "lucide-react";

const headings = [Heading1, Heading2, Heading3, Heading4, Heading5, Heading6];

const blockIcons = new Map([
  ["Text", Type],
  ["Bulleted list", List],
  ["Numbered list", ListOrdered],
  ["To-do list", ListChecks],
  ["Quote", TextQuote],
  ["Callout", MessageSquareWarning],
  ["Toggle", ChevronsUpDown],
  ["Code block", CodeXml],
  ["Table", Table2],
  ["Divider", Minus],
  ["image", Image],
  ["link-to-file", Link2],
]);

export function BlockOptionIcon({ id }: { id: string }) {
  const kind = id.slice(id.indexOf(":") + 1);
  const heading = /^(Toggle heading|Heading) ([1-6])$/u.exec(kind);
  if (heading) {
    const Icon = headings[Number(heading[2]) - 1] ?? Type;
    return heading[1] === "Toggle heading" ? (
      <span className="relative inline-flex shrink-0" aria-hidden="true">
        <Icon className="size-4" />
        <ChevronsUpDown className="absolute -right-0.5 bottom-0 size-2 bg-popover" />
      </span>
    ) : (
      <Icon aria-hidden="true" />
    );
  }
  const Icon = blockIcons.get(kind) ?? FileText;
  return <Icon aria-hidden="true" />;
}
