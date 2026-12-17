import type { Metadata } from "next";
import { getConfig } from "../../lib/config/config";
import { searchPhotoLibrary } from "../../lib/search/search";
import { SearchIndexUnavailableError } from "../../lib/search/search-index";
import { searchVisualLibrary } from "../../lib/search/visual-search";
import { AppHeader } from "../_components/app-header";
import { SearchResultPreviewGrid } from "../_components/search-result-preview-grid";
import {
	buildHomeDayHref,
	createGoogleMapsHref,
} from "../_components/url-paths";
import { firstQueryValue, type UISection } from "../_components/ui-types";

interface SearchPageProps {
	searchParams?: Promise<Record<string, string | string[] | undefined>>;
}

export async function generateMetadata({ searchParams }: SearchPageProps): Promise<Metadata> {
	const query = firstQueryValue((await searchParams)?.q)?.trim() ?? "";
	return {
		title: query ? `Search: ${query}` : "Search",
		description: query
			? `Search your photo archive for ${query}.`
			: "Search your photo archive by description, city, or person.",
	};
}

export default async function SearchPage({ searchParams }: SearchPageProps) {
	const resolvedSearchParams = (await searchParams) ?? {};
	const config = getConfig();
	const sections = (Array.isArray(config?.sections) ? config.sections : []).map(
		(section, index) => ({
			...section,
			id: index,
		}),
	) as UISection[];
	const rawQuery = firstQueryValue(resolvedSearchParams.q)?.trim() ?? "";
	const mode = firstQueryValue(resolvedSearchParams.mode) === "visual" ? "visual" : "captions";
	const pageValue = firstQueryValue(resolvedSearchParams.page) ?? "1";
	const page = /^[1-9]\d{0,5}$/.test(pageValue) ? Number(pageValue) : 1;
	const pageSize = 30;
	let searchError = "";
	let results: Awaited<ReturnType<typeof searchPhotoLibrary>> = [];
	if (rawQuery) {
		try {
			results = mode === "visual"
				? await searchVisualLibrary(sections, rawQuery, pageSize, page)
				: await searchPhotoLibrary(sections, rawQuery, pageSize, page);
		} catch (error) {
			if (!(error instanceof SearchIndexUnavailableError)) throw error;
			searchError = error.message;
		}
	}
	const resultCount = results.length;
	const searchHref = (nextPage: number, nextMode = mode) => {
		const params = new URLSearchParams();
		if (rawQuery) params.set("q", rawQuery);
		if (nextMode === "visual") params.set("mode", "visual");
		if (nextPage > 1) params.set("page", String(nextPage));
		const queryString = params.toString();
		return queryString ? `/search?${queryString}` : "/search";
	};
	const headerContext = searchError
		? "Search unavailable"
		: rawQuery
		? `${resultCount} matching day${resultCount === 1 ? "" : "s"} on page ${page} for “${rawQuery}” (${mode === "visual" ? "SigLIP 2 vectors" : "Image captions"})`
		: mode === "visual"
			? "Search indexed photos by visual similarity (SigLIP 2 vectors)"
			: "Search every collection by image caption, city, or person";

	return (
		<div className="relative overflow-hidden">
			<div className="pointer-events-none absolute inset-x-0 top-0 h-64 bg-[radial-gradient(circle_at_top,_rgba(125,211,252,0.18),_transparent_55%)]" />
			<main className="mx-auto flex min-h-screen w-full max-w-[1800px] flex-col gap-5 px-4 py-5 lg:px-6 xl:px-8">
				<AppHeader
					sections={sections}
					contextLabel="Search results"
					contextValue={headerContext}
					initialSearchQuery={rawQuery}
					searchMode={mode}
				/>
				<section className="min-w-0 rounded-[1.75rem] border border-white/10 bg-slate-950/45 p-4 shadow-xl shadow-black/20 backdrop-blur sm:p-5">
					<div className="mb-5 flex flex-col gap-3 border-b border-white/10 pb-4 sm:flex-row sm:items-center sm:justify-between">
						<nav
							className="inline-flex w-fit items-center gap-1 rounded-2xl border border-white/10 bg-slate-950/75 p-1"
							aria-label="Search mode"
						>
							<a
								href={searchHref(1, "visual")}
								aria-current={mode === "visual" ? "page" : undefined}
								className={[
									"inline-flex items-center gap-2 rounded-xl px-3.5 py-2 text-sm font-medium transition",
									mode === "visual"
										? "border border-violet-300/40 bg-violet-400/20 text-violet-100 shadow-sm shadow-violet-500/20"
										: "border border-transparent text-slate-400 hover:bg-white/[0.04] hover:text-slate-100",
								].join(" ")}
							>
								<span
									className={[
										"h-2 w-2 rounded-full",
										mode === "visual" ? "bg-violet-300" : "bg-slate-600",
									].join(" ")}
								/>
								SigLIP 2 visual vectors
							</a>
							<a
								href={searchHref(1, "captions")}
								aria-current={mode === "captions" ? "page" : undefined}
								className={[
									"inline-flex items-center gap-2 rounded-xl px-3.5 py-2 text-sm font-medium transition",
									mode === "captions"
										? "border border-sky-300/40 bg-sky-400/20 text-sky-100 shadow-sm shadow-sky-500/20"
										: "border border-transparent text-slate-400 hover:bg-white/[0.04] hover:text-slate-100",
								].join(" ")}
							>
								<span
									className={[
										"h-2 w-2 rounded-full",
										mode === "captions" ? "bg-sky-300" : "bg-slate-600",
									].join(" ")}
								/>
								Image captions, people &amp; places
							</a>
						</nav>
						<p className="text-xs text-slate-400">
							{mode === "visual"
								? "Active: Typesense kNN search over SigLIP 2 image embeddings"
								: "Active: Typesense text search over captions, cities, and faces"}
						</p>
					</div>
					{searchError ? (
						<SearchEmptyState message={searchError} />
					) : rawQuery ? (
						results.length ? (
							<div className="space-y-4">
								<div className="border-b border-white/10 pb-4">
									<h2 className="text-2xl font-semibold text-white">Search results</h2>
									<p className="mt-2 text-sm text-slate-400">
										{mode === "visual"
											? "The 250 closest indexed thumbnails are grouped by folder and date; previews show matches. Open a preview to view it, or open the full day."
											: "Matching days are grouped by folder and date. Each card shows up to four photos before you jump into the full day view."}
									</p>
								</div>
								<div className="space-y-4">
									{results.map((result) => (
										<article
											key={`${result.sectionId}:${result.folder}:${result.date}`}
											className="rounded-[1.5rem] border border-white/10 bg-white/[0.03] p-4 shadow-xl shadow-black/20"
										>
											<div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
												<div className="space-y-3">
													<div className="flex flex-wrap items-center gap-2">
														<span className="rounded-full border border-sky-300/20 bg-sky-300/10 px-2.5 py-1 text-xs font-medium text-sky-100">
															{result.sectionName}
														</span>
														<span className="rounded-full border border-white/10 bg-white/[0.04] px-2.5 py-1 text-xs font-medium text-slate-300">
															{result.date}
														</span>
														{mode === "captions" ? <span className="rounded-full border border-white/10 bg-white/[0.04] px-2.5 py-1 text-xs font-medium text-slate-300">
															{result.count} photo{result.count === 1 ? "" : "s"}
														</span> : null}
													</div>
													<div>
														<h3 className="text-lg font-semibold text-white">
															{result.folder ? result.folder.split("/").join(" / ") : "Collection root"}
														</h3>
														<p className="mt-1 text-sm text-slate-400">
															{result.matchingFileCount} {mode === "visual" ? "retrieved" : "matching"} photo
															{result.matchingFileCount === 1 ? "" : "s"} on this day
														</p>
													</div>
													{result.locations.length ? (
														<div className="flex flex-wrap gap-2">
															{result.locations.map((location) => (
																<a
																	key={`${result.sectionId}:${result.folder}:${result.date}:${location}`}
																	href={createGoogleMapsHref(location)}
																	target="_blank"
																	rel="noreferrer"
																	className="rounded-full border border-sky-300/20 bg-sky-300/10 px-2.5 py-1 text-xs font-medium text-sky-100 transition hover:border-sky-200/40 hover:bg-sky-300/20 hover:text-white"
																>
																	{location}
																</a>
															))}
														</div>
													) : null}
												</div>
												<a
													href={buildHomeDayHref(result.sectionName, result.folder, result.date)}
													className="inline-flex items-center justify-center rounded-full border border-sky-300/30 bg-sky-300/10 px-4 py-2 text-sm font-medium text-sky-100 transition hover:border-sky-200/40 hover:bg-sky-300/20 hover:text-white"
												>
													Open full day
												</a>
											</div>
											<SearchResultPreviewGrid
												sectionName={result.sectionName}
												previewFiles={result.previewFiles}
												matchingFiles={result.matchingFiles}
											/>
										</article>
									))}
								</div>
								<nav className="flex gap-4 text-sm text-sky-200" aria-label="Search result pages">
									{page > 1 ? <a href={searchHref(page - 1)}>Previous page</a> : null}
									{results.length === pageSize ? <a href={searchHref(page + 1)}>Next page</a> : null}
								</nav>
							</div>
						) : (
							<>
								<SearchEmptyState message={page > 1 ? "No more matching days." : `No days matched “${rawQuery}”.`} />
								{page > 1 ? <a className="text-sm text-sky-200" href={searchHref(page - 1)}>Previous page</a> : null}
							</>
						)
					) : (
						<SearchEmptyState message={mode === "visual" ? "Enter a visual description to search indexed thumbnails." : "Enter a description, city, or person name in the header to search across your travel collections."} />
					)}
				</section>
			</main>
		</div>
	);
}

function SearchEmptyState({ message }: { message: string }) {
	return (
		<div className="flex min-h-[20rem] flex-col items-center justify-center rounded-[1.5rem] border border-dashed border-white/10 bg-slate-900/40 px-6 text-center">
			<div className="max-w-xl space-y-3">
				<h2 className="text-2xl font-semibold text-white">Search your archive</h2>
				<p className="text-sm leading-6 text-slate-400">{message}</p>
			</div>
		</div>
	);
}
