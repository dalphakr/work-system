const bridge = globalThis.crmBridge;
const app = document.getElementById("app");
const surface = document.body.dataset.surface;
const stages = ["Lead", "Active", "Paused", "Churned"];
const state = {
  context: {},
  route: "/",
  file: null,
  draft: null,
  comments: [],
  anchor: null,
  dirty: false,
  conflict: false,
  message: "",
};
let generation = 0;
let editRevision = 0;
let pendingSave;
let commentGeneration = 0;
let activity;
const subscriptions = new Set();
// The comment button of each field, to show its comment count.
const commentButtons = new Map();

function node(tag, text, className) {
  const result = document.createElement(tag);
  if (text !== null && text !== undefined) result.textContent = text;
  if (className) result.className = className;
  return result;
}

// className picks the look in style.css: "primary", "ghost", or none for outline.
function button(label, click, className) {
  const result = node("button", label, className);
  result.type = "button";
  result.addEventListener("click", click);
  return result;
}

function notice(message, error = false) {
  const result = node("p", message, "muted");
  result.setAttribute("role", error ? "alert" : "status");
  return result;
}

function statusBadge(status) {
  const result = node("span", status, "badge");
  result.dataset.status = status;
  return result;
}

// A round avatar with the person's initial. style.css draws the letter.
function avatar(name) {
  const result = node("span", null, "avatar");
  result.dataset.initial = name.trim().charAt(0).toUpperCase();
  result.setAttribute("aria-hidden", "true");
  return result;
}

function person(name) {
  const result = node("span", null, "person");
  if (name) result.append(avatar(name));
  result.append(node("span", name || "Unassigned"));
  return result;
}

function showError(error, retry) {
  app.replaceChildren(
    node("h1", "CRM"),
    notice(error?.message || "The CRM view could not be loaded.", true),
  );
  if (retry) app.append(button("Retry", retry));
}

function uri(value) {
  if (typeof value !== "string")
    throw new Error("A Company file was not provided.");
  const result = new URL(value);
  if (
    result.protocol !== "ws-file:" ||
    !result.hostname ||
    result.username ||
    result.password ||
    result.port ||
    result.hash ||
    !result.pathname.toLowerCase().endsWith(".company")
  ) {
    throw new Error("The host did not provide a Company file address.");
  }
  return result;
}

function fileAddress(root, path) {
  const result = new URL(root.href);
  result.pathname = `${root.pathname}/${path}`;
  return result.href;
}

async function readTextResource(address) {
  const result = await bridge.request("resources/read", { uri: address });
  const content = result?.contents?.find((item) => item?.uri === address);
  if (typeof content?.text !== "string")
    throw new Error("The host did not return the file as text.");
  return content;
}

function profileValue(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("profile.json must be a JSON object.");
  }
  return {
    ...value,
    name: typeof value.name === "string" ? value.name : "",
    status: stages.includes(value.status) ? value.status : "Lead",
    ...(Object.hasOwn(value, "owner") && {
      owner: typeof value.owner === "string" ? value.owner : "",
    }),
    contacts: Array.isArray(value.contacts)
      ? value.contacts.filter(
          (contact) =>
            contact && typeof contact === "object" && !Array.isArray(contact),
        )
      : [],
  };
}

async function loadCompany(file, withNotes) {
  const root = uri(file.resourceUri);
  const listing = await readTextResource(root.href);
  const response = JSON.parse(listing.text);
  const entries = Array.isArray(response) ? response : response.files;
  if (!Array.isArray(entries))
    throw new Error("The host did not return a Company file listing.");
  const profileAddress = fileAddress(root, "profile.json");
  const notesAddress = fileAddress(root, "notes.md");
  const profileFile = entries.find(
    (entry) => entry?.path === "profile.json" && entry.uri === profileAddress,
  );
  const notesFile = entries.find(
    (entry) => entry?.path === "notes.md" && entry.uri === notesAddress,
  );
  if (!profileFile)
    throw new Error("This Company file is missing profile.json.");
  const [profile, notes] = await Promise.all([
    readTextResource(profileAddress),
    withNotes && notesFile ? readTextResource(notesAddress) : null,
  ]);
  return {
    resourceUri: root.href,
    name: file.name?.replace(/\.company$/i, "") || "Company",
    profile: profileValue(JSON.parse(profile.text)),
    notes: notes?.text ?? "",
    profileFile: { uri: profile.uri, etag: profile._meta?.etag },
    notesFile: notes && { uri: notes.uri, etag: notes._meta?.etag },
    notesAddress,
    pinned: root.searchParams.has("ref"),
  };
}

