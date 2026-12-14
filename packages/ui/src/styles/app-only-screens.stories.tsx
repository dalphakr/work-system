import type { Meta, StoryObj } from "@storybook/react-vite";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@work-system/ui/components/ui/table";

const meta = {
  title: "Foundations/App-only screens",
  parameters: { layout: "padded" },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

type AppOnlyScreen = {
  name: string;
  /** Path under apps/web/src and the components that draw the screen. */
  file: string;
  components: string[];
  rules: string;
};

// Screens built directly in apps/web without a packages/ui component. They stay in the app
// until their design has to change; then only that screen moves to packages/ui with stories.
const screens: AppOnlyScreen[] = [
  {
    name: "PR file conflicts",
    file: "features/projects/pull-conflicts.tsx",
    components: ["PullConflicts", "ConflictFile", "ResolveConflictsButton"],
    rules: "03 PR-17, 02 S-61",
  },
  {
    name: "Insert conflict target",
    file: "features/projects/insert-conflict-target.tsx",
    components: ["InsertConflictTarget"],
    rules: "08 DR-21 to DR-23",
  },
  {
    name: "Data review comments (write, save, pending)",
    file: "features/projects/data-review-comments.tsx",
    components: [
      "DataReviewCommentInput",
      "SavedReviewDataComment",
      "PendingDataComment",
    ],
    rules: "08 DR-09 to DR-11",
  },
  {
    name: "PR shares",
    file: "features/projects/shares.tsx",
    components: ["PullShares"],
    rules: "01 T-43",
  },
  {
    name: "Structured Data History Revert Dialog",
    file: "features/structured-data/history-revert-dialog.tsx",
    components: ["HistoryRevertDialog"],
    rules: "08 DH-03",
  },
  {
    name: "Search result rows (threads, channels, people, groups, projects)",
    file: "features/search/results.tsx",
    components: [
      "ThreadRow",
      "ChannelRow",
      "PersonRow",
      "GroupRow",
      "ProjectRow",
    ],
    rules: "05 SR-01 to SR-06",
  },
  {
    name: "Local Agent sidebar, Add agent, Agent settings, Agent thread",
    file: "features/local/agent-screens.tsx",
    components: [
      "AgentSidebar",
      "AddAgentDialog",
      "AgentSettings",
      "AgentThread",
      "CachedThread",
    ],
    rules: "04 1-5, sections 1 and 3",
  },
  {
    name: "Add to project Dialog for an attachment",
    file: "features/local/attachment-project-dialog.tsx",
    components: ["AttachmentProjectDialog"],
    rules: "None in the v0.1 spec",
  },
  {
    name: "Private replies toggle in a public thread ({n} private threads)",
    file: "features/conversations/timeline.tsx",
    components: ["Timeline (inline button)"],
    rules: "01 V-01 to V-03",
  },
];

export const AppOnlyScreens: Story = {
  render: () => (
    <div className="flex max-w-5xl flex-col gap-4">
      <p className="text-paragraph-small text-muted-foreground">
        These screens are built in the app, so they have no story. When one
        needs a design change, move only that screen to packages/ui and add its
        stories.
      </p>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Screen</TableHead>
            <TableHead>App file (apps/web/src)</TableHead>
            <TableHead>Components</TableHead>
            <TableHead>Spec rules</TableHead>
            <TableHead>Note</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {screens.map((screen) => (
            <TableRow key={screen.name}>
              <TableCell className="whitespace-normal">{screen.name}</TableCell>
              <TableCell className="font-mono text-paragraph-mini">
                {screen.file}
              </TableCell>
              <TableCell className="whitespace-normal font-mono text-paragraph-mini">
                {screen.components.join(", ")}
              </TableCell>
              <TableCell>{screen.rules}</TableCell>
              <TableCell className="text-muted-foreground">
                Built in the app, no story
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  ),
};
