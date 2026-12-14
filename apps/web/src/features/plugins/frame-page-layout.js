// This module also runs inside the bundled renderer. Keep it free of imports.
const modal = ':modal,[aria-modal="true"],[data-slot="dialog-overlay"]';
const overlay = [
  modal,
  ":popover-open",
  '[role="dialog"]',
  '[role="menu"]',
  '[role="listbox"]',
  '[role="tooltip"]',
  '[data-slot="popover-content"]',
  '[data-slot="floating-panel"]',
].join(",");

function intersects(a, b) {
  return (
    a[0] < b.right &&
    a[0] + a[2] > b.left &&
    a[1] < b.bottom &&
    a[1] + a[3] > b.top
  );
}

function crop(a, left, top, right, bottom) {
  const x = Math.max(a[0], left),
    y = Math.max(a[1], top);
  return [
    x,
    y,
    Math.min(a[0] + a[2], right) - x,
    Math.min(a[1] + a[3], bottom) - y,
  ];
}

function supported(style) {
  // A two-dimensional translation is already reflected in the viewport rect.
  const matrix =
    style.transform === "none" ? null : new DOMMatrixReadOnly(style.transform);
  return (
    style.visibility === "visible" &&
    style.opacity === "1" &&
    style.pointerEvents !== "none" &&
    style.contentVisibility !== "hidden" &&
    (!matrix ||
      (matrix.is2D &&
        matrix.a === 1 &&
        matrix.b === 0 &&
        matrix.c === 0 &&
        matrix.d === 1)) &&
    !/\b(paint|strict|content)\b/.test(style.contain) &&
    style.scale === "none" &&
    style.rotate === "none" &&
    style.perspective === "none" &&
    style.clipPath === "none" &&
    style.clip === "auto" &&
    style.maskImage === "none" &&
    style.filter === "none" &&
    (!style.zoom || style.zoom === "normal" || Number(style.zoom) === 1)
  );
}

function covered(frame, clip) {
  const doc = frame.ownerDocument;
  for (const el of doc.querySelectorAll(overlay)) {
    if (
      el.contains(frame) ||
      !el.getClientRects().length ||
      getComputedStyle(el).visibility !== "visible"
    )
      continue;
    if (el.matches(modal) || intersects(clip, el.getBoundingClientRect()))
      return true;
  }
  // Include ordinary overlapping siblings, even those with pointer-events:none.
  // Range rects include descendants that extend outside their parent's box.
  const range = doc.createRange();
  for (let node = frame; node.parentElement; node = node.parentElement) {
    for (const sibling of node.parentElement.children) {
      if (
        sibling === node ||
        (!sibling.getClientRects().length &&
          getComputedStyle(sibling).display !== "contents")
      )
        continue;
      range.selectNode(sibling);
      if (
        Array.from(range.getClientRects()).some(
          (r) => r.width > 0 && r.height > 0 && intersects(clip, r),
        )
      )
        return true;
    }
  }
  return false;
}