function displayName(company) {
  return company.profile?.name.trim() || company.name;
}

// A listed Company this device can't read keeps its row so the member can
// still open it. The host's File screen then explains what is missing, for
// example a local folder for a file the server does not preview.
function unreadableCompany(entry, error) {
  return {
    ...entry,
    name: entry.name?.replace(/\.company$/i, "") || "Company",
    profile: null,
    reason:
      error?.code === "local_folder_required"
        ? "Link a local folder"
        : "Can't open",
  };
}

function applyContext(next) {
  state.context = { ...state.context, ...next };
  const path = next["openai/deepLink"];
  if (typeof path === "string") state.route = path;
  const tokens = state.context.styles?.variables ?? {};
  for (const name of Object.keys(tokens)) {
    if (name.startsWith("--") && typeof tokens[name] === "string") {
      document.documentElement.style.setProperty(name, tokens[name]);
    }
  }
  const theme = state.context.theme;
  if (theme === "light" || theme === "dark")
    document.documentElement.style.colorScheme = theme;
}

function writable() {
  const contextFile = state.context["work-system/context"]?.file;
  return (
    surface === "file" &&
    Boolean(state.file) &&
    !state.file.pinned &&
    contextFile?.writable === true
  );
}

function summary(company) {
  const title = node("div", null, "row");
  title.append(
    node("h1", displayName(company)),
    statusBadge(company.profile.status),
  );
  const count = company.profile.contacts.length;
  const details = node("p", null, "row muted");
  details.append(
    person(company.profile.owner),
    node("span", "·"),
    node("span", count === 1 ? "1 contact" : `${count} contacts`),
  );
  const text = node("div", null, "summary-text");
  text.append(title, details);
  const result = node("section", null, "summary");
  result.append(node("span", null, "company-icon"), text);
  return result;
}

function closeActivity() {
  if (activity) clearTimeout(activity.timer);
  activity = undefined;
}

const activityPage = 25;
const activityKey = (entry) => `${entry.createdAt}-${entry.id}`;

// Activity is a project file in the Company folder, so every member who can read the file sees it.
async function readActivity(resourceUri, before) {
  const root = uri(resourceUri);
  const listing = JSON.parse((await readTextResource(root.href)).text);
  const entries = Array.isArray(listing) ? listing : listing.files;
  if (!Array.isArray(entries))
    throw new Error("The host did not return a Company file listing.");
  const address = fileAddress(root, "activity.jsonl");
  if (
    !entries.some(
      (entry) => entry?.path === "activity.jsonl" && entry.uri === address,
    )
  )
    return { activities: [], nextCursor: null };
  const activities = (await readTextResource(address)).text
    .split("\n")
    .flatMap((line) => {
      try {
        const entry = JSON.parse(line);
        return typeof entry?.id === "string" &&
          typeof entry.createdAt === "string" &&
          typeof entry.note === "string" &&
          typeof entry.caller?.name === "string"
          ? [entry]
          : [];
      } catch {
        return [];
      }
    })
    .filter((entry) => !before || activityKey(entry) < before)
    .sort((a, b) => (activityKey(a) < activityKey(b) ? 1 : -1));
  const page = activities.slice(0, activityPage);
  return {
    activities: page,
    nextCursor:
      activities.length > page.length ? activityKey(page.at(-1)) : null,
  };
}

function activitySection(company) {
  const resourceUri = company.resourceUri;
  if (activity?.uri === resourceUri) return activity.section;
  closeActivity();
  const section = node("section", null, "stack");
  const heading = node("h2", "Activity");
  section.append(heading, notice("Loading activity…"));
  const view = { uri: resourceUri, section, timer: undefined };
  activity = view;
  let request = 0;
  let lastPage;
  async function load(before) {
    clearTimeout(view.timer);
    const token = ++request;
    try {
      const page = await readActivity(resourceUri, before);
      if (activity !== view || request !== token) return;
      const signature = JSON.stringify([before, page]);
      if (signature !== lastPage) {
        const list = node("ul", null, "stack");
        for (const entry of page.activities) {
          const item = node("li", null, "entry");
          const date = new Date(entry.createdAt).toLocaleString("en", {
            dateStyle: "medium",
            timeStyle: "short",
          });
          const byline = [entry.caller.name, entry.caller.agent, date]
            .filter(Boolean)
            .join(" · ");
          const text = node("div");
          text.append(node("p", entry.note), node("p", byline, "muted"));
          item.append(avatar(entry.caller.name), text);
          list.append(item);
        }
        section.replaceChildren(
          heading,
          page.activities.length ? list : notice("No activity yet."),
        );
        if (page.nextCursor)
          section.append(
            button("Older activity", () => void load(page.nextCursor), "ghost"),
          );
        if (before)
          section.append(button("Latest activity", () => void load(), "ghost"));
        lastPage = signature;
      }
    } catch (error) {
      if (activity !== view || request !== token) return;
      lastPage = undefined;
      section.replaceChildren(
        heading,
        notice(error.message, true),
        button("Retry", () => void load(before)),
      );
    } finally {
      if (activity === view && request === token && !before) schedule();
    }
  }
  function schedule() {
    view.timer = setTimeout(() => {
      if (!app.contains(section) || activity !== view) return;
      if (document.hidden) schedule();
      else void load();
    }, 5000);
  }
  void load();
  return section;
}

