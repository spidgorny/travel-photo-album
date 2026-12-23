"use client";

import Image from "next/image";
import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { PersonSummary } from "../../lib/faces/people-store";
import { buildPersonHref } from "../../lib/faces/face-urls";

interface PeopleApiResponse {
	people?: PersonSummary[];
	total?: number;
	knownCount?: number;
	unknownCount?: number;
	page?: number;
	pageCount?: number;
	message?: string;
}

export function PeopleDirectory({
	initialPeople,
	initialTotal = initialPeople.length,
	initialPage = 1,
	initialPageCount = 1,
	initialKnownCount,
	initialUnknownCount,
	initialQuery = "",
	initialTab,
	pageSize = 120,
	loadError = "",
}: {
	initialPeople: PersonSummary[];
	initialTotal?: number;
	initialPage?: number;
	initialPageCount?: number;
	initialKnownCount?: number;
	initialUnknownCount?: number;
	initialQuery?: string;
	initialTab?: "known" | "unknown";
	pageSize?: number;
	loadError?: string;
}) {
	const initialResolvedTab =
		initialTab ?? (initialPeople.some((person) => person.known) ? "known" : "unknown");
	const [query, setQuery] = useState(initialQuery);
	const [tab, setTab] = useState<"known" | "unknown">(initialResolvedTab);
	const [page, setPage] = useState(initialPage);
	const [people, setPeople] = useState(initialPeople);
	const [total, setTotal] = useState(initialTotal);
	const [knownCount, setKnownCount] = useState(
		initialKnownCount ?? initialPeople.filter((person) => person.known).length,
	);
	const [unknownCount, setUnknownCount] = useState(
		initialUnknownCount ??
			initialPeople.length - initialPeople.filter((person) => person.known).length,
	);
	const [pageCount, setPageCount] = useState(Math.max(1, initialPageCount));
	const [loading, setLoading] = useState(false);
	const [fetchError, setFetchError] = useState(loadError);
	const [refreshTick, setRefreshTick] = useState(0);
	const [selectedById, setSelectedById] = useState<Record<string, PersonSummary>>({});
	const [mergeName, setMergeName] = useState("");
	const [merging, setMerging] = useState(false);
	const [mergeError, setMergeError] = useState("");
	const [mergeMessage, setMergeMessage] = useState("");
	const lastLoadedKeyRef = useRef(
		`${initialResolvedTab}|${initialQuery.trim()}|${initialPage}|${pageSize}|0`,
	);
	const pageCacheRef = useRef(new Map<string, PeopleApiResponse>());

	const selectedPeople = useMemo(() => Object.values(selectedById), [selectedById]);
	const targetPerson = useMemo(() => {
		if (!selectedPeople.length) return null;
		const known = selectedPeople.filter(
			(person) => person.name.trim().length > 0,
		);
		if (!known.length) return selectedPeople[0];
		return known.reduce((best, person) =>
			person.photoCount > best.photoCount ? person : best,
		);
	}, [selectedPeople]);

	useEffect(() => {
		const normalizedQuery = query.trim();
		const cacheKey = `${tab}|${normalizedQuery}|${page}|${pageSize}`;
		const requestKey = `${cacheKey}|${refreshTick}`;
		if (requestKey === lastLoadedKeyRef.current) return;
		const applyPayload = (payload: PeopleApiResponse) => {
			setPeople(payload.people ?? []);
			setTotal(payload.total ?? 0);
			setKnownCount(payload.knownCount ?? 0);
			setUnknownCount(payload.unknownCount ?? 0);
			setPage(payload.page ?? page);
			setPageCount(Math.max(1, payload.pageCount ?? 1));
			setFetchError("");
			setLoading(false);
		};
		const cached = pageCacheRef.current.get(cacheKey);
		if (cached) {
			lastLoadedKeyRef.current = requestKey;
			applyPayload(cached);
			return;
		}
		const controller = new AbortController();
		const timer = setTimeout(() => {
			const params = new URLSearchParams({
				tab,
				q: normalizedQuery,
				page: String(page),
				limit: String(pageSize),
			});
			setLoading(true);
			setFetchError("");
			fetch(`/api/people?${params.toString()}`, { signal: controller.signal })
				.then(async (response) => {
					const payload = (await response.json().catch(() => null)) as PeopleApiResponse | null;
					if (!response.ok) {
						throw new Error(payload?.message || `HTTP ${response.status}`);
					}
					if (payload) pageCacheRef.current.set(cacheKey, payload);
					lastLoadedKeyRef.current = requestKey;
					if (payload) applyPayload(payload);
				})
				.catch((caught) => {
					if (controller.signal.aborted) return;
					setFetchError(caught instanceof Error ? caught.message : String(caught));
					setLoading(false);
				});
		}, 150);
		return () => {
			clearTimeout(timer);
			controller.abort();
		};
	}, [tab, query, page, pageSize, refreshTick]);

	function toggleSelection(person: PersonSummary) {
		setMergeError("");
		setMergeMessage("");
		setSelectedById((current) => {
			if (current[person.id]) {
				const next = { ...current };
				delete next[person.id];
				return next;
			}
			return { ...current, [person.id]: person };
		});
	}

	function clearSelection() {
		setSelectedById({});
		setMergeName("");
		setMergeError("");
	}

	async function mergeSelected() {
		if (merging || selectedPeople.length < 2 || !targetPerson) return;
		setMerging(true);
		setMergeError("");
		setMergeMessage("");
		try {
			const response = await fetch("/api/people/merge", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					personIds: selectedPeople.map((person) => person.id),
					targetId: targetPerson.id,
					name: mergeName.trim() || undefined,
				}),
			});
			const payload = (await response.json().catch(() => null)) as {
				message?: string;
				person?: PersonSummary;
			} | null;
			if (!response.ok) {
				throw new Error(payload?.message || `HTTP ${response.status}`);
			}
			const mergedCount = selectedPeople.length;
			const displayName = payload?.person?.displayName ?? targetPerson.displayName;
			setSelectedById({});
			setMergeName("");
			pageCacheRef.current.clear();
			setMergeMessage(
				`Merged ${mergedCount} selected face${mergedCount === 1 ? "" : "s"} into ${displayName}.`,
			);
			setRefreshTick((tick) => tick + 1);
		} catch (caught) {
			setMergeError(caught instanceof Error ? caught.message : String(caught));
		} finally {
			setMerging(false);
		}
	}

	if (loadError && !people.length) {
		return (
			<div className="rounded-3xl border border-rose-400/20 bg-rose-950/20 px-5 py-8 text-sm text-rose-100">
				Unable to load people: {loadError}
			</div>
		);
	}

	const start = total === 0 ? 0 : (page - 1) * pageSize + 1;
	const end = Math.min(total, (page - 1) * pageSize + people.length);

	return (
		<div className="space-y-5">
			<div className="flex flex-col gap-3 border-b border-white/10 pb-4 sm:flex-row sm:items-center sm:justify-between">
				<nav
					className="inline-flex w-fit items-center gap-1 rounded-2xl border border-white/10 bg-slate-950/75 p-1"
					aria-label="People tabs"
				>
					<button
						type="button"
						onClick={() => {
							setTab("known");
							setPage(1);
						}}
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
						onClick={() => {
							setTab("unknown");
							setPage(1);
						}}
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
						onChange={(event) => {
							setQuery(event.target.value);
							setPage(1);
						}}
						placeholder="Filter people…"
						className="w-full rounded-xl border border-white/10 bg-slate-900/90 px-3 py-2 text-sm text-white outline-none transition placeholder:text-slate-500 focus:border-sky-300/50"
					/>
				</label>
			</div>

			{mergeMessage ? (
				<div className="rounded-2xl border border-emerald-300/20 bg-emerald-400/10 px-4 py-3 text-sm text-emerald-100">
					{mergeMessage}
				</div>
			) : null}
			{fetchError ? (
				<div className="rounded-2xl border border-rose-300/20 bg-rose-400/10 px-4 py-3 text-sm text-rose-100">
					{people.length ? `Unable to refresh: ${fetchError}` : fetchError}
				</div>
			) : null}
			{mergeError && selectedPeople.length < 2 ? (
				<div className="rounded-2xl border border-rose-300/20 bg-rose-400/10 px-4 py-3 text-sm text-rose-100">
					{mergeError}
				</div>
			) : null}

			<div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400">
				<span aria-live="polite">
					{loading
						? "Loading…"
						: total === 0
							? "No matches"
							: `Showing ${start.toLocaleString()}–${end.toLocaleString()} of ${total.toLocaleString()}`}
				</span>
				{pageCount > 1 ? (
					<div className="flex items-center gap-2">
						<button
							type="button"
							onClick={() => setPage((current) => Math.max(1, current - 1))}
							disabled={loading || page <= 1}
							className="rounded-full border border-white/10 bg-white/[0.04] px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:border-white/25 hover:text-white disabled:cursor-not-allowed disabled:opacity-40"
						>
							Previous
						</button>
						<span>
							Page {page.toLocaleString()} / {pageCount.toLocaleString()}
						</span>
						<button
							type="button"
							onClick={() => setPage((current) => Math.min(pageCount, current + 1))}
							disabled={loading || page >= pageCount}
							className="rounded-full border border-white/10 bg-white/[0.04] px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:border-white/25 hover:text-white disabled:cursor-not-allowed disabled:opacity-40"
						>
							Next
						</button>
					</div>
				) : null}
			</div>

			{people.length === 0 && !loading ? (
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
				<div
					className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6"
					aria-busy={loading}
				>
					{people.map((person) => {
						const selected = Boolean(selectedById[person.id]);
						return (
							<div key={person.id} className="group relative">
								<Link
									href={buildPersonHref(person.id)}
									className={[
										"flex flex-col overflow-hidden rounded-[1.5rem] border bg-white/[0.03] shadow-lg shadow-black/20 transition hover:bg-white/[0.05]",
										selected
											? "border-sky-300/70 ring-2 ring-sky-300/25"
											: "border-white/10 hover:border-sky-300/35",
									].join(" ")}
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
											{person.photoCount.toLocaleString()} photo
											{person.photoCount === 1 ? "" : "s"}
										</div>
									</div>
								</Link>
								<label
									className={[
										"absolute right-2 top-2 z-10 inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg border shadow-md transition",
										selected
											? "border-sky-300/70 bg-sky-400/90 text-slate-950"
											: "border-white/25 bg-slate-950/80 text-white hover:border-sky-300/60",
									].join(" ")}
									title={
										selected
											? `Unselect ${person.displayName}`
											: `Select ${person.displayName}`
									}
								>
									<input
										type="checkbox"
										checked={selected}
										onChange={() => toggleSelection(person)}
										onClick={(event) => event.stopPropagation()}
										aria-label={`Select ${person.displayName} for merging`}
										className="h-4 w-4 cursor-pointer accent-sky-400"
									/>
								</label>
							</div>
						);
					})}
				</div>
			)}

			{selectedPeople.length > 0 ? <div className="h-28" aria-hidden="true" /> : null}
			{selectedPeople.length > 0 && typeof document !== "undefined"
				? createPortal(
						<div className="fixed bottom-4 left-1/2 z-50 w-[min(94vw,68rem)] -translate-x-1/2 rounded-2xl border border-sky-300/30 bg-slate-950/95 p-3 shadow-2xl shadow-black/60 backdrop-blur">
							<div className="flex flex-col gap-2 sm:flex-row sm:items-center">
								<div className="min-w-0 flex-1">
									<div className="text-sm font-semibold text-white">
										{selectedPeople.length} selected
									</div>
									<div className="truncate text-xs text-slate-400">
										{selectedPeople.length < 2
											? "Select at least 2 faces to merge."
											: targetPerson
												? `Merge into ${targetPerson.displayName}` +
													(mergeName.trim() ? ` → ${mergeName.trim()}` : "")
												: ""}
									</div>
								</div>
								<input
									type="text"
									value={mergeName}
									onChange={(event) => setMergeName(event.target.value)}
									placeholder="Name merged person (optional)"
									className="min-w-52 rounded-xl border border-white/10 bg-slate-900/90 px-3 py-2 text-sm text-white outline-none placeholder:text-slate-500 focus:border-sky-300/50"
								/>
								<button
									type="button"
									onClick={mergeSelected}
									disabled={merging || selectedPeople.length < 2}
									className="rounded-full border border-violet-300/35 bg-violet-300/15 px-4 py-2 text-sm font-medium text-violet-100 transition hover:border-violet-200/50 hover:bg-violet-300/25 hover:text-white disabled:cursor-not-allowed disabled:opacity-50"
								>
									{merging
										? "Merging…"
										: selectedPeople.length < 2
											? "Select at least 2"
											: `Merge ${selectedPeople.length} into one`}
								</button>
								<button
									type="button"
									onClick={clearSelection}
									disabled={merging}
									className="rounded-full border border-white/15 bg-white/[0.04] px-3 py-2 text-sm text-slate-300 transition hover:border-white/25 hover:text-white disabled:opacity-50"
								>
									Clear
								</button>
							</div>
							{mergeError ? (
								<p className="mt-2 text-sm text-rose-300">{mergeError}</p>
							) : null}
						</div>,
						document.body,
					)
				: null}
		</div>
	);
}
