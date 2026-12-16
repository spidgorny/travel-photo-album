"use client";

import { useState } from "react";

export function SearchRebuildControl() {
	const [pending, setPending] = useState(false);
	const [message, setMessage] = useState("");
	const [failed, setFailed] = useState(false);

	async function rebuildSearch() {
		setPending(true);
		setMessage("");
		setFailed(false);
		try {
			const response = await fetch("/api/search-rebuild", { method: "POST" });
			const result: { message?: string; duplicate?: boolean } =
				await response.json();
			if (!response.ok)
				throw new Error(result.message || "Search rebuild request failed");
			setMessage(
				result.duplicate
					? "A rebuild is already queued."
					: "Rebuild queued; follow progress below.",
			);
		} catch (error) {
			setFailed(true);
			setMessage(
				error instanceof Error
					? error.message
					: "Search rebuild request failed",
			);
		} finally {
			setPending(false);
		}
	}

	return (
		<section className="rounded-[1.75rem] border border-white/10 bg-slate-950/45 p-4 sm:p-5">
			<h2 className="text-xl font-semibold text-white">Search index</h2>
			<p className="mt-1 text-sm text-slate-400">
				Rebuild the search index for all collections. Search results may be
				incomplete while it runs.
			</p>
			<button
				type="button"
				onClick={rebuildSearch}
				disabled={pending}
				className="mt-3 rounded-lg bg-sky-600 px-4 py-2 text-sm font-medium text-white hover:bg-sky-500 disabled:opacity-50"
			>
				{pending ? "Requesting…" : "Rebuild search index"}
			</button>
			{message ? (
				<p
					role={failed ? "alert" : "status"}
					className="mt-2 text-sm text-slate-300"
				>
					{message}
				</p>
			) : null}
		</section>
	);
}
