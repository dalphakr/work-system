import { Button } from "@work-system/ui/components/ui/button";

/**
 * Who is looking, for where they can set the workspace's public HTTPS address (P-263).
 * - `this-device`: the owner on the Mac that runs the integrated server. Draws `Set public address`.
 * - `owner-integrated`: an owner of an integrated server on another device.
 * - `owner-standalone`: an owner of a server deployed on its own (Docker, AWS).
 * - `owner`: an owner whose server kind the app couldn't learn. Both places are named.
 * - `member`: anyone else asks the owner.
 */
export type PublicAddressViewer =
  | "this-device"
  | "owner-integrated"
  | "owner-standalone"
  | "owner"
  | "member";

const integratedPlace =
  "On the Mac that runs the server, set it in Settings › Server.";

function StandalonePlace() {
  return (
    <>
      On a Docker or cloud server, set{" "}
      <code className="font-mono">WORK_SYSTEM_PUBLIC_URL</code> and restart the
      server.
    </>
  );
}

/** The next step under a missing public address, matched to what the viewer can do. */
export function PublicAddressGuide({
  viewer,
  onSetPublicAddress,
  buttonSize = "xs",
}: {
  viewer: PublicAddressViewer;
  buttonSize?: "xs" | "sm";
  /** Opens `Settings › Server` (02 A-60). Needed for `this-device`. */
  onSetPublicAddress?: () => void;
}) {
  if (viewer === "this-device" && onSetPublicAddress) {
    return (
      <Button
        variant="outline"
        size={buttonSize}
        className="mt-1 w-fit"
        onClick={onSetPublicAddress}
      >
        Set public address
      </Button>
    );
  }
  if (viewer === "member") {
    return <p>Ask the workspace owner to set one.</p>;
  }
  if (viewer === "owner-integrated") {
    return <p>{integratedPlace}</p>;
  }
  if (viewer === "owner-standalone") {
    return (
      <p>
        <StandalonePlace />
      </p>
    );
  }
  return (
    <p>
      {integratedPlace} <StandalonePlace />
    </p>
  );
}