function publishContext(company) {
  const name = displayName(company);
  void bridge
    .request("ui/update-model-context", {
      content: [{ type: "text", text: `${name} · ${company.profile.status}` }],
      structuredContent: {
        name,
        status: company.profile.status,
        owner: company.profile.owner ?? "",
        resourceUri: company.resourceUri,
      },
    })
    .catch(() => {});
}

function edited() {
  editRevision++;
  setDirty();
}

function setDirty() {
  const dirty = Boolean(
    state.draft &&
      state.file &&
      (pendingSave?.form === state.draft ||
        JSON.stringify(state.draft.profile) !==
          JSON.stringify(state.file.profile) ||
        state.draft.notes !== state.file.notes),
  );
  if (state.dirty !== dirty) {
    state.dirty = dirty;
    void bridge.request("work-system/editing", { dirty }).catch(() => {});
  }
  const saveButton = document.getElementById("save");
  if (saveButton) saveButton.disabled = !dirty || !writable() || state.conflict;
}

async function reloadSelected(discard = false) {
  const current = state.inputFile;
  if (!current) return;
  const token = ++generation;
  try {
    const next = await loadCompany(current, surface === "file");
    if (token !== generation) return;
    if (state.dirty && !discard) {
      const profileChanged =
        next.profileFile.etag !== state.file.profileFile.etag;
      const notesChanged = next.notesFile?.etag !== state.file.notesFile?.etag;
      if (profileChanged || notesChanged) state.conflict = true;
      renderDetails();
    } else {
      state.file = next;
      state.draft = {
        profile: structuredClone(state.file.profile),
        notes: state.file.notes,
      };
      state.conflict = false;
      state.message = "";
      if (surface === "file") {
        renderDetails();
        publishContext(next);
        void loadComments();
      } else app.replaceChildren(summary(next));
      if (state.dirty) setDirty();
    }
    if (!subscriptions.has(next.resourceUri)) {
      subscriptions.add(next.resourceUri);
      void bridge
        .request("resources/subscribe", { uri: next.resourceUri })
        .catch(() => subscriptions.delete(next.resourceUri));
    }
  } catch (error) {
    if (token !== generation) return;
    showError(error, () => reloadSelected(true));
  }
}

function change(key, value) {
  state.draft.profile[key] = value;
  edited();
}

// A labeled field. control is what the row shows when it wraps element.
function editorField(id, label, element, onInput, disabled, control = element) {
  const wrapper = node("div", null, "field");
  wrapper.dataset.anchor = id;
  element.id = `field-${id}`;
  element.disabled = disabled;
  element.addEventListener("input", () => onInput(element.value));
  const title = node("label", label);
  title.htmlFor = element.id;
  wrapper.append(title);
  if (id !== "notes" && canCreateComment() && hasSavedField(id)) {
    const comment = button(
      "",
      () => commentForm(id, label, element.value),
      "ghost comment",
    );
    comment.setAttribute("aria-label", `Comment on ${label.toLowerCase()}`);
    comment.dataset.count = "0";
    commentButtons.set(id, comment);
    wrapper.append(comment);
  }
  wrapper.append(control);
  return wrapper;
}

