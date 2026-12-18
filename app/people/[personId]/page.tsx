import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getConfig } from "../../../lib/config/config";
import {
	getPersonPhotoGroups,
	getPersonSummary,
} from "../../../lib/faces/people-store";
import { AppHeader } from "../../_components/app-header";
import { PersonRenameForm } from "../../_components/person-rename-form";
import { PersonMergeForm } from "../../_components/person-merge-form";
import { SearchResultPreviewGrid } from "../../_components/search-result-preview-grid";
import type { UISection } from "../../_components/ui-types";
import { buildHomeDayHref } from "../../_components/url-paths";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface PersonPageProps {
	params: Promise<{ personId: string }>;
}

export async function generateMetadata({ params }: PersonPageProps): Promise<Metadata> {
	const { personId } = await params;
	const person = await getPersonSummary(safeDecode(personId)).catch(() => null);
	return {
		title: person?.displayName || "Person",
		description: person
			? `Photos containing ${person.displayName}.`
			: "Detected person in your photo archive.",
	};
}

function safeDecode(value: string) {
	try {
		return decodeURIComponent(value);
	} catch {
		return value;
	}
}

export default async function PersonPage({ params }: PersonPageProps) {
	const { personId: rawPersonId } = await params;
	const personId = safeDecode(rawPersonId);
	const [sections, person] = await Promise.all([
		Promise.resolve(
			getConfig().sections.map((section, index) => ({
				...section,
				id: index,
			})) as UISection[],
		),
		getPersonSummary(personId),
	]);
	if (!person) notFound();
	const groups = await getPersonPhotoGroups(personId);

	return (
		<div className="relative overflow-hidden">
			<div className="pointer-events-none absolute inset-x-0 top-0 h-64 bg-[radial-gradient(circle_at_top,_rgba(125,211,252,0.18),_transparent_55%)]" />
			<main className="mx-auto flex min-h-screen w-full max-w-[1800px] flex-col gap-5 px-4 py-5 lg:px-6 xl:px-8">
				<AppHeader
					sections={sections}
					contextLabel="Person"
					contextValue={`${person.displayName} · ${person.photoCount.toLocaleString()} photo${person.photoCount === 1 ? "" : "s"}`}
				/>
				<section className="min-w-0 rounded-[1.75rem] border border-white/10 bg-slate-950/45 p-4 shadow-xl shadow-black/20 backdrop-blur sm:p-6">
					<div className="flex flex-col gap-5 border-b border-white/10 pb-5 sm:flex-row sm:items-center">
						<div className="relative h-28 w-28 shrink-0 overflow-hidden rounded-[1.5rem] border border-white/10 bg-slate-900">
							{person.coverUrl ? (
								<Image
									src={person.coverUrl}
									alt={person.displayName}
									fill
									unoptimized
									className="object-cover"
								/>
							) : (
								<div className="flex h-full w-full items-center justify-center text-4xl text-slate-500">
									{person.displayName.slice(0, 1).toUpperCase()}
								</div>
							)}
						</div>
						<div className="min-w-0 flex-1 space-y-3">
							<div className="flex flex-wrap items-center gap-2">
								<Link
									href="/people"
									className="text-xs font-semibold uppercase tracking-[0.2em] text-sky-300 transition hover:text-sky-200"
								>
									← People
								</Link>
								<Link
									href="/people?tab=unknown"
									className="text-xs font-semibold uppercase tracking-[0.2em] text-violet-300 transition hover:text-violet-200"
								>
									Unnamed people →
								</Link>
								<span
									className={[
										"rounded-full border px-2.5 py-1 text-xs font-medium",
										person.known
											? "border-sky-300/25 bg-sky-300/10 text-sky-100"
											: "border-violet-300/25 bg-violet-300/10 text-violet-100",
									].join(" ")}
								>
									{person.known ? "Known person" : "Unknown face group"}
								</span>
								{person.aliases.length ? (
									<span className="text-xs text-slate-500">
										Also known as {person.aliases.join(", ")}
									</span>
								) : null}
							</div>
							<h2 className="text-3xl font-semibold text-white">{person.displayName}</h2>
							<p className="text-sm text-slate-400">
								{person.photoCount.toLocaleString()} photo{person.photoCount === 1 ? "" : "s"} across{" "}
								{groups.length} day{groups.length === 1 ? "" : "s"}
							</p>
							<PersonRenameForm
								personId={person.id}
								currentName={person.name}
								known={person.known}
							/>
							<PersonMergeForm
								personId={person.id}
								personLabel={person.displayName}
							/>
						</div>
					</div>

					{groups.length === 0 ? (
						<div className="mt-6 rounded-[1.5rem] border border-dashed border-white/10 bg-slate-900/40 px-6 py-12 text-center text-sm text-slate-400">
							No photos are indexed for this person yet.
						</div>
					) : (
						<div className="mt-5 space-y-4">
							{groups.map((group) => (
								<article
									key={`${group.sectionId}:${group.folder}:${group.date}`}
									className="rounded-[1.5rem] border border-white/10 bg-white/[0.03] p-4 shadow-xl shadow-black/20"
								>
									<div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
										<div className="space-y-3">
											<div className="flex flex-wrap items-center gap-2">
												<span className="rounded-full border border-sky-300/20 bg-sky-300/10 px-2.5 py-1 text-xs font-medium text-sky-100">
													{group.sectionName}
												</span>
												<span className="rounded-full border border-white/10 bg-white/[0.04] px-2.5 py-1 text-xs font-medium text-slate-300">
													{group.date}
												</span>
												<span className="rounded-full border border-white/10 bg-white/[0.04] px-2.5 py-1 text-xs font-medium text-slate-300">
													{group.matchingFileCount} photo{group.matchingFileCount === 1 ? "" : "s"}
												</span>
											</div>
											<div>
												<h3 className="text-lg font-semibold text-white">
													{group.folder && group.folder !== "."
														? group.folder.split("/").join(" / ")
														: "Collection root"}
												</h3>
												{group.locations.length ? (
													<p className="mt-1 text-xs text-slate-400">
														{group.locations.join(" · ")}
													</p>
												) : null}
											</div>
										</div>
										<a
											href={buildHomeDayHref(group.sectionName, group.folder, group.date)}
											className="inline-flex items-center justify-center rounded-full border border-sky-300/30 bg-sky-300/10 px-4 py-2 text-sm font-medium text-sky-100 transition hover:border-sky-200/40 hover:bg-sky-300/20 hover:text-white"
										>
											Open full day
										</a>
									</div>
									<SearchResultPreviewGrid
										sectionName={group.sectionName}
										previewFiles={group.previewFiles}
										matchingFiles={group.matchingFiles}
									/>
								</article>
							))}
						</div>
					)}
				</section>
			</main>
		</div>
	);
}
