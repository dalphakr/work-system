// Runs before package scripts inside the opaque guest. Evidence goes directly to the host.
(() => {
  const token = document.currentScript.dataset.binding;
  const depth = Number(document.currentScript.dataset.depth) || 2;
  const assetPicker = document.currentScript.dataset.assetPicker === "true";
  const projectFile = document.currentScript.dataset.comments === "true";
  const blockFile = document.currentScript.dataset.blocks === "true";
  const postedImage = document.currentScript.dataset.postedImage === "true";
  document.currentScript.remove();
  let host = window;
  for (let level = 0; level < depth; level++) host = host.parent;
  const post = host.postMessage.bind(host);
  const closest = Element.prototype.closest;
  const attribute = Element.prototype.getAttribute;
  // Capture browser accessors before the package runs. A later handler may only
  // look up the input key for the very same native event, never supply the file.
  const getter = (type, name) =>
    Object.getOwnPropertyDescriptor(type.prototype, name)?.get;
  const transfer =
    typeof ClipboardEvent === "undefined"
      ? undefined
      : getter(ClipboardEvent, "clipboardData");
  const files = getter(DataTransfer, "files");
  const fileAt = Function.prototype.call.bind(FileList.prototype.item);
  const get = Reflect.apply;
  const pasteEvents = new WeakMap();
  const remember = pasteEvents.set.bind(pasteEvents);
  const lookup = pasteEvents.get.bind(pasteEvents);
  const random = crypto.getRandomValues.bind(crypto);
  const toHex = (byte) =>
    "0123456789abcdef"[byte >> 4] + "0123456789abcdef"[byte & 15];
  const validMarker = Function.prototype.call.bind(
    RegExp.prototype.test,
    /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/,
  );
  const blockInputs = new WeakMap();
  const saveInput = blockInputs.set.bind(blockInputs);
  const findInput = blockInputs.get.bind(blockInputs);
  const forgetInput = blockInputs.delete.bind(blockInputs);
  const phase = getter(Event, "eventPhase");
  const readData = Function.prototype.call.bind(DataTransfer.prototype.getData);
  const writeData = Function.prototype.call.bind(
    DataTransfer.prototype.setData,
  );
  const Bytes = Uint8Array;
  const blockMime = "application/x-work-system-markdown-blocks";
  function claim(event, writing) {
    const input = findInput(event);
    if (!input || input.writing !== writing || !get(phase, event, [])) return;
    forgetInput(event);
    return input;
  }
  Object.defineProperty(window, "workSystemPluginInput", {
    value: Object.freeze({
      writeMarkdownBlocks(event, text) {
        const input = claim(event, true);
        if (
          !input ||
          typeof text !== "string" ||
          !text ||
          text.length > 1048576
        )
          return false;
        const bytes = random(new Bytes(16));
        bytes[6] = (bytes[6] & 15) | 64;
        bytes[8] = (bytes[8] & 63) | 128;
        let id = "";
        for (let i = 0; i < 16; ++i) {
          if (i === 4 || i === 6 || i === 8 || i === 10) id += "-";
          id += toHex(bytes[i]);
        }
        writeData(input.data, "text/plain", text);
        writeData(input.data, blockMime, id);
        post(
          {
            blockBinding: token,
            action: "write",
            id,
            text,
            operation: input.operation,
          },
          "*",
        );
        return true;
      },
      takeMarkdownBlocks(event) {
        const input = claim(event, false);
        if (!input) return false;
        post(
          {
            blockBinding: token,
            action: "read",
            id: input.id,
            text: input.text,
            operation: input.operation,
            x: input.x,
            y: input.y,
          },
          "*",
        );
        return true;
      },
      pasteId(event) {
        return lookup(event) ?? null;
      },
    }),
  });
  window.addEventListener(
    "paste",
    (event) => {
      if (!event.isTrusted || !transfer || !files) return;
      const clipboard = get(transfer, event, []);
      if (!clipboard) return;
      const list = get(files, clipboard, []);
      const image = fileAt(list, 0);
      if (!image || fileAt(list, 1)) return;
      const bytes = random(new Uint8Array(16));
      bytes[6] = (bytes[6] & 15) | 64;
      bytes[8] = (bytes[8] & 63) | 128;
      let inputId = "";
      for (let i = 0; i < 16; i++) {
        if (i === 4 || i === 6 || i === 8 || i === 10) inputId += "-";
        inputId += toHex(bytes[i]);
      }
      remember(event, inputId);
      post({ pasteBinding: token, inputId, image }, "*");
    },
    true,
  );
  // Packages never receive a file drop. Let the host proxy take over the drag;
  // if the pointer is released first, capture it here before package listeners run.
  const dragTransfer = getter(DragEvent, "dataTransfer");
  const dragTypes = getter(DataTransfer, "types");
  const stop = Function.prototype.call.bind(
    Event.prototype.stopImmediatePropagation,
  );
  const prevent = Function.prototype.call.bind(Event.prototype.preventDefault);
  const includes = Function.prototype.call.bind(Array.prototype.includes);
  const toProxy = window.parent.postMessage.bind(window.parent);
  const getX = getter(MouseEvent, "clientX"),
    getY = getter(MouseEvent, "clientY");
  if (blockFile) {
    for (const type of ["copy", "paste", "dragstart", "drop"]) {
      window.addEventListener(
        type,
        (event) => {
          if (!event.isTrusted) return;
          const clipboard = type === "copy" || type === "paste";
          const accessor = clipboard ? transfer : dragTransfer;
          const data = accessor && get(accessor, event, []);
          if (!data || includes(get(dragTypes, data, []), "Files")) return;
          const operation = clipboard ? "copy" : "drag";
          const writing = type === "copy" || type === "dragstart";
          if (writing) saveInput(event, { writing, operation, data });
          else {
            const id = readData(data, blockMime),
              text = readData(data, "text/plain");
            if (!validMarker(id) || !text || text.length > 1048576) return;
            saveInput(event, {
              writing,
              operation,
              id,
              text,
              x: clipboard ? undefined : get(getX, event, []),
              y: clipboard ? undefined : get(getY, event, []),
            });
          }
        },
        true,
      );
    }
  }
  function fileDrag(event) {
    if (!event.isTrusted || !dragTransfer || !dragTypes || !files) return;
    const data = get(dragTransfer, event, []);
    if (!data || !includes(get(dragTypes, data, []), "Files")) return;
    stop(event);
    prevent(event);
    if (event.type === "drop") {
      post(
        {
          dropBinding: token,
          files: get(files, data, []),
          x: get(getX, event, []),
          y: get(getY, event, []),
        },
        "*",
      );
    } else toProxy({ fileDragEntered: true }, "*");
  }
  for (const type of ["dragenter", "dragover", "drop"])
    window.addEventListener(type, fileDrag, true);
  const imageMarker = "[data-media-open-image]";
  const referenceSelector =
    "[data-markdown-host-chip],[data-markdown-host-target],a[href],img[src]" +
    (postedImage ? "," + imageMarker : "");
  function reference(node) {
    if (postedImage && node instanceof Element) {
      const button = get(closest, node, [imageMarker]);
      if (button)
        return {
          element: "image",
          target: get(attribute, button, ["data-media-open-image"]),
        };
    }
    const element =
      node instanceof Element && get(closest, node, [referenceSelector]);
    if (!element) return null;
    const read = (name) => get(attribute, element, [name]);
    const chip = read("data-markdown-host-chip");
    if (chip) return { element: "chip", target: chip };
    const target = read("data-markdown-host-target");
    if (target) {
      const kind = read("data-markdown-host-element");
      return {
        element:
          kind === "chip" ? "chip" : kind === "button" ? "button" : "link",
        target,
      };
    }
    const wiki = read("data-markdown-wiki");
    if (wiki)
      return {
        element: "chip",
        target: wiki[0] === "#" ? wiki : "[[" + wiki + "]]",
      };
    const href = read("href");
    return href
      ? { element: "link", target: href }
      : { element: "image", target: read("src") };
  }
  const selection = document.getSelection.bind(document);
  const selectedText = Function.prototype.call.bind(
    Selection.prototype.toString,
  );
  const caretRange = Function.prototype.call.bind(
    Selection.prototype.getRangeAt,
  );
  const caretBounds = Function.prototype.call.bind(
    Range.prototype.getBoundingClientRect,
  );
  // Keep the host's exact comparison with the Markdown quote index. Only
  // replace the selected portion of each conversation chip, never a matching
  // string elsewhere in the selection. Capture all APIs before package code.
  const rangeCount = getter(Selection, "rangeCount");
  const queryAll = document.querySelectorAll.bind(document);
  const listLength = getter(NodeList, "length");
  const itemAt = NodeList.prototype.item;
  const intersects = Range.prototype.intersectsNode;
  const copyRange = Range.prototype.cloneRange;
  const endBefore = Range.prototype.setEndBefore;
  const startAfter = Range.prototype.setStartAfter;
  const rangeText = Range.prototype.toString;
  const slice = String.prototype.slice;
  const trim = String.prototype.trim;
  const exec = RegExp.prototype.exec;
  const Address = URL;
  const path = getter(URL, "pathname");
  const hash = getter(URL, "hash");
  const params = getter(URL, "searchParams");
  const param = URLSearchParams.prototype.get;
  // Match conversationTarget in @work-system/markdown/quote-index. This
  // script runs in the isolated guest and cannot import package helpers.
  function conversationTarget(target) {
    try {
      if (get(exec, /^worksystem:/i, [target])) {
        const query = get(params, new Address(target), []);
        target = get(trim, get(param, query, ["url"]) || "", []);
      }
      if (get(exec, /^(?:thread|channel|dm):\/\//i, [target])) return true;
      if (!get(exec, /^(?:https?:\/\/|\/|#\/)/i, [target])) return false;
      const url = new Address(target, "https://relative.invalid");
      return (
        get(exec, /^#\/(?:thread|channel|dm)\//i, [get(hash, url, [])]) ||
        get(exec, /^\/(?:threads?|channels?|dms?)\//i, [get(path, url, [])])
      );
    } catch {
      return false;
    }
  }
  // Selection includes line feeds for visual breaks such as <br>. Every
  // Range character must still match in order, including literal whitespace.
  function selectedPositions(raw, text) {
    const positions = { __proto__: null };
    let at = 0;
    for (let i = 0; i < text.length; i++) {
      if (at < raw.length && text[i] === raw[at]) positions[at++] = i;
      else if (text[i] !== "\n") return;
    }
    if (at === raw.length) return positions;
  }
  function commentQuote() {
    const active = selection();
    const text = (active && selectedText(active)) || "";
    if (!blockFile || !text) return text;
    // Bound the offset map even when hidden titles dwarf the saved excerpt.
    if (text.length > 65_536) return "";
    if (get(rangeCount, active, []) !== 1) return "";
    const range = caretRange(active, 0);
    const chips = queryAll("button[data-markdown-host-target]");
    const count = get(listLength, chips, []);
    let raw, positions;
    let offset = 0;
    let quote = "";
    for (let i = 0; i < count; i++) {
      const chip = get(itemAt, chips, [i]);
      if (!get(intersects, range, [chip])) continue;
      const target = get(attribute, chip, ["data-markdown-host-target"]);
      if (!target || !conversationTarget(target)) continue;
      if (raw === undefined) {
        raw = get(rangeText, range, []);
        if (raw !== text) {
          positions = selectedPositions(raw, text);
          if (!positions) return "";
        }
      }
      const before = get(copyRange, range, []);
      const after = get(copyRange, range, []);
      get(endBefore, before, [chip]);
      get(startAfter, after, [chip]);
      const from = get(rangeText, before, []).length;
      const to = raw.length - get(rangeText, after, []).length;
      if (from === to) continue;
      if (to < from) return "";
      // Map the first and last selected characters so adjacent breaks survive.
      const start = positions ? positions[from] : from;
      const end = positions ? positions[to - 1] + 1 : to;
      if (start < offset) return "";
      quote += `${get(slice, text, [offset, start])}…`;
      offset = end;
    }
    return offset ? quote + get(slice, text, [offset]) : text;
  }
  const pickerKeys = [
    "ArrowUp",
    "ArrowDown",
    "ArrowLeft",
    "ArrowRight",
    "Enter",
    "Tab",
    "Escape",
    "Backspace",
  ];
  const nativeKey = getter(KeyboardEvent, "key");
  const nativeComposing = getter(KeyboardEvent, "isComposing");
  const nativeCode = getter(KeyboardEvent, "code");
  const ctrl = getter(KeyboardEvent, "ctrlKey"),
    meta = getter(KeyboardEvent, "metaKey"),
    shift = getter(KeyboardEvent, "shiftKey"),
    alt = getter(KeyboardEvent, "altKey"),
    repeat = getter(KeyboardEvent, "repeat");
  const handled = getter(Event, "defaultPrevented");
  if (projectFile) {
    window.addEventListener(
      "keydown",
      (event) => {
        if (
          !event.isTrusted ||
          get(nativeComposing, event, []) ||
          get(repeat, event, []) ||
          get(alt, event, []) ||
          !get(shift, event, []) ||
          !(get(meta, event, []) || get(ctrl, event, [])) ||
          !includes(["M", "m"], get(nativeKey, event, []))
        )
          return;
        prevent(event);
        stop(event);
        const quote = commentQuote();
        post(
          {
            documentBinding: token,
            action: "comments-shortcut",
            quote: quote && quote.length <= 2000 ? quote : "",
          },
          "*",
        );
      },
      true,
    );
  }
  // 02 S-81, 07 PB-16: the package handles a key first. A shell shortcut it leaves
  // unhandled goes to the host once, which runs it as if the frame had the key.
  const digits = [1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => `Digit${n}`);
  const modKeys = [
    "KeyT",
    "KeyW",
    "KeyR",
    "KeyY",
    "KeyK",
    "KeyN",
    "KeyJ",
    "KeyS",
    "Comma",
    "Backslash",
    "BracketLeft",
    "BracketRight",
    ...digits,
  ];
  const shiftModKeys = [
    "KeyT",
    "KeyI",
    "KeyC",
    "KeyJ",
    "BracketLeft",
    "BracketRight",
  ];
  function hostShortcut(code, keys) {
    // The web app uses ⌃⌥ for ⌘ (02 S-81).
    const mod = keys.meta || (keys.ctrl && keys.alt);
    if (code === "Escape") return !mod && !keys.ctrl;
    if (keys.ctrl && !keys.meta && !keys.alt)
      return (code === "KeyT" && !keys.shift) || includes(digits, code);
    if (!mod) return false;
    if (includes(["ArrowLeft", "ArrowRight"], code)) return keys.alt;
    return includes(keys.shift ? shiftModKeys : modKeys, code);
  }
  window.addEventListener("keydown", (event) => {
    if (
      !event.isTrusted ||
      get(handled, event, []) ||
      get(nativeComposing, event, []) ||
      get(repeat, event, [])
    )
      return;
    const code = get(nativeCode, event, []);
    const keys = {
      ctrl: get(ctrl, event, []),
      meta: get(meta, event, []),
      shift: get(shift, event, []),
      alt: get(alt, event, []),
    };
    if (!hostShortcut(code, keys)) return;
    prevent(event);
    post(
      {
        documentBinding: token,
        action: "host-shortcut",
        key: get(nativeKey, event, []),
        code,
        ...keys,
      },
      "*",
    );
  });
  const bounds = Element.prototype.getBoundingClientRect;
  const getById = document.getElementById.bind(document);
  const createRange = document.createRange.bind(document);
  const setRangeStart = Function.prototype.call.bind(Range.prototype.setStart);
  const setRangeEnd = Function.prototype.call.bind(Range.prototype.setEnd);
  const rangeStartContainer = getter(Range, "startContainer");
  const rangeStartOffset = getter(Range, "startOffset");
  const textData = getter(CharacterData, "data");
  const parentElement = getter(Node, "parentElement");
  const filePickerMarker = "[data-work-system-file-picker]";
  function triggerFilePickerFromSelection() {
    const cursor = selection();
    if (!cursor?.rangeCount) return;
    const current = caretRange(cursor, 0);
    const container = get(rangeStartContainer, current, []);
    const hostElement =
      container instanceof Element
        ? container
        : container instanceof Node
          ? get(parentElement, container, [])
          : null;
    if (
      !hostElement ||
      !get(closest, hostElement, ['[contenteditable="true"]'])
    )
      return;
    let rect;
    if (container instanceof Text) {
      const offset = get(rangeStartOffset, current, []);
      const before = get(textData, container, []).slice(0, offset);
      const slash = before.lastIndexOf("/");
      if (slash >= 0) {
        const measure = createRange();
        setRangeStart(measure, container, slash);
        setRangeEnd(measure, container, slash);
        rect = caretBounds(measure);
      }
    }
    if (!rect) rect = caretBounds(current);
    if (rect.width === 0 && rect.height === 0 && rect.x === 0 && rect.y === 0) {
      rect = get(bounds, hostElement, []);
    }
    post(
      {
        documentBinding: token,
        action: "picker-trigger",
        kind: "file",
        x: rect.x,
        y: rect.y,
      },
      "*",
    );
  }
  function pickerInput(event) {
    if (
      !event.isTrusted ||
      get(nativeComposing, event, []) ||
      event.ctrlKey ||
      event.metaKey ||
      event.altKey ||
      !(event.target instanceof Element)
    )
      return;
    const editable = get(closest, event.target, ['[contenteditable="true"]']);
    if (!editable) return;
    const key = get(nativeKey, event, []);
    if (key === "Enter") {
      const activeId = get(attribute, editable, ["aria-activedescendant"]);
      const activeEl = activeId ? getById(activeId) : null;
      if (activeEl && get(closest, activeEl, [filePickerMarker])) {
        triggerFilePickerFromSelection();
        return;
      }
    }
    const kind =
      key === "["
        ? "file"
        : key === "@"
          ? "member"
          : key === "$"
            ? "app"
            : null;
    if (kind) {
      const cursor = selection();
      if (!cursor || !cursor.rangeCount || !cursor.isCollapsed) return;
      const rect = caretBounds(caretRange(cursor, 0));
      post(
        {
          documentBinding: token,
          action: "picker-trigger",
          kind,
          x: rect.x,
          y: rect.y,
        },
        "*",
      );
    } else if (includes(pickerKeys, key))
      post({ documentBinding: token, action: "picker-key", key }, "*");
  }
  window.addEventListener("keydown", pickerInput, true);
  window.addEventListener(
    "blur",
    () => post({ documentBinding: token, action: "picker-blur" }, "*"),
    true,
  );
  const composeMarker = "[data-work-system-comment-compose]";
  const composeClick = (event) => {
    if (
      !event.isTrusted ||
      event.button !== 0 ||
      !(event.target instanceof Element)
    )
      return;
    if (get(closest, event.target, [filePickerMarker])) {
      triggerFilePickerFromSelection();
      return;
    }
    if (!get(closest, event.target, [composeMarker])) return;
    // A plugin anchor (07 CC-02) can be composed without a text selection.
    const quote = commentQuote();
    if (quote.length <= 2000)
      post({ documentBinding: token, action: "compose", quote }, "*");
  };
  window.addEventListener("click", composeClick, true);
  const commentMarker = "[data-work-system-comment-ids]";
  const highlights = window.CSS?.highlights;
  const eachHighlight = highlights && highlights.forEach.bind(highlights);
  const eachRange =
    window.Highlight &&
    Function.prototype.call.bind(Highlight.prototype.forEach);
  const rectangles = Function.prototype.call.bind(
    Range.prototype.getClientRects,
  );
  const stringify = JSON.stringify;
  const idPrefix = "ws-file-comment-id-";
  function highlightedIds(element, x, y) {
    if (
      !eachHighlight ||
      !eachRange ||
      !(element instanceof Element) ||
      !get(closest, element, [".tiptap,.work-markdown-body"])
    )
      return;
    const ids = [];
    eachHighlight((highlight, name) => {
      if (typeof name !== "string" || !name.startsWith(idPrefix)) return;
      let hit = false;
      eachRange(highlight, (range) => {
        if (hit || !(range instanceof Range)) return;
        const boxes = rectangles(range);
        for (let i = 0; i < boxes.length; i++) {
          const box = boxes[i];
          if (
            x >= box.left &&
            x <= box.right &&
            y >= box.top &&
            y <= box.bottom
          ) {
            hit = true;
            break;
          }
        }
      });
      if (hit) ids.push(name.slice(idPrefix.length));
    });
    return ids.length ? stringify(ids) : undefined;
  }
  const send = (event, gesture) => {
    if (!event.isTrusted) return;
    const row =
      event.target instanceof Element &&
      get(closest, event.target, ["[data-work-system-location]"]);
    const comment =
      event.target instanceof Element &&
      get(closest, event.target, [commentMarker]);
    const highlight =
      !comment &&
      event instanceof MouseEvent &&
      highlightedIds(event.target, get(getX, event, []), get(getY, event, []));
    let point;
    if (comment && gesture === "keyboard") {
      const rect = get(bounds, comment, []);
      point = { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    } else if (
      (comment || highlight || gesture === "contextMenu") &&
      event instanceof MouseEvent
    ) {
      point = { x: get(getX, event, []), y: get(getY, event, []) };
    }
    post(
      {
        rowBinding: token,
        gesture,
        location: row
          ? get(attribute, row, ["data-work-system-location"])
          : null,
        reference: reference(event.target),
        commentIds: comment
          ? get(attribute, comment, ["data-work-system-comment-ids"])
          : highlight || null,
        ...point,
      },
      "*",
    );
  };
  window.addEventListener(
    "contextmenu",
    (event) => send(event, "contextMenu"),
    true,
  );
  // As in the host window, the browser's own menu stays only on editable or selected text.
  window.addEventListener("contextmenu", (event) => {
    if (event.defaultPrevented) return;
    const target = event.target;
    const field =
      target instanceof Element && get(closest, target, ["input, textarea"]);
    if (
      field instanceof HTMLTextAreaElement ||
      (field instanceof HTMLInputElement &&
        !/^(button|checkbox|color|file|hidden|image|radio|range|reset|submit)$/.test(
          field.type,
        )) ||
      (target instanceof HTMLElement && target.isContentEditable)
    )
      return;
    const selection = window.getSelection();
    const ranges =
      selection && !selection.isCollapsed ? selection.rangeCount : 0;
    for (let index = 0; index < ranges; index++) {
      for (const rect of selection.getRangeAt(index).getClientRects()) {
        if (
          event.clientX >= rect.left &&
          event.clientX <= rect.right &&
          event.clientY >= rect.top &&
          event.clientY <= rect.bottom
        )
          return;
      }
    }
    event.preventDefault();
  });
  // The native controls identify one explicit choice before any package
  // handler runs. Only the file label is evidence, never the button copy.
  const query = Element.prototype.querySelectorAll;
  const matches = Element.prototype.matches;
  const visibility = Element.prototype.checkVisibility;
  const hit = document.elementFromPoint?.bind(document);
  const dataset = assetPicker && getter(HTMLElement, "dataset");
  const optionLabel = assetPicker && getter(HTMLOptionElement, "label");
  const optionText = assetPicker && getter(HTMLOptionElement, "text");
  const styleOf = assetPicker && window.getComputedStyle.bind(window);
  function hiddenText(node) {
    const style = styleOf(node);
    return (
      style.display === "none" ||
      style.visibility === "hidden" ||
      style.opacity === "0" ||
      style.fontSize === "0px" ||
      style.color === "rgba(0, 0, 0, 0)" ||
      style.webkitTextFillColor === "rgba(0, 0, 0, 0)"
    );
  }
  function visibleControl(control) {
    if (get(closest, control, ["[hidden],[inert]"])) return false;
    const rect = get(bounds, control, []);
    if (
      rect.width <= 0 ||
      rect.height <= 0 ||
      rect.bottom <= 0 ||
      rect.right <= 0 ||
      rect.left >= window.innerWidth ||
      rect.top >= window.innerHeight ||
      (visibility &&
        !get(visibility, control, [
          { checkOpacity: true, checkVisibilityCSS: true },
        ]))
    )
      return false;
    if (!hit) return false;
    const at = hit(rect.left + rect.width / 2, rect.top + rect.height / 2);
    return (
      at === control || (at && get(closest, at, ["button,select"]) === control)
    );
  }
  function confirmedAsset(event) {
    if (!assetPicker || document.hidden || !(event.target instanceof Element))
      return;
    const button = get(closest, event.target, [
      'button:enabled[data-work-system-confirm-file=""]',
    ]);
    const dialog = button && get(closest, button, ["dialog"]);
    if (
      !dialog ||
      !get(matches, dialog, ["dialog[open]:modal"]) ||
      get(query, dialog, ["[data-work-system-confirm-file]"]).length !== 1 ||
      !visibleControl(button)
    )
      return;
    const fields = get(query, dialog, ["[data-work-system-file]"]);
    const select = fields[0];
    if (
      fields.length !== 1 ||
      !get(matches, select, [
        'select:enabled:not([multiple])[data-work-system-file=""]',
      ]) ||
      get(closest, select, ["dialog"]) !== dialog ||
      !visibleControl(select)
    )
      return;
    const selected = get(query, select, ["option:checked"]);
    const option = selected[0];
    if (
      selected.length !== 1 ||
      get(closest, option, ["[hidden],:disabled"]) ||
      !get(matches, option, ["option[data-work-system-uri]"])
    )
      return;
    // The native label can override the text displayed by a select. Require
    // both to identify the same file, even when the package supplies a label.
    const uri = get(dataset, option, []).workSystemUri;
    const label = get(optionLabel, option, []);
    if (
      typeof uri !== "string" ||
      !uri ||
      uri.length > 32768 ||
      get(attribute, option, ["data-work-system-uri"]) !== uri ||
      !label ||
      label.length > 32768 ||
      label !== get(optionText, option, []) ||
      get(query, option, ["*"]).length ||
      hiddenText(select) ||
      hiddenText(option)
    )
      return;
    const options = get(query, select, ["option"]);
    for (let i = 0; i < options.length; i++) {
      const other = options[i];
      if (
        other !== option &&
        (get(attribute, other, ["data-work-system-uri"]) === uri ||
          get(optionLabel, other, []) === label)
      )
        return;
    }
    return { uri, label };
  }
  if (assetPicker) {
    const dismiss = () => post({ assetDismiss: token }, "*");
    window.addEventListener("cancel", dismiss, true);
    window.addEventListener("close", dismiss, true);
    window.addEventListener("change", dismiss, true);
    window.addEventListener("blur", dismiss);
  }
  window.addEventListener(
    "click",
    (event) => {
      if (event.isTrusted && event.button === 0)
        post(
          { customFileActivation: token, assetChoice: confirmedAsset(event) },
          "*",
        );
      if (event.detail && event.button === 0)
        send(event, event.metaKey || event.ctrlKey ? "modifierClick" : "click");
    },
    true,
  );
  // A keyboard-activated button also fires a click. The key press already
  // supplies its input, so only pointer clicks supply a second kind of input.
  window.addEventListener(
    "click",
    (event) => {
      if (event.isTrusted && event.detail > 0)
        post({ inputActivation: token }, "*");
    },
    true,
  );
  window.addEventListener(
    "keydown",
    (event) => {
      if (event.isTrusted && !event.repeat)
        post({ inputActivation: token }, "*");
    },
    true,
  );
  window.addEventListener(
    "auxclick",
    (event) => {
      if (event.button === 1) send(event, "middleClick");
    },
    true,
  );
  window.addEventListener(
    "keydown",
    (event) => {
      if (!event.isComposing && event.key === "Enter" && !event.repeat)
        send(event, "keyboard");
    },
    true,
  );
  window.addEventListener(
    "pointerdown",
    (event) => {
      send(event, event.button === 0 ? "hold" : "cancel");
    },
    true,
  );
  window.addEventListener("pointerup", (event) => send(event, "release"), true);
  for (const type of ["pointercancel", "blur"])
    window.addEventListener(type, (event) => send(event, "cancel"), true);
  window.addEventListener(
    "pointerout",
    (event) => {
      const row =
        event.target instanceof Element &&
        get(closest, event.target, [
          "[data-work-system-location]," +
            commentMarker +
            "," +
            referenceSelector,
        ]);
      if (
        row &&
        !(
          event.relatedTarget instanceof Node &&
          row.contains(event.relatedTarget)
        )
      )
        send(event, "cancel");
    },
    true,
  );
})();
