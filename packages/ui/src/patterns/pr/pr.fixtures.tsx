// Example data for the PR stories, from the vault's docs/디자인/예시 데이터.md and the
// PR thread reference screen (Figma 180:8027).
import { type DiffLineAnnotation, MultiFileDiff } from "@pierre/diffs/react";
import { anna, james } from "@work-system/ui/patterns/thread/thread.fixtures";
import type { ThreadPerson } from "@work-system/ui/patterns/thread/thread-parts";
import { type DiffView, diffOptions, diffThemeStyle } from "./diff";
import { type ChangedFile, type Reviewer, splitFilePath } from "./pr-types";
import type { ReviewerCandidate } from "./reviewer-popover";

// token-check-ignore-next-line: placeholder photo in the color of the Figma avatar image fill.
const placeholderPhoto = `data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 1 1'%3E%3Crect width='1' height='1' fill='%23737373'/%3E%3C/svg%3E`;

export const mina: ThreadPerson = { name: "Mina", avatarSrc: placeholderPhoto };

/** Reviewers of the PR post: one review pending, two approvals. */
export const postReviewers: Reviewer[] = [
  { ...mina, review: "pending" },
  { ...anna, review: "approved" },
  { ...james, review: "approved" },
];

/** Reviewers of the PR reply in the Issue thread: approved, pending, changes requested. */
export const replyReviewers: Reviewer[] = [
  { ...james, review: "approved" },
  { ...mina, review: "pending" },
  { ...anna, review: "changes-requested" },
];

/** Reviewers of a pull request where Anna only left comments. */
export const commentedReviewers: Reviewer[] = [
  { ...mina, review: "pending" },
  { ...anna, review: "commented" },
];

/**
 * Members in the reviewer popover of the PR post. Jinsu is the author and not
 * listed. Anna and James reviewed, so their request is cleared (RV-14).
 */
export const reviewerCandidates: ReviewerCandidate[] = [
  { id: "member-mina", ...mina, requested: true },
  { id: "member-anna", ...anna, requested: false, review: "approved" },
  { id: "member-james", ...james, requested: false, review: "approved" },
];

export const changedFiles: ChangedFile[] = [
  {
    path: "backend/app/controllers/api/payments_controller.rb",
    additions: 92,
    deletions: 90,
  },
  {
    path: "backend/app/controllers/api/users_controller.rb",
    additions: 150,
    deletions: 120,
  },
  {
    path: "backend/app/controllers/api/orders_controller.rb",
    additions: 85,
    deletions: 70,
  },
  {
    path: "backend/app/controllers/api/products_controller.rb",
    additions: 120,
    deletions: 110,
  },
  {
    path: "backend/app/controllers/api/sessions_controller.rb",
    additions: 75,
    deletions: 60,
  },
  {
    path: "backend/app/controllers/api/notifications_controller.rb",
    additions: 60,
    deletions: 50,
  },
  {
    path: "backend/app/controllers/api/reports_controller.rb",
    additions: 95,
    deletions: 80,
  },
];

export const sectionCounts = { comments: 1, summary: 3, diff: 7, shares: 0 };

/** Description of PRA-002's pull request. */
export function PaymentsPullRequestBody() {
  return (
    <>
      <p>
        Introduces a shared <code>ExternalApiClient</code> concern (
        <code>backend/app/services/concerns/external_api_client.rb</code>) that
        gives outbound payment calls consistent timeouts, bounded retries with
        exponential backoff, and structured logging with a per-request
        correlation id. Provider failures are normalized into typed errors (
        <code>TimeoutError</code>, <code>ConnectionError</code>,{" "}
        <code>ClientError</code>, <code>ServerError</code>) that carry HTTP
        status, provider error code, and a <code>retryable?</code> flag.
      </p>
      <p>
        <code>BizumProcessor</code> now uses the concern, and a new{" "}
        <code>StripeProcessor</code> handles the <code>credit_card</code> path.{" "}
        <code>PaymentGateway</code> and <code>PaymentProcessor</code> propagate
        the richer error metadata into <code>Payment#response_data</code> and
        through to the API. <code>Api::PaymentsController</code> surfaces{" "}
        <code>error_details</code> to clients and returns{" "}
        <code>503 Service Unavailable</code> for retryable upstream failures
        (timeouts, 5xx, 429), so riders' clients can retry transient failures
        instead of treating them like permanent errors.
      </p>
      <h4>Test plan</h4>
      <p>
        <code>
          [] bin/rails test test/services/concerns/external_api_client_test.rb
        </code>
      </p>
      <p>
        <code>
          [] bin/rails test
          test/services/payment_processors/bizum_processor_test.rb
        </code>
      </p>
      <p>
        <code>[] </code>Manual: trigger a transient 503 from a stub processor
        and confirm the controller returns 503 with
        error_details[].retryable=true.
      </p>
    </>
  );
}

