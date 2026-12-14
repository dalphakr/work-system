import layout from "./frame-page-layout.js?raw";
import renderer from "./frame-page-renderer.js?raw";

// The sandboxed renderer and its host measure clipping with the same code.
export const framePageScript = `<script type="module">${layout}\n${renderer}\nstartFramePages(measureFramePage, watchFramePage);</script>`;