function commentForm(field, label, value) {
  const form = document.getElementById("comment-form");
  if (!form) return;
  const input = node("textarea");
  input.setAttribute("aria-label", "Comment");
  input.rows = 3;
  const send = button(
    "Add comment",
    async () => {
      if (!input.value.trim() || !canCreateComment()) return;
      send.disabled = true;
      try {
        await bridge.request("work-system/comments.create", {
          body: input.value.trim(),
          anchor: {
            plugin: "crm",
            data: { field },
            label: (label + (value ? ` · ${value}` : "")).slice(0, 200),
          },
          isPrivate: false,
        });
        form.replaceChildren(notice("Comment added."));
        await loadComments();
      } catch (error) {
        form.append(notice(error.message, true));
      } finally {
        send.disabled = false;
      }
    },
    "primary",
  );
  form.replaceChildren(
    node("h2", `Comment on ${label.toLowerCase()}`),
    input,
    send,
  );
  input.focus();
}

function hasFileComments() {
  const context = state.context["work-system/context"];
  return (
    surface === "file" &&
    Boolean(state.file) &&
    !context?.attachment &&
    !context?.file?.attachment
  );
}

function canCreateComment() {
  const context = state.context["work-system/context"];
  return (
    hasFileComments() &&
    (context?.canComment ?? context?.file?.canComment) === true
  );
}

function hasSavedField(field) {
  return (
    (field === "name" || field === "status" || field === "owner") &&
    Object.hasOwn(state.file.profile, field)
  );
}

async function loadComments() {
  const request = ++commentGeneration;
  state.comments = [];
  renderComments();
  highlightAnchor(false);
  if (!hasFileComments()) return;
  try {
    const { comments } = await bridge.request("work-system/comments.list");
    if (request !== commentGeneration) return;
    if (!Array.isArray(comments))
      throw new Error("Couldn't read file comments.");
    state.comments = comments;
  } catch (error) {
    if (request !== commentGeneration) return;
    state.anchor = null;
    document
      .getElementById("comments")
      ?.replaceChildren(notice(error.message, true));
    return;
  }
  const active = state.comments.find((comment) => comment.id === state.anchor);
  if (!active || !hasSavedField(active.anchor?.data?.field))
    state.anchor = null;
  if (state.comments.length) renderComments();
  highlightAnchor(false);
  const threadIds = state.comments
    .filter(
      ({ anchor }) =>
        anchor?.plugin === "crm" && !hasSavedField(anchor.data?.field),
    )
    .map(({ id }) => id);
  try {
    await bridge.request("work-system/comments.setOutdated", { threadIds });
  } catch (error) {
    if (request === commentGeneration)
      document.getElementById("comments")?.append(notice(error.message, true));
  }
}

function renderComments() {
  for (const [field, comment] of commentButtons) {
    const count = state.comments.filter(
      ({ anchor }) => anchor?.plugin === "crm" && anchor.data?.field === field,
    ).length;
    comment.textContent = count ? String(count) : "";
    comment.dataset.count = String(count);
  }
  const list = document.getElementById("comments");
  if (!list) return;
  if (!hasFileComments() || !state.comments.length) {
    list.replaceChildren();
    return;
  }
  list.replaceChildren(node("h2", "Comments"));
  const rows = node("ul", null, "comment-list");
  for (const { id, firstLine, anchor, replyCount } of state.comments) {
    const label = firstLine || anchor?.label || "Comment";
    const row = node("li", null, "row");
    const open = button(
      label,
      (event) => {
        const keyboard = event.detail === 0;
        const rect = open.getBoundingClientRect();
        const gesture = keyboard
          ? "keyboard"
          : event.metaKey || event.ctrlKey
            ? "modifierClick"
            : "click";
        void bridge
          .request("work-system/comments.open", {
            threadIds: [id],
            gesture,
            x: keyboard ? rect.left + rect.width / 2 : event.clientX,
            y: keyboard ? rect.top + rect.height / 2 : event.clientY,
          })
          .catch((error) => list.append(notice(error.message, true)));
      },
      "ghost",
    );
    open.dataset.workSystemCommentIds = JSON.stringify([id]);
    row.append(open);
    if (replyCount > 0)
      row.append(
        node(
          "span",
          replyCount === 1 ? "1 reply" : `${replyCount} replies`,
          "muted",
        ),
      );
    rows.append(row);
  }
  list.append(rows);
}

function highlightAnchor(scroll = true) {
  const active = state.comments.find(({ id }) => id === state.anchor)?.anchor;
  for (const field of document.querySelectorAll("[data-anchor]")) {
    const selected =
      active?.plugin === "crm" &&
      field.dataset.anchor === active.data?.field &&
      hasSavedField(field.dataset.anchor);
    field.dataset.selected = String(selected);
    if (selected && scroll) {
      field.scrollIntoView({ block: "center" });
      const control = field.querySelector("input,select,textarea");
      if (control && !control.disabled) control.focus({ preventScroll: true });
      else {
        field.tabIndex = -1;
        field.focus({ preventScroll: true });
      }
    }
  }
}

