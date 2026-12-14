import { Badge } from "@work-system/ui/components/ui/badge";
import { Button } from "@work-system/ui/components/ui/button";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@work-system/ui/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@work-system/ui/components/ui/table";
import {
  Tabs,
  TabsList,
  TabsTrigger,
} from "@work-system/ui/components/ui/tabs";
import { Textarea } from "@work-system/ui/components/ui/textarea";
import { cn } from "@work-system/ui/lib/utils";
import { PersonAvatar } from "@work-system/ui/patterns/pr/person-avatar";
import type { ThreadPerson } from "@work-system/ui/patterns/thread/thread-parts";
import { Building2Icon, MessageCircleIcon, PlusIcon } from "lucide-react";
import type { ReactNode } from "react";

// The screens of the example plugin CRM (07 AG-09): the company detail of its
// File entry point, the summary of its Preview, and the list and Pipeline of
// its Global screen. The plugin draws them inside its iframe; these show the
// look with Work System's tokens.

export type CrmStatus = "Lead" | "Active" | "Paused" | "Churned";

export const crmStatuses: readonly CrmStatus[] = [
  "Lead",
  "Active",
  "Paused",
  "Churned",
];

const statusBadges: Record<
  CrmStatus,
  "blue" | "green" | "amber" | "secondary"
> = {
  Lead: "blue",
  Active: "green",
  Paused: "amber",
  Churned: "secondary",
};

export type CrmContact = { name: string; role: string; email: string };

export type CrmActivity = {
  id: string;
  person: ThreadPerson;
  /** What happened, such as `Logged a call`. */
  action: string;
  note?: string;
  at: string;
};

/** A `.company` custom file: profile.json, notes.md, and the plugin's activity. */
export type CrmCompany = {
  name: string;
  /** The custom file's path, such as `거래처/한빛.company`. */
  path: string;
  status: CrmStatus;
  owner: ThreadPerson;
  contacts: CrmContact[];
  notes: string;
  updatedAt: string;
  activity: CrmActivity[];
};

/** Fields that take comments inside the plugin (07 CC-02). */
export type CrmField = "status" | "owner" | "contacts";

export function CrmStatusBadge({ status }: { status: CrmStatus }) {
  return <Badge variant={statusBadges[status]}>{status}</Badge>;
}

function Owner({ person }: { person: ThreadPerson }) {
  return (
    <span className="flex min-w-0 items-center gap-2">
      <PersonAvatar person={person} size="xs" />
      <span className="truncate">{person.name}</span>
    </span>
  );
}

export type CrmCompanyDetailProps = {
  company: CrmCompany;
  /** Members to pick as the owner. */
  members: readonly ThreadPerson[];
  /** A remote source or a commit: the fields can't be changed (CF-07, CF-17). */
  readOnly?: boolean;
  /** Edits not saved yet. Save is on while there are some. */
  dirty?: boolean;
  /** Comments on each field, from work-system/comments.list. */
  commentCounts?: Partial<Record<CrmField, number>>;
  /** The field a comment's quote points at (anchor-selected, CC-04). */
  highlightedField?: CrmField;
  /** narrow: floating and Drawer tabs. */
  narrow?: boolean;
};

