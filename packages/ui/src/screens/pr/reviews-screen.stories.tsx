import type { Meta, StoryObj } from "@storybook/react-vite";
import {
  ContextMenu,
  ContextMenuTrigger,
} from "@work-system/ui/components/ui/context-menu";
import {
  formatExactDateTime,
  relativeTime,
} from "@work-system/ui/lib/date-time";
import { PullRequestRow } from "@work-system/ui/patterns/pr/pull-request-row";
import { IssuesWindow } from "@work-system/ui/screens/my-issues/my-issues.fixtures";
import { channelTab } from "@work-system/ui/shell/stories/fixtures";
import type { ShellTab } from "@work-system/ui/shell/tab";
import { TabFrame } from "@work-system/ui/shell/tab-frame";
import { TabHeader } from "@work-system/ui/shell/tab-header";
import { GitPullRequestIcon } from "lucide-react";
import { type MouseEvent, useState } from "react";
import { expect, fn, waitFor, within } from "storybook/test";
import {
  createdGroups,
  reviewsCounts,
  toReviewGroups,
} from "./reviews.fixtures";
import {
  PullRequestContextMenuContent,
  ReviewsScreen,
  type ReviewsScreenProps,
  type ReviewsSection,
} from "./reviews-screen";

const meta = {
  title: "Screens/Reviews",
  component: ReviewsScreen,
  parameters: { layout: "fullscreen" },
  args: { section: "to-review", content: { state: "loading" } },
} satisfies Meta<typeof ReviewsScreen>;

export default meta;
type Story = StoryObj<typeof meta>;

const reviewsTab: ShellTab = {
  id: "reviews",
  title: "Reviews",
  icon: <GitPullRequestIcon />,
};

/** Reviews in the window, with the To review and Created tabs wired to example data. */
function Reviews(
  props: Partial<ReviewsScreenProps> & { initialSection?: ReviewsSection },
) {
  const { initialSection = "to-review", ...rest } = props;
  const [section, setSection] = useState<ReviewsSection>(initialSection);
  return (
    <IssuesWindow
      selected={{ kind: "reviews" }}
      tabs={[channelTab, reviewsTab]}
      activeTabId={reviewsTab.id}
    >
      <TabFrame>
        <ReviewsScreen
          header={
            <TabHeader
              layout="wide"
              path={[]}
              current={{ label: "Reviews", icon: <GitPullRequestIcon /> }}
            />
          }
          section={section}
          onSectionChange={setSection}
          content={{
            state: "ready",
            counts: reviewsCounts,
            groups: section === "to-review" ? toReviewGroups : createdGroups,
          }}
          renderContextMenu={() => <PullRequestContextMenuContent />}
          {...rest}
        />
      </TabFrame>
    </IssuesWindow>
  );
}

/** To review: pull requests waiting for the viewer's review, then the ones they reviewed. */
export const ToReview: Story = { render: () => <Reviews /> };

export const ToReview480: Story = {
  render: () => <Reviews />,
  globals: { viewport: { value: "narrow", isRotated: false } },
};

const activityAt = new Date(2024, 0, 9, 15, 42);
const lastActivity = relativeTime(activityAt, new Date(2024, 0, 9, 17, 42));
const lastActivityTitle = formatExactDateTime(activityAt);
const openReview = fn((event: MouseEvent<HTMLElement>) =>
  event.preventDefault(),
);

export const PreciseTimestamps: Story = {
  render: () => (
    <ul className="max-w-310.5 p-4">
      {toReviewGroups[0]?.pullRequests.map((pr, index) => (
        <PullRequestRow
          key={pr.id}
          href={`#${pr.id}`}
          onOpen={openReview}
          pullRequest={
            index === 0 ? { ...pr, lastActivity, lastActivityTitle } : pr
          }
        />
      ))}
    </ul>
  ),
  play: async ({ canvas, canvasElement, userEvent }) => {
    openReview.mockClear();
    const doc = canvasElement.ownerDocument;
    const page = within(doc.body);
    const time = canvas.getByRole("link", { name: lastActivity });
    const title = canvas.getByRole("link", {
      name: "Show retry status in the payments dashboard",
    });
    await expect(time).toHaveAttribute("href", title.getAttribute("href"));
    await expect(canvas.getByText("5h").tabIndex).toBe(-1);

    time.scrollIntoView({ block: "nearest" });
    const { left, top, width, height } = time.getBoundingClientRect();
    await expect(doc.elementFromPoint(left + width / 2, top + height / 2)).toBe(
      time,
    );
    await userEvent.hover(time);
    await expect(await page.findByRole("tooltip")).toHaveTextContent(
      lastActivityTitle,
    );
    await userEvent.keyboard("{Escape}");
    await userEvent.unhover(time);
    await waitFor(() => expect(page.queryByRole("tooltip")).toBeNull());

    title.focus();
    await userEvent.tab();
    await expect(time).toHaveFocus();
    await expect(await page.findByRole("tooltip")).toHaveTextContent(
      lastActivityTitle,
    );
    await expect(time).toHaveAccessibleDescription(lastActivityTitle);
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(page.queryByRole("tooltip")).toBeNull());
    await expect(time).toHaveFocus();
    await expect(openReview).not.toHaveBeenCalled();
    await userEvent.click(time);
    await expect(openReview).toHaveBeenCalledTimes(1);
  },
};

/** Created: the viewer's pull requests by PT-02 status. */
export const Created: Story = {
  render: () => <Reviews initialSection="created" />,
};

export const Created710: Story = {
  render: () => <Reviews initialSection="created" />,
  globals: { viewport: { value: "medium", isRotated: false } },
};

export const ToReviewEmpty: Story = {
  render: () => (
    <Reviews
      content={{
        state: "ready",
        counts: { "to-review": 0, created: 4 },
        groups: [],
      }}
    />
  ),
};

export const CreatedEmpty: Story = {
  render: () => (
    <Reviews
      initialSection="created"
      content={{
        state: "ready",
        counts: { "to-review": 2, created: 0 },
        groups: [],
      }}
    />
  ),
};

export const Loading: Story = {
  render: () => <Reviews content={{ state: "loading" }} />,
};

export const LoadError: Story = {
  render: () => <Reviews content={{ state: "error" }} />,
};

/** Right-click a row. */
export const RowContextMenu: Story = {
  render: () => {
    const pullRequest = toReviewGroups[0]?.pullRequests[0];
    if (pullRequest === undefined) {
      return <div />;
    }
    return (
      <ul className="m-4 w-180 rounded-lg border">
        <ContextMenu>
          <ContextMenuTrigger
            render={<PullRequestRow pullRequest={pullRequest} />}
          />
          <PullRequestContextMenuContent />
        </ContextMenu>
      </ul>
    );
  },
};
