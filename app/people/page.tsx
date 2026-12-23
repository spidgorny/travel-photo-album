import type { Metadata } from "next";
import { getConfig } from "../../lib/config/config";
import {
	queryPeopleDirectory,
	type PeopleDirectoryPage,
} from "../../lib/faces/people-store";
import { AppHeader } from "../_components/app-header";
import { PeopleDirectory } from "../_components/people-directory";
import type { UISection } from "../_components/ui-types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
	title: "People",
	description: "Browse people and unknown face clusters detected across your photo archive.",
};

const PAGE_SIZE = 120;

interface PeoplePageProps {
	searchParams?: Promise<Record<string, string | string[] | undefined>>;
}

export default async function PeoplePage({ searchParams }: PeoplePageProps) {
	const params = (await searchParams) ?? {};
	const firstParam = (value: string | string[] | undefined) =>
		Array.isArray(value) ? value[0] : value;
	const tabParam = firstParam(params.tab);
	const queryParam = firstParam(params.q)?.trim() ?? "";
	const pageParam = Number(firstParam(params.page) ?? 1);
	const requestedPage = Number.isFinite(pageParam) ? pageParam : 1;
	const sections = getConfig().sections.map((section, index) => ({
		...section,
		id: index,
	})) as UISection[];
	let initial: PeopleDirectoryPage = {
		people: [],
		total: 0,
		knownCount: 0,
		unknownCount: 0,
		page: 1,
		pageSize: PAGE_SIZE,
		pageCount: 1,
	};
	let resolvedTab: "known" | "unknown" = tabParam === "unknown" ? "unknown" : "known";
	let loadError = "";
	try {
		if (tabParam === "known" || tabParam === "unknown") {
			resolvedTab = tabParam;
		} else {
			const counts = await queryPeopleDirectory({
				tab: "all",
				query: queryParam,
				page: 1,
				pageSize: 1,
			});
			resolvedTab = counts.knownCount > 0 ? "known" : "unknown";
		}
		initial = await queryPeopleDirectory({
			tab: resolvedTab,
			query: queryParam,
			page: requestedPage,
			pageSize: PAGE_SIZE,
		});
	} catch (error) {
		loadError = error instanceof Error ? error.message : String(error);
	}

	return (
		<div className="relative overflow-hidden">
			<div className="pointer-events-none absolute inset-x-0 top-0 h-64 bg-[radial-gradient(circle_at_top,_rgba(167,139,250,0.18),_transparent_55%)]" />
			<main className="mx-auto flex min-h-screen w-full max-w-[1800px] flex-col gap-5 px-4 py-5 lg:px-6 xl:px-8">
				<AppHeader
					sections={sections}
					contextLabel="People"
					contextValue={`${initial.knownCount} known · ${initial.unknownCount} unknown face group${initial.unknownCount === 1 ? "" : "s"}`}
				/>
				<section className="min-w-0 rounded-[1.75rem] border border-white/10 bg-slate-950/45 p-4 shadow-xl shadow-black/20 backdrop-blur sm:p-5">
					<div className="mb-5 border-b border-white/10 pb-4">
						<h2 className="text-2xl font-semibold text-white">People in your archive</h2>
						<p className="mt-2 max-w-3xl text-sm leading-6 text-slate-400">
							Browse detected identities and unknown face clusters. Click a person to see every
							photo, or tick the checkboxes on multiple faces that belong to the same person and
							merge them into one.
						</p>
					</div>
					<PeopleDirectory
						initialPeople={initial.people}
						initialTotal={initial.total}
						initialPage={initial.page}
						initialPageCount={initial.pageCount}
						initialKnownCount={initial.knownCount}
						initialUnknownCount={initial.unknownCount}
						initialQuery={queryParam}
						initialTab={resolvedTab}
						pageSize={PAGE_SIZE}
						loadError={loadError}
					/>
				</section>
			</main>
		</div>
	);
}
