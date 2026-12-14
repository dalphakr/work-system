const bridge = globalThis.boardBridge;
const app = document.getElementById("app");
const surface = document.body.dataset.surface;
const columns = ["Todo", "Doing", "Done"];
const state = {
  context: {},
  file: null,
  cards: [],
  loaded: false,
  error: "",
  busy: false,
};
let generation = 0;

function node(tag, text, className) {
  const result = document.createElement(tag);
  if (text !== null && text !== undefined) result.textContent = text;
  if (className) result.className = className;
  return result;
}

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

function applyContext(next) {
  state.context = { ...state.context, ...next };
  const tokens = state.context.styles?.variables ?? {};
  for (const name of Object.keys(tokens)) {
    if (name.startsWith("--") && typeof tokens[name] === "string")
      document.documentElement.style.setProperty(name, tokens[name]);
  }
  const theme = state.context.theme;
  if (theme === "light" || theme === "dark")
    document.documentElement.style.colorScheme = theme;
}

// The board's database is board.db inside the Board folder (07 CF-23).
function databaseUri(file) {
  const root = new URL(file.resourceUri);
  const result = new URL(root.href);
  result.pathname = `${root.pathname}/board.db`;
  return result.href;
}

function pinned(file) {
  return new URL(file.resourceUri).searchParams.has("ref");
}

function writable() {
  return (
    surface === "file" &&
    Boolean(state.file) &&
    !pinned(state.file) &&
    state.context["work-system/context"]?.file?.writable === true
  );
}

function boardName(file) {
  const name = typeof file?.name === "string" ? file.name : "Board";
  return name.replace(/\.board$/i, "") || name;
}

function sqlite(method, sql, params) {
  return bridge.request(`work-system/sqlite.${method}`, {
    uri: databaseUri(state.file),
    sql,
    ...(params && { params }),
  });
}

async function load() {
  if (!state.file) return;
  const current = ++generation;
  try {
    const result = await sqlite(
      "query",
      'SELECT id, title, "column", position FROM cards ORDER BY position, id',
    );
    if (current !== generation) return;
    state.cards = result.rows.map(([id, title, column]) => ({
      id,
      title: typeof title === "string" ? title : String(title ?? ""),
      column: columns.includes(column) ? column : "Todo",
    }));
    state.loaded = true;
    state.error = "";
  } catch (error) {
    if (current !== generation) return;
    state.error = error?.message || "The board could not be loaded.";
  }
  render();
}

// Each change is one sqlite.exec, so it commits to the working copy at once.
async function change(method, sql, params) {
  if (state.busy) return;
  state.busy = true;
  render();
  try {
    await sqlite(method, sql, params);
    state.error = "";
  } catch (error) {
    state.error = error?.message || "The board could not be saved.";
  } finally {
    state.busy = false;
  }
  await load();
}

function addCard(title) {
  return change(
    "exec",
    "INSERT INTO cards (title, \"column\", position) VALUES (?, 'Todo', (SELECT COALESCE(MAX(position), 0) + 1 FROM cards))",
    [title],
  );
}

function moveCard(card, column) {
  return change(
    "exec",
    'UPDATE cards SET "column" = ?, position = (SELECT COALESCE(MAX(position), 0) + 1 FROM cards) WHERE id = ?',
    [column, card.id],
  );
}

async function archiveDone() {
  if (state.busy) return;
  state.busy = true;
  render();
  try {
    const result = await bridge.request("tools/call", {
      name: "archive_done",
      arguments: {
        file: { name: state.file.name, resourceUri: state.file.resourceUri },
      },
    });
    state.error = result?.isError
      ? result.content?.[0]?.text || "Done cards could not be archived."
      : "";
  } catch (error) {
    state.error = error?.message || "Done cards could not be archived.";
  } finally {
    state.busy = false;
  }
  await load();
}