async function saveFile() {
  if (!writable() || !state.dirty || state.conflict || pendingSave) return;
  const file = state.file;
  const draft = structuredClone(state.draft);
  const operations = [];
  if (JSON.stringify(file.profile) !== JSON.stringify(draft.profile)) {
    if (typeof file.profileFile.etag !== "string") {
      state.message = "The host did not provide a revision for profile.json.";
      renderDetails();
      return;
    }
    operations.push({
      uri: file.profileFile.uri,
      ifMatch: file.profileFile.etag,
      text: `${JSON.stringify(draft.profile, null, 2)}\n`,
    });
  }
  if (file.notes !== draft.notes) {
    if (file.notesFile && typeof file.notesFile.etag !== "string") {
      state.message = "The host did not provide a revision for notes.md.";
      renderDetails();
      return;
    }
    operations.push({
      uri: file.notesAddress,
      ifMatch: file.notesFile?.etag,
      text: draft.notes,
    });
  }

  if (!operations.length) {
    setDirty();
    return;
  }
  const save = { form: state.draft, revision: editRevision };
  pendingSave = save;
  const form = document.getElementById("company-form");
  form.disabled = true;
  try {
    let written;
    if (operations.length === 1) {
      const operation = operations[0];
      const ack = await bridge.request("openai/resources/write", operation);
      written = [{ uri: operation.uri, etag: ack.etag }];
    } else {
      const batch = await bridge.request("work-system/resources/writeBatch", {
        operations: operations.map((operation) => ({
          type: "write",
          ...operation,
        })),
      });
      written = batch.items;
    }
    if (state.draft !== save.form) return;
    for (const operation of operations) {
      if (
        !written?.some(
          (item) => item.uri === operation.uri && typeof item.etag === "string",
        )
      )
        throw new Error("The host did not confirm all changes.");
    }
    state.file = {
      ...file,
      ...draft,
      profileFile:
        written.find((item) => item.uri === file.profileFile.uri) ??
        file.profileFile,
      notesFile:
        written.find((item) => item.uri === file.notesAddress) ??
        file.notesFile,
    };
    state.conflict = false;
    state.message = "";
    pendingSave = undefined;
    // A receipt only clears the exact revision submitted by this form.
    if (save.revision === editRevision) setDirty();
    if (state.dirty) {
      renderDetails();
      return;
    }
    await reloadSelected();
    if (state.dirty || state.inputFile?.resourceUri !== file.resourceUri)
      return;
    document
      .getElementById("save-status")
      ?.replaceChildren(notice("Changes saved to this checkout."));
  } catch (error) {
    if (state.draft !== save.form) return;
    state.conflict = error.code === "conflict";
    state.message = state.conflict
      ? "The file changed. Reload it before saving."
      : error.message;
    renderDetails();
  } finally {
    if (pendingSave === save) pendingSave = undefined;
    form.disabled = false;
  }
}

function input(value, type = "text") {
  const result = node("input");
  result.value = value ?? "";
  result.type = type;
  return result;
}

function contactRow(contact, index, locked) {
  if (locked) {
    const result = node("div", null, "contact");
    result.append(
      node("strong", contact.name || "Unnamed contact"),
      node(
        "span",
        [contact.email, contact.phone].filter(Boolean).join(" · "),
        "muted",
      ),
    );
    return result;
  }
  const result = node("div", null, "contact-editor");
  for (const [field, label, type] of [
    ["name", "Name", "text"],
    ["email", "Email", "email"],
    ["phone", "Phone", "tel"],
  ]) {
    const control = input(contact[field], type);
    control.placeholder = label;
    control.setAttribute("aria-label", `Contact ${index + 1} ${field}`);
    control.addEventListener("input", () => {
      state.draft.profile.contacts[index][field] = control.value;
      edited();
    });
    result.append(control);
  }
  result.append(
    button(
      "Remove contact",
      () => {
        state.draft.profile.contacts.splice(index, 1);
        edited();
        renderDetails();
      },
      "ghost",
    ),
  );
  return result;
}

