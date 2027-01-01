import type { Metadata } from "next";
import OwnerSignIn from "@/components/OwnerSignIn";
import { isOwner, ownerConfigured } from "@/lib/owner";

export const metadata: Metadata = { robots: { index: false } };

/** Where the owner unlocks his own pages on a device. Linked only from a locked page. */
export default async function Page() {
  return (
    <>
      <h1>Owner</h1>
      <OwnerSignIn signedIn={await isOwner()} configured={ownerConfigured()} />
    </>
  );
}
