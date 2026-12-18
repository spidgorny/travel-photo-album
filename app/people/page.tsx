import type { Metadata } from "next";
import { getConfig } from "../../lib/config/config";
import { listPeopleSummaries, type PersonSummary } from "../../lib/faces/people-store";
import { AppHeader } from "../_components/app-header";
import { PeopleDirectory } from "../_components/people-directory";
import type { UISection } from "../_components/ui-types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
	title: "People",
	description: "Browse people and unknown face clusters detected across your photo archive.",
};

interface PeoplePageProps {
	searchParams?: Promise<Record<string, string | string[] | undefined>>;
}

export default async function PeoplePage({ searchParams }: PeoplePageProps) {
	const params = (await searchParams) ?? {};
	const tabParam = Array.isArray(params.tab) ? params.tab[0] : params.tab;
	const initialTab = tabParam === "unknown" ? "unknown" : undefined;
	const sections = getConfig().sections.map((section, index) => ({
		...section,
		id: index,
	})) as UISection[];
	let people: PersonSummary[] = [];
	let loadError = "";
	try {
		people = await listPeopleSummaries();
	} catch (error) {
		loadError = error instanceof Error ? error.message : String(error);
	}
	const knownCount = people.filter((person) => person.known).length;
	const unknownCount = people.length - knownCount;

	return (
		<div className="relative overflow-hidden">
			<div className="pointer-events-none absolute inset-x-0 top-0 h-64 bg-[radial-gradient(circle_at_top,_rgba(167,139,250,0.18),_transparent_55%)]" />
			<main className="mx-auto flex min-h-screen w-full max-w-[1800px] flex-col gap-5 px-4 py-5 lg:px-6 xl:px-8">
				<AppHeader
					sections={sections}
					contextLabel="People"
					contextValue={`${knownCount} known · ${unknownCount} unknown face group${unknownCount === 1 ? "" : "s"}`}
				/>
				<section className="min-w-0 rounded-[1.75rem] border border-white/10 bg-slate-950/45 p-4 shadow-xl shadow-black/20 backdrop-blur sm:p-5">
					<div className="mb-5 border-b border-white/10 pb-4">
						<h2 className="text-2xl font-semibold text-white">People in your archive</h2>
						<p className="mt-2 max-w-3xl text-sm leading-6 text-slate-400">
							Browse detected identities and unknown face clusters. Click a person to see every
							photo, or name an unknown face to turn it into a known person.
						</p>
					</div>
					<PeopleDirectory
						initialPeople={people}
						loadError={loadError}
						initialTab={initialTab}
					/>
				</section>
			</main>
		</div>
	);
}
