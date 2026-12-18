"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

export function PersonRenameForm({
	personId,
	currentName,
	known,
}: {
	personId: string;
	currentName: string;
	known: boolean;
}) {
	const router = useRouter();
	const [name, setName] = useState(currentName);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");

	async function submit(event: React.FormEvent<HTMLFormElement>) {
		event.preventDefault();
		if (!name.trim() || busy) return;
		setBusy(true);
		setError("");
		try {
			const response = await fetch(`/api/people/${encodeURIComponent(personId)}`, {
				method: "PATCH",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ name }),
			});
			if (!response.ok) {
				const payload = (await response.json().catch(() => null)) as { message?: string } | null;
				throw new Error(payload?.message || `HTTP ${response.status}`);
			}
			router.refresh();
		} catch (caught) {
			setError(caught instanceof Error ? caught.message : String(caught));
		} finally {
			setBusy(false);
		}
	}

	return (
		<form onSubmit={submit} className="flex flex-wrap items-center gap-2">
			<input
				type="text"
				value={name}
				onChange={(event) => setName(event.target.value)}
				placeholder="Name this person"
				className="min-w-48 rounded-xl border border-white/10 bg-slate-900/90 px-3 py-2 text-sm text-white outline-none placeholder:text-slate-500 focus:border-sky-300/50"
			/>
			<button
				type="submit"
				disabled={busy || !name.trim()}
				className="rounded-full border border-sky-300/30 bg-sky-300/10 px-4 py-2 text-sm font-medium text-sky-100 transition hover:border-sky-200/40 hover:bg-sky-300/20 hover:text-white disabled:cursor-not-allowed disabled:opacity-50"
			>
				{busy ? "Saving…" : known ? "Rename" : "Name person"}
			</button>
			{error ? <span className="text-sm text-rose-300">{error}</span> : null}
		</form>
	);
}
