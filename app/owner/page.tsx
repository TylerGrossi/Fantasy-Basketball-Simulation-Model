import type { Metadata } from "next";
import OwnerSignIn from "@/components/OwnerSignIn";
import { headers } from "next/headers";
import { isOwner, mcpKey, ownerConfigured } from "@/lib/owner";

export const metadata: Metadata = { robots: { index: false } };

/** Where the owner unlocks his own pages on a device. Linked only from a locked page. */
export default async function Page() {
  const owner = await isOwner();
  const host = (await headers()).get("host");
  return (
    <>
      <h1>Owner</h1>
      <OwnerSignIn signedIn={owner} configured={ownerConfigured()} />
      {owner && (
        <>
          <h2>Your Claude connection</h2>
          <p className="caption">Keep this address to yourself. It answers about your league.</p>
          <input className="field mono owner-mcp" readOnly value={`https://${host}/api/mcp?key=${mcpKey.value()}`} aria-label="Your Claude connection address" />
        </>
      )}
    </>
  );
}
