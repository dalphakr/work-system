import {
  Bug,
  Check,
  CheckCircle,
  CircleHelp,
  ClipboardList,
  FileText,
  Flame,
  Info,
  Lightbulb,
  List,
  MessageSquareQuote,
  Pencil,
  TriangleAlert,
  X,
} from "lucide-react";

const icons = new Map([
  ["note", Pencil],
  ["abstract", ClipboardList],
  ["info", Info],
  ["todo", CheckCircle],
  ["tip", Lightbulb],
  ["success", Check],
  ["question", CircleHelp],
  ["warning", TriangleAlert],
  ["failure", X],
  ["danger", Flame],
  ["bug", Bug],
  ["example", List],
  ["quote", MessageSquareQuote],
]);
export function CalloutIcon({ style }: { style: string }) {
  const Icon = icons.get(style) ?? FileText;
  return <Icon className="work-callout-icon" aria-hidden="true" />;
}
