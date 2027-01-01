"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { markSample } from "@/lib/formatClient";

export default function OwnerSignIn({ signedIn, configured }: { signedIn: boolean; configured: boolean }) {
  const router = useRouter();
  const [key, setKey] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);

  async function send(method: "POST" | "DELETE") {
    setBusy(true);
    setNote("");
    try {
      const res = await fetch("/api/owner", {
        method,
        ...(method === "POST" ? { headers: { "content-type": "application/json" }, body: JSON.stringify({ key }) } : {}),
      });
      if (!res.ok) setNote(((await res.json()) as { error?: string }).error ?? "That didn't work.");
      else if (method === "POST") router.push("/history");
      markSample();
      setKey("");
      router.refresh();
    } catch {
      setNote("Couldn't reach the site. Try again.");
    } finally {
      setBusy(false);
    }
  }

  if (signedIn) {
    return (
      <button type="button" className="chip" onClick={() => send("DELETE")} disabled={busy}>
        Sign out on this device
      </button>
    );
  }
  if (!configured) return <p className="notice">Set OWNER_KEY in Vercel, then redeploy.</p>;
  return (
    <form
      className="fmt-search"
      onSubmit={(e) => {
        e.preventDefault();
        send("POST");
      }}
    >
      <input
        className="field"
        type="password"
        value={key}
        onChange={(e) => setKey(e.target.value)}
        autoComplete="current-password"
        placeholder="Owner key"
        aria-label="Owner key"
      />
      <button type="submit" className="chip chip-on" disabled={busy || !key.trim()}>
        Unlock
      </button>
      {note && (
        <p className="caption" role="alert">
          {note}
        </p>
      )}
    </form>
  );
}