// inner is measured by the trusted renderer of this proxy, on this leaf's port.
// The proxy fills its content box with one unscaled, borderless guest iframe.
export function measureFramePage(frame, inner) {
  const doc = frame.ownerDocument,
    win = doc.defaultView;
  if (
    !win ||
    doc.hidden ||
    !frame.isConnected ||
    frame.closest('[hidden],[inert],[aria-hidden="true"]')
  )
    return null;
  if (
    win.visualViewport &&
    (win.visualViewport.scale !== 1 ||
      win.visualViewport.offsetLeft ||
      win.visualViewport.offsetTop)
  )
    return null;
  const box = frame.getBoundingClientRect();
  if (!frame.clientWidth || !frame.clientHeight || !box.width || !box.height)
    return null;
  const style = win.getComputedStyle(frame);
  if (
    [
      style.paddingLeft,
      style.paddingRight,
      style.paddingTop,
      style.paddingBottom,
    ].some((v) => parseFloat(v) !== 0)
  )
    return null;
  const x = box.left + parseFloat(style.borderLeftWidth),
    y = box.top + parseFloat(style.borderTopWidth);
  const right = box.right - parseFloat(style.borderRightWidth),
    bottom = box.bottom - parseFloat(style.borderBottomWidth);
  const shifted = ([l, t, w, h]) => [x + l, y + t, w, h];
  let full = [x, y, right - x, bottom - y],
    clip = full;
  const rounded = [];
  if (inner) {
    if (
      inner.layout.viewportWidth !== frame.clientWidth ||
      inner.viewportHeight !== frame.clientHeight
    )
      return null;
    full = shifted(inner.layout.full);
    clip = shifted(inner.layout.clip);
    for (const [l, t, w, h, r] of inner.layout.rounded)
      rounded.push([x + l, y + t, w, h, r]);
  }
  clip = crop(clip, full[0], full[1], full[0] + full[2], full[1] + full[3]);
  clip = crop(clip, x, y, right, bottom);
  clip = crop(clip, 0, 0, win.innerWidth, win.innerHeight);
  for (let n = frame; n; n = n.parentElement) {
    const cs = win.getComputedStyle(n);
    if (!supported(cs)) return null;
    const cx = cs.overflowX !== "visible",
      cy = cs.overflowY !== "visible";
    if (!cx && !cy && n !== frame) continue;
    const r = n.getBoundingClientRect(),
      l = r.left + n.clientLeft,
      t = r.top + n.clientTop;
    clip = crop(
      clip,
      cx ? l : -Infinity,
      cy ? t : -Infinity,
      cx ? l + n.clientWidth : Infinity,
      cy ? t + n.clientHeight : Infinity,
    );
    const radii = [
      cs.borderTopLeftRadius,
      cs.borderTopRightRadius,
      cs.borderBottomRightRadius,
      cs.borderBottomLeftRadius,
    ];
    if (radii.some((v) => v !== radii[0] || !/^([0-9.]+)px$/.test(v)))
      return null;
    const radius = parseFloat(radii[0]);
    if (radius) {
      if (
        new Set([
          cs.borderLeftWidth,
          cs.borderRightWidth,
          cs.borderTopWidth,
          cs.borderBottomWidth,
        ]).size !== 1
      )
        return null;
      rounded.push([
        l,
        t,
        n.clientWidth,
        n.clientHeight,
        Math.max(0, radius - parseFloat(cs.borderLeftWidth)),
      ]);
    }
  }
  if (clip[2] <= 0 || clip[3] <= 0 || covered(frame, clip)) return null;
  return { full, clip, rounded, viewportWidth: win.innerWidth };
}

export function watchFramePage(frame, update) {
  const doc = frame.ownerDocument,
    win = doc.defaultView;
  const events = new win.AbortController();
  const opts = { capture: true, signal: events.signal };
  const changes = new win.MutationObserver(update);
  changes.observe(doc, {
    childList: true,
    subtree: true,
    attributes: true,
    characterData: true,
  });
  const size = new win.ResizeObserver(update);
  for (let n = frame; n; n = n.parentElement) size.observe(n);
  for (const type of [
    "scroll",
    "resize",
    "visibilitychange",
    "load",
    "toggle",
    "focusin",
    "focusout",
    "pointerover",
    "pointerout",
    "slotchange",
  ])
    win.addEventListener(type, update, opts);
  win.visualViewport?.addEventListener("resize", update, opts);
  win.visualViewport?.addEventListener("scroll", update, opts);
  doc.fonts?.addEventListener("loadingdone", update, opts);
  let ticking = 0;
  function tick() {
    ticking = 0;
    update();
    if (doc.getAnimations().some((a) => a.playState === "running"))
      ticking = win.requestAnimationFrame(tick);
  }
  function motion() {
    if (!ticking) tick();
  }
  for (const type of [
    "transitionrun",
    "animationstart",
    "transitionend",
    "animationend",
    "animationcancel",
    "transitioncancel",
  ])
    win.addEventListener(type, motion, opts);
  update();
  return () => {
    events.abort();
    changes.disconnect();
    size.disconnect();
    win.cancelAnimationFrame(ticking);
  };
}
