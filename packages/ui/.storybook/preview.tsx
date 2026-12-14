import type { Preview } from "@storybook/react-vite";
import { TooltipProvider } from "../src/components/ui/tooltip";
import "../src/styles/globals.css";

const preview: Preview = {
  decorators: [
    (Story) => (
      <TooltipProvider>
        <Story />
      </TooltipProvider>
    ),
  ],
  parameters: {
    layout: "padded",
    viewport: {
      options: {
        figma: {
          name: "Figma frame 1728",
          styles: { width: "1728px", height: "1084px" },
          type: "desktop",
        },
        wide: {
          name: "Wide 1424",
          styles: { width: "1424px", height: "1084px" },
          type: "desktop",
        },
        medium: {
          name: "Medium 710",
          styles: { width: "710px", height: "1084px" },
          type: "tablet",
        },
        narrow: {
          name: "Narrow 480",
          styles: { width: "480px", height: "1084px" },
          type: "mobile",
        },
      },
    },
  },
};

export default preview;
