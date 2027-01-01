import Link from "next/link";

/** What a page that is the owner's alone (lib/owner.ts) shows everyone else. */
export default function OwnerOnly({ title }: { title: string }) {
  return (
    <>
      <h1>{title}</h1>
      <p className="notice">
        This page is private. <Link href="/owner">Unlock</Link>
      </p>
    </>
  );
}
