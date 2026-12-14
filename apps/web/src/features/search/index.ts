import { MessageSquare, Search } from "lucide-react";
import type { Feature } from "../../feature";
import { SearchReplyScreen } from "./reply";
import { SearchScreen } from "./screen";

export { useSearchSuggestions } from "./queries";
export { searchLocation } from "./state";

export const feature: Feature = {
  id: "search",
  screens: [
    {
      kind: "search",
      title: "Search",
      icon: Search,
      component: SearchScreen,
      // The query and filters are visits in this frame, not new text inputs.
      instanceKey: () => "search",
    },
    {
      kind: "search-reply",
      title: "Thread",
      icon: MessageSquare,
      component: SearchReplyScreen,
    },
  ],
};
