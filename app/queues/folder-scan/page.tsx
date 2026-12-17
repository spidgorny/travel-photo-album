import type { Metadata } from "next";
import Link from "next/link";
import { getConfig } from "../../../lib/config/config";
import { AppHeader } from "../../_components/app-header";
import { ScanList } from "../../_components/scan-list";
import type { UISection } from "../../_components/ui-types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
	title: "Folder scans",
	description:
		"Folder scan history, discovery progress, enqueued counts, and per-scan logs for the media pipeline.",
};

export default function FolderScanPage() {
	const config = getConfig();
	const sections = (Array.isArray(config?.sections) ? config.sections : []).map(
		(section, index) => ({
			...section,
			id: index,
		}),
	) as UISection[];

	return (
		<div className="relative overflow-clip">
			<div className="pointer-events-none absolute inset-x-0 top-0 h-64 bg-[radial-gradient(circle_at_top,_rgba(34,211,238,0.16),_transparent_55%)]" />
			<main className="mx-auto flex min-h-screen w-full max-w-[1800px] flex-col gap-5 px-4 py-5 lg:px-6 xl:px-8">
				<AppHeader
					sections={sections}
					contextLabel="Folder scans"
					contextValue="Discovery scans enqueue media jobs for thumbnail, EXIF, pHash, caption, and visual embedding stages"
				/>

				<div className="flex items-center justify-between gap-3">
					<Link
						href="/queues"
						className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.04] px-3.5 py-1.5 text-xs font-semibold uppercase tracking-[0.18em] text-slate-200 transition hover:border-sky-300/40 hover:text-white"
					>
						← Queue dashboard
					</Link>
					<p className="hidden text-sm text-slate-400 sm:block">
						Completion means discovery and enqueue are done; downstream jobs may still be
						running.
					</p>
				</div>

				<ScanList />
			</main>
		</div>
	);
}