function renderDetails() {
  const { file, draft } = state;
  if (!file || !draft) return;
  const locked = !writable();
  commentButtons.clear();

  const actions = node("div", null, "row");
  if (state.conflict)
    actions.append(button("Reload file", () => void reloadSelected(true)));
  if (!locked) {
    const save = button("Save", () => void saveFile(), "primary");
    save.id = "save";
    save.disabled = !state.dirty || state.conflict;
    actions.append(save);
  }
  const header = node("header");
  header.append(
    node("span", null, "company-icon"),
    node("h1", displayName(file)),
    actions,
  );

  const fields = node("section", null, "fields");
  fields.append(
    editorField(
      "name",
      "Name",
      input(draft.profile.name),
      (value) => change("name", value),
      locked,
    ),
  );

  // The native select stays on top of the badge, invisible, so the
  // keyboard and the system menu keep working.
  const statuses = node("select");
  for (const stage of stages) {
    const option = node("option", stage);
    option.value = stage;
    statuses.append(option);
  }
  statuses.value = draft.profile.status;
  const badge = statusBadge(draft.profile.status);
  const statusControl = node("span", null, "select");
  statusControl.append(badge, statuses);
  fields.append(
    editorField(
      "status",
      "Status",
      statuses,
      (value) => {
        badge.textContent = value;
        badge.dataset.status = value;
        change("status", value);
      },
      locked,
      statusControl,
    ),
  );

  if (Object.hasOwn(draft.profile, "owner")) {
    const owner = editorField(
      "owner",
      "Owner",
      input(draft.profile.owner),
      (value) => change("owner", value),
      locked,
    );
    if (!locked)
      owner.append(
        button(
          "Remove owner",
          () => {
            delete draft.profile.owner;
            edited();
            renderDetails();
          },
          "ghost",
        ),
      );
    fields.append(owner);
  } else {
    const owner = node("div", null, "field");
    owner.append(
      node("span", "Owner", "label"),
      locked
        ? node("span", "Unassigned", "muted value")
        : button(
            "Add owner",
            () => {
              change("owner", "");
              renderDetails();
              document.getElementById("field-owner")?.focus();
            },
            "ghost add",
          ),
    );
    fields.append(owner);
  }

  const contacts = node("div", null, "contacts");
  draft.profile.contacts.forEach((contact, index) => {
    contacts.append(contactRow(contact, index, locked));
  });
  if (locked && !draft.profile.contacts.length)
    contacts.append(node("span", "No contacts", "muted value"));
  if (!locked)
    contacts.append(
      button(
        "Add contact",
        () => {
          draft.profile.contacts.push({ name: "", email: "", phone: "" });
          edited();
          renderDetails();
        },
        "ghost add",
      ),
    );
  const contactsField = node("div", null, "field");
  contactsField.append(node("span", "Contacts", "label"), contacts);
  fields.append(contactsField);

  const notes = node("textarea");
  notes.value = draft.notes;
  notes.rows = 5;
  const notesField = editorField(
    "notes",
    "Notes",
    notes,
    (value) => {
      draft.notes = value;
      edited();
    },
    locked,
  );
  notesField.className = "field notes";

  const comment = node("section", null, "stack");
  comment.id = "comment-form";
  const form = node("fieldset", null, "form");
  form.id = "company-form";
  form.append(fields, comment, notesField);

  const saveStatus = node("div");
  saveStatus.id = "save-status";
  if (state.message) saveStatus.append(notice(state.message, true));
  const comments = node("section", null, "stack");
  comments.id = "comments";
  app.replaceChildren(
    header,
    saveStatus,
    form,
    comments,
    activitySection(file),
  );
  renderComments();
  highlightAnchor(false);
}

function navigate(path) {
  state.route = path;
  void bridge.request("work-system/navigate", { path }).catch(() => {});
  void renderWorkspace();
}

// A row opens the Company File screen. The host checks the clicked element's
// location and gesture, so the button carries the location it was given.
function openCompany(company, event) {
  const gesture =
    event.detail === 0
      ? "keyboard"
      : event.metaKey || event.ctrlKey
        ? "modifierClick"
        : "click";
  void bridge
    .request("work-system/open", {
      target: company.location,
      element: "fileRow",
      gesture,
    })
    .catch((error) => app.append(notice(error.message, true)));
}

function companyButton(label, company, className) {
  const result = button(
    label,
    (event) => openCompany(company, event),
    className,
  );
  result.setAttribute(
    "data-work-system-location",
    JSON.stringify(company.location),
  );
  return result;
}