/** CRM's File screen: one company to read, change, and comment on. */
export function CrmCompanyDetail({
  company,
  members,
  readOnly = false,
  dirty = false,
  commentCounts = {},
  highlightedField,
  narrow = false,
}: CrmCompanyDetailProps) {
  return (
    <div
      data-slot="crm-company-detail"
      className="min-h-0 overflow-y-auto bg-background"
    >
      <div
        className={cn(
          "mx-auto flex w-full max-w-200 flex-col gap-8 pt-6 pb-24",
          narrow ? "px-4" : "px-6",
        )}
      >
        <header className="flex items-start gap-3">
          <div className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-muted">
            <Building2Icon className="size-5" />
          </div>
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <h1 className="truncate text-heading-3 font-medium">
              {company.name}
            </h1>
            <p className="truncate text-sm text-muted-foreground">
              Updated {company.updatedAt}
            </p>
          </div>
          {!readOnly && <Button disabled={!dirty}>Save</Button>}
        </header>
        <section className="flex flex-col gap-1">
          <FieldRow
            label="Status"
            field="status"
            comments={commentCounts.status}
            highlighted={highlightedField === "status"}
            narrow={narrow}
          >
            <Select value={company.status} disabled={readOnly}>
              <SelectTrigger className="w-40">
                <SelectValue>
                  {(status: CrmStatus) => <CrmStatusBadge status={status} />}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  {crmStatuses.map((status) => (
                    <SelectItem key={status} value={status}>
                      <CrmStatusBadge status={status} />
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          </FieldRow>
          <FieldRow
            label="Owner"
            field="owner"
            comments={commentCounts.owner}
            highlighted={highlightedField === "owner"}
            narrow={narrow}
          >
            <Select value={company.owner.name} disabled={readOnly}>
              <SelectTrigger className="w-56">
                <SelectValue>
                  {(name: string) => (
                    <Owner
                      person={
                        members.find((member) => member.name === name) ??
                        company.owner
                      }
                    />
                  )}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  {members.map((member) => (
                    <SelectItem key={member.name} value={member.name}>
                      <Owner person={member} />
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          </FieldRow>
          <FieldRow
            label="Contacts"
            field="contacts"
            comments={commentCounts.contacts}
            highlighted={highlightedField === "contacts"}
            narrow={narrow}
          >
            <div className="flex min-w-0 flex-col gap-2">
              {company.contacts.map((contact) => (
                <div key={contact.email} className="flex min-w-0 flex-col">
                  <span className="text-sm font-medium">
                    {contact.name}
                    <span className="font-normal text-muted-foreground">
                      {" "}
                      · {contact.role}
                    </span>
                  </span>
                  <span className="truncate text-sm text-muted-foreground">
                    {contact.email}
                  </span>
                </div>
              ))}
              {!readOnly && (
                <Button variant="ghost" size="sm" className="self-start">
                  <PlusIcon data-icon="inline-start" />
                  Add contact
                </Button>
              )}
            </div>
          </FieldRow>
        </section>
        <section className="flex flex-col gap-2">
          <h2 className="text-sm font-medium">Notes</h2>
          <Textarea
            value={company.notes}
            readOnly={readOnly}
            className="min-h-30"
          />
        </section>
        <section className="flex flex-col gap-3">
          <h2 className="text-sm font-medium">Activity</h2>
          <ol className="flex flex-col gap-3">
            {company.activity.map((entry) => (
              <li key={entry.id} className="flex gap-3">
                <PersonAvatar person={entry.person} size="sm" />
                <div className="flex min-w-0 flex-col">
                  <p className="text-sm">
                    <span className="font-medium">{entry.person.name}</span>{" "}
                    {entry.action}
                    <span className="text-muted-foreground"> · {entry.at}</span>
                  </p>
                  {entry.note && (
                    <p className="text-sm text-muted-foreground">
                      {entry.note}
                    </p>
                  )}
                </div>
              </li>
            ))}
          </ol>
        </section>
      </div>
    </div>
  );
}

/**
 * A field with its comment button. Comments show their count, and the field
 * a quote points at gets the inline comment highlight of 06.
 */
function FieldRow({
  label,
  field,
  comments = 0,
  highlighted,
  narrow,
  children,
}: {
  label: string;
  field: CrmField;
  comments?: number;
  highlighted: boolean;
  narrow: boolean;
  children: ReactNode;
}) {
  return (
    <div
      data-slot="crm-field"
      data-field={field}
      className={cn(
        "group/field flex gap-3 rounded-lg px-2 py-2",
        narrow ? "flex-col gap-1" : "items-start",
        highlighted && "bg-badge-amber",
      )}
    >
      <span className="w-24 shrink-0 pt-1.5 text-sm text-muted-foreground">
        {label}
      </span>
      <div className="min-w-0 flex-1">{children}</div>
      <Button
        variant="ghost"
        size={comments > 0 ? "sm" : "icon-sm"}
        aria-label={`Comment on ${label}`}
        className={cn(
          "shrink-0 self-start",
          comments === 0 &&
            "opacity-0 group-hover/field:opacity-100 focus-visible:opacity-100",
        )}
      >
        <MessageCircleIcon />
        {comments > 0 && comments}
      </Button>
    </div>
  );
}

/** CRM's Preview: the summary a file embed shows (07 AG-09). */
export function CrmCompanyPreview({ company }: { company: CrmCompany }) {
  return (
    <div
      data-slot="crm-company-preview"
      className="flex items-center gap-3 bg-background px-3 py-3"
    >
      <div className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-muted">
        <Building2Icon className="size-5" />
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="flex items-center gap-2">
          <span className="truncate font-medium">{company.name}</span>
          <CrmStatusBadge status={company.status} />
        </div>
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <Owner person={company.owner} />
          <span>·</span>
          <span className="truncate">
            {company.contacts.length === 1
              ? "1 contact"
              : `${company.contacts.length} contacts`}
          </span>
        </div>
      </div>
    </div>
  );
}

export type CrmCompaniesView = "list" | "pipeline";

export type CrmCompaniesProps = {
  /** Every `.company` file of the workspace, from customFile.list (CF-19). */
  companies: readonly CrmCompany[];
  view: CrmCompaniesView;
  /** narrow: floating and Drawer tabs. */
  narrow?: boolean;
};

/** CRM's Global screen: every company as a list, or by status as the Pipeline. */
export function CrmCompanies({
  companies,
  view,
  narrow = false,
}: CrmCompaniesProps) {
  return (
    <div
      data-slot="crm-companies"
      className="flex min-h-0 flex-col overflow-hidden bg-background"
    >
      <header
        className={cn(
          "flex shrink-0 items-center gap-3 pt-4",
          narrow ? "px-4" : "px-6",
        )}
      >
        <Tabs value={view}>
          <TabsList variant="line">
            <TabsTrigger value="list">Companies</TabsTrigger>
            <TabsTrigger value="pipeline">Pipeline</TabsTrigger>
          </TabsList>
        </Tabs>
        <Button variant="outline" size="sm" className="ml-auto">
          <PlusIcon data-icon="inline-start" />
          New company
        </Button>
      </header>
      {view === "list" ? (
        <div
          className={cn(
            "min-h-0 overflow-y-auto py-4",
            narrow ? "px-4" : "px-6",
          )}
        >
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead>
                <TableHead>Status</TableHead>
                {!narrow && <TableHead>Owner</TableHead>}
                {!narrow && <TableHead>File</TableHead>}
                <TableHead className="text-right">Updated</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {companies.map((company) => (
                <TableRow key={company.path}>
                  <TableCell className="font-medium">{company.name}</TableCell>
                  <TableCell>
                    <CrmStatusBadge status={company.status} />
                  </TableCell>
                  {!narrow && (
                    <TableCell>
                      <Owner person={company.owner} />
                    </TableCell>
                  )}
                  {!narrow && (
                    <TableCell className="font-mono text-xs text-muted-foreground">
                      {company.path}
                    </TableCell>
                  )}
                  <TableCell className="text-right text-muted-foreground">
                    {company.updatedAt}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      ) : (
        <div
          className={cn(
            "flex min-h-0 flex-1 gap-3 overflow-x-auto py-4",
            narrow ? "px-4" : "px-6",
          )}
        >
          {crmStatuses.map((status) => {
            const column = companies.filter(
              (company) => company.status === status,
            );
            return (
              <section
                key={status}
                aria-label={status}
                className="flex w-64 shrink-0 flex-col gap-2 rounded-lg bg-muted p-2"
              >
                <h2 className="flex items-center gap-2 px-1 text-sm font-medium">
                  <CrmStatusBadge status={status} />
                  <span className="text-muted-foreground">{column.length}</span>
                </h2>
                {column.map((company) => (
                  <article
                    key={company.path}
                    className="flex flex-col gap-2 rounded-lg border border-border bg-background p-3"
                  >
                    <span className="font-medium">{company.name}</span>
                    <span className="text-sm text-muted-foreground">
                      <Owner person={company.owner} />
                    </span>
                    <span className="truncate font-mono text-xs text-muted-foreground">
                      {company.path}
                    </span>
                  </article>
                ))}
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}
