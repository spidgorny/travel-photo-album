"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

interface PersonOption {
	id: string;
	name: string;
	displayName: string;
	known: boolean;
	photoCount: number;
}

export function PersonMergeForm({
	personId,
	personLabel,
}: {
	personId: string;
	personLabel: string;
}) {
	const router = useRouter();
	const [people, setPeople] = useState<PersonOption[]>([]);
	const [sourceId, setSourceId] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	const [message, setMessage] = useState("");

	useEffect(() => {
		let cancelled = false;
		fetch("/api/people?tab=known&limit=500")
			.then((response) => (response.ok ? response.json() : null))
			.then((payload: { people?: PersonOption[] } | null) => {
				if (cancelled) return;
				setPeople(
					(payload?.people ?? []).filter(
						(person) =>
							person.id !== personId &&
							person.known &&
							person.name.trim().length > 0,
					),
				);
			})
			.catch(() => {});
		return () => {
			cancelled = true;
		};
	}, [personId]);

	async function submit(event: React.FormEvent<HTMLFormElement>) {
		event.preventDefault();
		if (!sourceId || busy) return;
		setBusy(true);
		setError("");
		setMessage("");
		try {
			const response = await fetch(
				`/api/people/${encodeURIComponent(personId)}/merge`,
				{
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ sourceId }),
				},
			);
			if (!response.ok) {
				const payload = (await response.json().catch(() => null)) as { message?: string } | null;
				throw new Error(payload?.message || `HTTP ${response.status}`);
			}
			setPeople((current) => current.filter((person) => person.id !== sourceId));
			setSourceId("");
			setMessage("Merged. Photos now belong to this person.");
			router.refresh();
		} catch (caught) {
			setError(caught instanceof Error ? caught.message : String(caught));
		} finally {
			setBusy(false);
		}
	}

	return (
		<form onSubmit={submit} className="flex flex-col gap-2 rounded-2xl border border-white/10 bg-slate-950/50 p-3">
			<div className="text-xs font-semibold uppercase tracking-[0.18em] text-slate-400">
				Merge another person or unknown group into {personLabel}
			</div>
			<div className="flex flex-wrap items-center gap-2">
				<select
					value={sourceId}
					onChange={(event) => setSourceId(event.target.value)}
					disabled={people.length === 0}
					className="min-w-64 rounded-xl border border-white/10 bg-slate-900/90 px-3 py-2 text-sm text-white outline-none focus:border-sky-300/50 disabled:opacity-50"
				>
					<option value="">
						{people.length === 0
							? "No other labeled people yet"
							: "Select a labeled person to merge…"}
					</option>
					{people.map((person) => (
						<option key={person.id} value={person.id}>
							{person.displayName} · {person.photoCount} photo{person.photoCount === 1 ? "" : "s"}
						</option>
					))}
				</select>
				<button
					type="submit"
					disabled={!sourceId || busy}
					className="rounded-full border border-violet-300/30 bg-violet-300/10 px-4 py-2 text-sm font-medium text-violet-100 transition hover:border-violet-200/40 hover:bg-violet-300/20 hover:text-white disabled:cursor-not-allowed disabled:opacity-50"
				>
					{busy ? "Merging…" : "Merge into this person"}
				</button>
			</div>
			<p className="text-xs text-slate-500">
				Only named people are listed. The selected person is merged into this person: its photos
				and faces move here, and the duplicate person is removed. Repeat to link several groups.
			</p>
			{message ? <p className="text-sm text-emerald-300">{message}</p> : null}
			{error ? <p className="text-sm text-rose-300">{error}</p> : null}
		</form>
	);
}
