import openaiCompat from "./openai-compat.js?raw";

/** 07 PB-08: the window.openai script with the frame's saved widget state. */
export function openaiCompatScript(widgetState: unknown) {
  const state = JSON.stringify(widgetState ?? null)
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
  return `<script data-widget-state="${state}">${openaiCompat}</script>`;
}
