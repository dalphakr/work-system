import { LockKeyholeIcon } from "lucide-react";

export function PrivateBadge() {
  return (
    <span className="private-post" role="img" aria-label="Private, only you">
      <LockKeyholeIcon aria-hidden size={12} />
      <span>Private</span>
    </span>
  );
}