// Where the file is: its path, and Local when it is the member's checkout.
function fileLabel(company) {
  const result = node("span", company.path, "path");
  if (company.source === "local") result.append(node("span", " · Local"));
  return result;
}

function card(company) {
  const result = companyButton(null, company, "company");
  result.append(
    node("strong", displayName(company)),
    company.profile
      ? person(company.profile.owner)
      : node("span", company.reason, "muted"),
    fileLabel(company),
  );
  return result;
}

function companyTable(companies) {
  const head = node("tr");
  // "wide" columns hide in floating and Drawer tabs.
  for (const [label, className] of [
    ["Name"],
    ["Status"],
    ["Owner", "wide"],
    ["File", "wide"],
    ["Updated", "end"],
  ])
    head.append(node("th", label, className));
  const header = node("thead");
  header.append(head);
  const body = node("tbody");
  for (const company of companies) {
    const name = node("td");
    name.append(companyButton(displayName(company), company, "row-link"));
    const status = node("td");
    status.append(
      company.profile
        ? statusBadge(company.profile.status)
        : node("span", company.reason, "muted"),
    );
    const owner = node("td", null, "wide");
    if (company.profile) owner.append(person(company.profile.owner));
    const file = node("td", null, "wide");
    file.append(fileLabel(company));
    const updated = new Date(company.modifiedAt).toLocaleDateString("en", {
      dateStyle: "medium",
    });
    const row = node("tr");
    row.append(name, status, owner, file, node("td", updated, "muted end"));
    body.append(row);
  }
  const table = node("table");
  table.setAttribute("aria-label", "Companies");
  table.append(header, body);
  return table;
}

async function renderWorkspace() {
  closeActivity();
  const token = ++generation;
  const heading = node("header");
  const tabs = node("div", null, "tabs");
  for (const [path, label] of [
    ["/", "Companies"],
    ["/pipeline", "Pipeline"],
  ]) {
    const control = button(label, () => navigate(path), "tab");
    control.setAttribute("aria-pressed", String(state.route === path));
    tabs.append(control);
  }
  const create = button(
    "New company",
    async () => {
      try {
        await bridge.request("work-system/customFile.create", {
          extension: "company",
        });
        await renderWorkspace();
      } catch (error) {
        app.append(notice(error.message, true));
      }
    },
    "small add",
  );
  heading.append(tabs, create);
  app.replaceChildren(heading, notice("Loading companies…"));
  try {
    const result = await bridge.request("work-system/command", {
      name: "customFile.list",
      input: { extension: "company", kind: "folder" },
    });
    if (token !== generation) return;
    const entries = Array.isArray(result)
      ? result
      : (result?.items ?? result?.files);
    if (!Array.isArray(entries))
      throw new Error("The host did not return a Company file list.");
    const selection = /^\/company\/([^/]+)$/.exec(state.route)?.[1];
    const selectedUri = selection
      ? uri(decodeURIComponent(selection)).href
      : undefined;
    const selected = selectedUri
      ? entries.find((entry) => entry.resourceUri === selectedUri)
      : undefined;
    if (selectedUri && !selected)
      throw new Error("This Company file isn't available.");
    if (selected) {
      const company = await loadCompany(selected, false);
      if (token !== generation) return;
      app.replaceChildren(heading, summary(company), activitySection(company));
      publishContext(company);
      return;
    }
    const loaded = [];
    let failed = 0;
    // Keep host requests bounded when the workspace contains a large pipeline.
    for (let index = 0; index < entries.length; index += 8) {
      const slice = entries.slice(index, index + 8);
      const batch = await Promise.allSettled(
        slice.map(async (entry) => ({
          ...(await loadCompany(entry, false)),
          source: entry.source,
          path: entry.path,
          location: entry.location,
          modifiedAt: entry.modifiedAt,
        })),
      );
      if (token !== generation) return;
      batch.forEach((outcome, position) => {
        if (outcome.status === "fulfilled") {
          loaded.push(outcome.value);
          return;
        }
        loaded.push(unreadableCompany(slice[position], outcome.reason));
        // A missing local folder is expected on this device, and its row
        // already says so. Other failures also get the general notice.
        if (outcome.reason?.code !== "local_folder_required") failed++;
      });
    }
    loaded.sort(
      (a, b) =>
        displayName(a).localeCompare(displayName(b)) ||
        a.resourceUri.localeCompare(b.resourceUri),
    );
    app.replaceChildren(heading);
    if (state.route === "/pipeline") {
      const board = node("div", null, "board");
      // Column order is the order of stages above.
      for (const stage of stages) {
        const companies = loaded.filter(
          (company) => company.profile?.status === stage,
        );
        const column = node("section", null, "column");
        column.setAttribute("aria-label", stage);
        const title = node("h2");
        title.append(
          statusBadge(stage),
          node("span", String(companies.length), "muted"),
        );
        column.append(title, ...companies.map(card));
        board.append(column);
      }
      // Without a readable profile there is no stage, so these Companies get
      // their own last column instead of a guessed one.
      const unreadable = loaded.filter((company) => !company.profile);
      if (unreadable.length) {
        const column = node("section", null, "column");
        column.setAttribute("aria-label", "Unavailable");
        const title = node("h2");
        title.append(
          node("span", "Unavailable", "badge"),
          node("span", String(unreadable.length), "muted"),
        );
        column.append(title, ...unreadable.map(card));
        board.append(column);
      }
      app.append(board);
    } else if (loaded.length) {
      app.append(companyTable(loaded));
    } else app.append(notice("No companies yet."));
    if (failed)
      app.append(notice("Some Company files could not be opened.", true));
  } catch (error) {
    if (token === generation) showError(error, renderWorkspace);
  }
}