/** Before and after of payments_controller.rb for the Diff section stories. */
export const paymentsControllerDiff = {
  oldFile: {
    name: "backend/app/controllers/api/payments_controller.rb",
    contents: `module Api
  class PaymentsController < ApplicationController
    def create
      @payment = Payment.new(payment_params)

      if @payment.save
        # Process payment
        processor = PaymentProcessor.new(@payment)

        if processor.process
          render json: @payment, status: :created
        else
          render json: { errors: processor.errors }, status: :unprocessable_entity
        end
      else
        render json: { errors: @payment.errors.full_messages }, status: :unprocessable_entity
      end
    end
  end
end
`,
  },
  newFile: {
    name: "backend/app/controllers/api/payments_controller.rb",
    contents: `module Api
  class PaymentsController < ApplicationController
    def create
      @payment = Payment.new(payment_params)

      if @payment.save
        processor = PaymentProcessor.new(@payment)

        if processor.process
          render json: @payment, status: :created
        else
          render json: payment_failure_payload(processor), status: payment_failure_status(processor)
        end
      else
        render json: { errors: @payment.errors.full_messages }, status: :unprocessable_entity
      end
    end

    private

    def payment_failure_status(processor)
      processor.error&.retryable? ? :service_unavailable : :unprocessable_entity
    end
  end
end
`,
  },
};

export const paymentComments: DiffLineAnnotation<string>[] = [
  {
    side: "additions",
    lineNumber: 12,
    metadata:
      "Return the retryable flag in error_details so clients can decide without parsing the status.",
  },
];

export const paymentCommentsOnBothSides: DiffLineAnnotation<string>[] = [
  { side: "deletions", lineNumber: 13, metadata: "Fix this please" },
  ...paymentComments,
];

/** A small diff that adds the shared client to a controller, for files without their own example. */
export function ControllerDiff({
  path,
  diffStyle = diffOptions.diffStyle,
}: {
  path: string;
  diffStyle?: DiffView;
}) {
  const controller = splitFilePath(path)
    .name.replace(".rb", "")
    .split("_")
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join("");
  return (
    <MultiFileDiff
      oldFile={{
        name: path,
        contents: `class ${controller} < ApplicationController\nend\n`,
      }}
      newFile={{
        name: path,
        contents: `class ${controller} < ApplicationController\n  include ExternalApiClient\nend\n`,
      }}
      options={{ ...diffOptions, diffStyle }}
      style={diffThemeStyle}
    />
  );
}

/** Summary of PRA-002's pull request. Every changed file is in one group. */
export const summaryGroups = [
  {
    title: "Retryable payment failures",
    description:
      "The payments endpoint now returns error_details and answers 503 Service Unavailable when the provider failure is retryable. Clients can retry timeouts, 5xx, and 429 responses instead of treating them as permanent errors.",
    changes: [
      {
        path: "backend/app/controllers/api/payments_controller.rb",
        start: 7,
        end: 24,
      },
    ],
  },
  {
    title: "Shared client in the API controllers",
    description:
      "The users, orders, and products controllers include the ExternalApiClient concern, so their outbound calls get the same timeouts, retries, and correlation id as payments.",
    changes: [
      {
        path: "backend/app/controllers/api/users_controller.rb",
        start: 1,
        end: 3,
      },
      {
        path: "backend/app/controllers/api/orders_controller.rb",
        start: 1,
        end: 3,
      },
      {
        path: "backend/app/controllers/api/products_controller.rb",
        start: 1,
        end: 3,
      },
    ],
  },
  {
    title: "Typed errors in the remaining controllers",
    description:
      "Sessions, notifications, and reports move their error handling to the typed errors. Successful requests behave as before.",
    changes: [
      {
        path: "backend/app/controllers/api/sessions_controller.rb",
        start: 1,
        end: 3,
      },
      {
        path: "backend/app/controllers/api/notifications_controller.rb",
        start: 1,
        end: 3,
      },
      {
        path: "backend/app/controllers/api/reports_controller.rb",
        start: 1,
        end: 3,
      },
    ],
  },
];
