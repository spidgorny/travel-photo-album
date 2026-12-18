"use client";

import Image from "next/image";
import Link from "next/link";
import { useMemo, useState } from "react";
import type { PersonSummary } from "../../lib/faces/people-store";
import { buildPersonHref } from "../../lib/faces/face-urls";

export function PeopleDirectory({
	initialPeople,
	loadError = "",
	initialTab,
}: {
	initialPeople: PersonSummary[];
	loadError?: string;
	initialTab?: "known" | "unknown";
}) {
	const [query, setQuery] = useState("");
	const [tab, setTab] = useState<"known" | "unknown">(
		initialTab ?? (initialPeople.some((person) => person.known) ? "known" : "unknown"),
	);
	const filtered = useMemo(() => {
		const normalized = query.trim().toLowerCase();
		return initialPeople.filter((person) => {
			if (person.known !== (tab === "known")) return false;
			if (!normalized) return true;
			return [person.displayName, person.name, ...person.aliases]
				.join(" ")
				.toLowerCase()
				.includes(normalized);
		});
	}, [initialPeople, query, tab]);
	const knownCount = initialPeople.filter((person) => person.known).length;
	const unknownCount = initialPeople.length - knownCount;

	if (loadError) {
		return (
			<div className="rounded-3xl border border-rose-400/20 bg-rose-950/20 px-5 py-8 text-sm text-rose-100">
				Unable to load people: {loadError}
			</div>
		);
	}

	return (
		<div className="space-y-5">
			<div className="flex flex-col gap-3 border-b border-white/10 pb-4 sm:flex-row sm:items-center sm:justify-between">
				<nav
					className="inline-flex w-fit items-center gap-1 rounded-2xl border border-white/10 bg-slate-950/75 p-1"
					aria-label="People tabs"
				>
					<button
						type="button"
						onClick={() => setTab("known")}
						aria-pressed={tab === "known"}
						className={[
							"inline-flex items-center gap-2 rounded-xl px-3.5 py-2 text-sm font-medium transition",
							tab === "known"
								? "border border-sky-300/40 bg-sky-400/20 text-sky-100"
								: "border border-transparent text-slate-400 hover:bg-white/[0.04] hover:text-slate-100",
						].join(" ")}
					>
						Known people
						<span className="rounded-full bg-white/10 px-2 py-0.5 text-xs">{knownCount}</span>
					</button>
					<button
						type="button"
						onClick={() => setTab("unknown")}
						aria-pressed={tab === "unknown"}
						className={[
							"inline-flex items-center gap-2 rounded-xl px-3.5 py-2 text-sm font-medium transition",
							tab === "unknown"
								? "border border-violet-300/40 bg-violet-400/20 text-violet-100"
								: "border border-transparent text-slate-400 hover:bg-white/[0.04] hover:text-slate-100",
						].join(" ")}
					>
						Unknown faces
						<span className="rounded-full bg-white/10 px-2 py-0.5 text-xs">{unknownCount}</span>
					</button>
				</nav>
				<label className="sm:w-72">
					<span className="sr-only">Filter people</span>
					<input
						type="search"
						value={query}
						onChange={(event) => setQuery(event.target.value)}
						placeholder="Filter people…"
						className="w-full rounded-xl border border-white/10 bg-slate-900/90 px-3 py-2 text-sm text-white outline-none transition placeholder:text-slate-500 focus:border-sky-300/50"
					/>
				</label>
			</div>

			{filtered.length === 0 ? (
				<div className="rounded-[1.5rem] border border-dashed border-white/10 bg-slate-900/40 px-6 py-12 text-center text-sm text-slate-400">
					{tab === "known"
						? knownCount
							? "No known people match this filter."
							: "No named people yet. Name an unknown face to create a person."
						: unknownCount
							? "No unknown faces match this filter."
							: "No unknown faces found. Run `pnpm faces:rebuild-people` after face analysis."}
				</div>
			) : (
				<div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6">
					{filtered.map((person) => (
						<Link
							key={person.id}
							href={buildPersonHref(person.id)}
							className="group flex flex-col overflow-hidden rounded-[1.5rem] border border-white/10 bg-white/[0.03] shadow-lg shadow-black/20 transition hover:border-sky-300/35 hover:bg-white/[0.05]"
						>
							<div className="relative aspect-square w-full overflow-hidden bg-slate-900">
								{person.coverUrl ? (
									<Image
										src={person.coverUrl}
										alt={person.displayName}
										fill
										unoptimized
										sizes="(max-width: 768px) 50vw, 16vw"
										className="object-cover transition duration-300 group-hover:scale-105"
									/>
								) : (
									<div className="flex h-full w-full items-center justify-center text-4xl text-slate-500">
										{person.displayName.slice(0, 1).toUpperCase()}
									</div>
								)}
								<span
									className={[
										"absolute left-2 top-2 rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider",
										person.known
											? "border-sky-300/30 bg-slate-950/70 text-sky-100"
											: "border-violet-300/30 bg-slate-950/70 text-violet-100",
									].join(" ")}
								>
									{person.known ? "Known" : "Unknown"}
								</span>
							</div>
							<div className="space-y-1 p-3">
								<div className="truncate text-sm font-semibold text-white">
									{person.displayName}
								</div>
								<div className="text-xs text-slate-400">
									{person.photoCount.toLocaleString()} photo{person.photoCount === 1 ? "" : "s"}
								</div>
							</div>
						</Link>
					))}
				</div>
			)}
		</div>
	);
}