// Plugin screens run in a sandbox without allow-forms, so a <form> never
// submits. The button's click and the input's Enter add the card instead.
function addForm() {
  const form = node("div", null, "add");
  const input = node("input");
  input.name = "title";
  input.placeholder = "New card";
  input.maxLength = 200;
  input.setAttribute("aria-label", "Card title");
  const submit = () => {
    const title = input.value.trim();
    if (title) void addCard(title);
  };
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.isComposing) submit();
  });
  const add = button("Add card", submit, "primary");
  add.disabled = state.busy;
  form.append(input, add);
  return form;
}

function cardItem(card, editable) {
  const item = node("li", null, "card");
  item.append(node("span", card.title || "Untitled", "title"));
  if (editable) {
    const moves = node("div", null, "moves");
    for (const column of columns) {
      if (column === card.column) continue;
      const move = button(column, () => void moveCard(card, column), "ghost");
      move.setAttribute("aria-label", `Move ${card.title} to ${column}`);
      move.disabled = state.busy;
      moves.append(move);
    }
    item.append(moves);
  }
  return item;
}

function renderBoard() {
  const editable = writable();
  const header = node("header", null, "header");
  header.append(node("h1", boardName(state.file)));
  const doneCount = state.cards.filter((card) => card.column === "Done").length;
  if (editable) {
    const archive = button("Archive done", () => void archiveDone());
    archive.disabled = state.busy || doneCount === 0;
    header.append(archive);
  } else header.append(node("span", "Read only", "badge"));
  const parts = [header];
  if (state.error) parts.push(notice(state.error, true));
  if (editable) parts.push(addForm());
  if (!state.cards.length) parts.push(notice("No cards yet."));
  const grid = node("div", null, "columns");
  for (const column of columns) {
    const cards = state.cards.filter((card) => card.column === column);
    const section = node("section", null, "column");
    section.setAttribute("aria-label", column);
    const title = node("h2", null, "row");
    title.append(
      node("span", column),
      node("span", String(cards.length), "count"),
    );
    const list = node("ul");
    for (const card of cards) list.append(cardItem(card, editable));
    section.append(title, list);
    grid.append(section);
  }
  parts.push(grid);
  app.replaceChildren(...parts);
}

function renderPreview() {
  const parts = [node("h1", boardName(state.file))];
  if (state.error) parts.push(notice(state.error, true));
  else if (!state.cards.length) parts.push(notice("No cards"));
  else {
    const list = node("ul", null, "counts");
    for (const column of columns) {
      const item = node("li", null, "row");
      item.append(
        node("span", column),
        node(
          "span",
          String(state.cards.filter((card) => card.column === column).length),
          "count",
        ),
      );
      list.append(item);
    }
    parts.push(list);
  }
  app.replaceChildren(...parts);
}

function render() {
  if (!state.file) return;
  // A host context change can arrive before the first query returns.
  if (!state.loaded && !state.error)
    app.replaceChildren(notice("Loading board…"));
  else if (surface === "preview") renderPreview();
  else renderBoard();
}

bridge.on("ui/notifications/tool-input", ({ arguments: args }) => {
  if (typeof args?.file?.resourceUri !== "string") return;
  if (state.file?.resourceUri !== args.file.resourceUri) {
    state.cards = [];
    state.loaded = false;
    app.replaceChildren(notice("Loading board…"));
  }
  state.file = args.file;
  void load();
});
bridge.on("ui/notifications/host-context-changed", (context) => {
  applyContext(context);
  render();
});
// 07 CF-25: a commit outside this screen arrives as changed without an etag.
bridge.on("notifications/resources/updated", ({ uri }) => {
  if (uri === state.file?.resourceUri) void load();
});
bridge.on("ui/resource-teardown", () => {
  generation++;
});

void (async () => {
  if (window.parent === window) {
    app.replaceChildren(notice("Open this board inside Work System.", true));
    return;
  }
  try {
    const initialized = await bridge.request("ui/initialize", {
      protocolVersion: "2026-01-26",
      appInfo: { name: "Board", version: "0.1.0" },
      appCapabilities: { availableDisplayModes: ["inline"] },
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
  } catch (error) {
    app.replaceChildren(
      notice(error?.message || "The board could not be loaded.", true),
    );
  }
})();