function renderCards(result) {
  const companies = result?.structuredContent?.companies;
  const panel = node("section", null, "stack");
  panel.append(node("h1", "CRM"));
  for (const company of Array.isArray(companies) ? companies : []) {
    const title = node("div", null, "row");
    title.append(node("strong", company.name), statusBadge(company.status));
    const item = node("div", null, "company");
    item.append(title, person(company.owner));
    panel.append(item);
  }
  if (panel.children.length === 1)
    panel.append(notice("No matching companies."));
  app.replaceChildren(panel);
}

bridge.on("ui/notifications/tool-input", ({ arguments: args }) => {
  if (surface !== "file" && surface !== "preview") return;
  if (state.inputFile?.resourceUri !== args?.file?.resourceUri) {
    closeActivity();
    commentGeneration++;
    state.comments = [];
    state.anchor = null;
    state.file = null;
    state.draft = null;
    app.replaceChildren(notice("Loading company…"));
  }
  state.inputFile = args?.file;
  void reloadSelected(!state.file);
});
bridge.on("ui/notifications/tool-result", (result) => {
  if (surface === "card") renderCards(result);
});
bridge.on("ui/notifications/host-context-changed", (context) => {
  const previous = state.route;
  applyContext(context);
  if (surface === "workspace" && previous !== state.route)
    void renderWorkspace();
  if (surface === "file" && state.file) {
    renderDetails();
    void loadComments();
  }
});
bridge.on("notifications/resources/updated", ({ uri: changed }) => {
  if (changed === state.file?.resourceUri) void reloadSelected();
});
bridge.on(
  "work-system/notifications/comments-changed",
  () => void loadComments(),
);
bridge.on(
  "work-system/notifications/anchor-selected",
  ({ threadId, anchor }) => {
    if (
      !hasFileComments() ||
      anchor?.plugin !== "crm" ||
      !hasSavedField(anchor.data?.field)
    )
      return;
    if (
      !state.comments.some(
        (c) =>
          c.id === threadId &&
          c.anchor?.plugin === "crm" &&
          c.anchor.data?.field === anchor.data?.field,
      )
    )
      return;
    state.anchor = threadId;
    highlightAnchor();
  },
);
bridge.on("ui/resource-teardown", () => {
  closeActivity();
  generation++;
  commentGeneration++;
  subscriptions.clear();
});

void (async () => {
  if (window.parent === window) {
    showError(new Error("Open this CRM view inside Work System."));
    return;
  }
  try {
    const initialized = await bridge.request("ui/initialize", {
      protocolVersion: "2026-01-26",
      appInfo: { name: "CRM", version: "0.1.0" },
      appCapabilities: { availableDisplayModes: ["inline", "fullscreen"] },
    });
    applyContext(initialized?.hostContext ?? {});
    bridge.notify("ui/notifications/initialized");
    const observer = new ResizeObserver(() => {
      bridge.notify("ui/notifications/size-changed", {
        height: Math.ceil(app.getBoundingClientRect().height),
        width: Math.ceil(app.getBoundingClientRect().width),
      });
    });
    observer.observe(app);
    bridge.on("ui/resource-teardown", () => observer.disconnect());
    if (surface === "workspace") await renderWorkspace();
  } catch (error) {
    showError(error);
  }
})();
