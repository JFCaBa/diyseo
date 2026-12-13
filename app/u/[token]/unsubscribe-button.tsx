"use client";

import { useState } from "react";

type Labels = { intro: string; button: string; working: string; done: string; error: string };

type State = "idle" | "working" | "done" | "error";

export function UnsubscribeButton({ token, labels }: { token: string; labels: Labels }) {
  const [state, setState] = useState<State>("idle");

  async function unsubscribe() {
    setState("working");
    try {
      const res = await fetch(`/api/public/unsubscribe/${encodeURIComponent(token)}`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: "List-Unsubscribe=One-Click"
      });
      setState(res.ok ? "done" : "error");
    } catch {
      setState("error");
    }
  }

  if (state === "done") {
    return (
      <p role="status" className="text-base text-slate-700">
        {labels.done}
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <p className="text-base text-slate-700">{labels.intro}</p>
      <button
        type="button"
        onClick={unsubscribe}
        disabled={state === "working"}
        className="self-start rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-700 disabled:opacity-60"
      >
        {state === "working" ? labels.working : labels.button}
      </button>
      {state === "error" ? (
        <p role="alert" className="text-sm text-red-700">
          {labels.error}
        </p>
      ) : null}
    </div>
  );
}
