"use client";

import useSWR from "swr";
import { fetcher } from "../../lib/api/http";
import type { ScanRecord } from "../../lib/media/scan-queue";
import type { TrackedProcess } from "../../lib/system/process-registry";

export interface ScanResponse {
	scans: ScanRecord[];
	workers: number;
	processes: TrackedProcess[];
}

export function useScans() {
	return useSWR<ScanResponse>("/api/scans", fetcher, {
		refreshInterval: 5000,
		revalidateOnFocus: false,
	});
}

export function ScanList() {
	const { data, error, isLoading } = useScans();
	return (
		<section className="rounded-[1.75rem] border border-white/10 bg-slate-950/45 p-4 sm:p-5">
			<h2 className="text-xl font-semibold text-white">Folder scans</h2>
			<p className="mt-1 text-sm text-slate-400">
				Completion means discovery and enqueue are done; downstream jobs may
				still be running.
			</p>
			{error ? (
				<p role="alert" className="mt-3 text-amber-300">
					Scan status unavailable: {error.message}
				</p>
			) : null}
			{isLoading && !data ? (
				<p className="mt-3 text-slate-400">Loading scans…</p>
			) : null}
			{data ? (
				<p className="mt-2 text-sm text-slate-400">
					{data.workers} scan worker(s) connected
				</p>
			) : null}
			{data?.scans.length === 0 &&
			!data.processes.some(
				(process) => process.kind === "queue-scan" || process.kind === "warmup",
			) ? (
				<p className="mt-3 text-slate-400">No recent scans.</p>
			) : null}
			<ul className="mt-3 space-y-3">
				{data?.scans.map((scan) => {
					const progress =
						typeof scan.progress === "number" ? null : scan.progress;
					return (
						<li key={scan.id} className="rounded-xl border border-white/10 p-3">
							<div className="flex flex-wrap justify-between gap-2">
								<span className="break-all font-medium text-white">
									{scan.section}/{scan.folder.join("/") || "(root)"}
								</span>
								<span className="capitalize">{scan.state}</span>
							</div>
							<p className="mt-1 text-xs text-slate-400">
								Created{" "}
								<span suppressHydrationWarning>
									{new Date(scan.createdAt).toLocaleString()}
								</span>
								{scan.finishedAt ? (
									<>
										{" "}
										· Finished{" "}
										<span suppressHydrationWarning>
											{new Date(scan.finishedAt).toLocaleString()}
										</span>
									</>
								) : null}
							</p>
							{progress ? (
								<p className="mt-1 text-sm text-slate-400">
									{progress.directories} folders · {progress.files} files ·{" "}
									{progress.enqueued} enqueued · {progress.skipped} skipped
									{progress.inaccessibleDirectories
										? ` · ${progress.inaccessibleDirectories} inaccessible folder(s)`
										: ""}
								</p>
							) : null}
							{scan.failure ? (
								<p role="alert" className="mt-1 break-words text-amber-300">
									{scan.failure}
								</p>
							) : null}
							<details className="mt-2 text-sm">
								<summary className="cursor-pointer">Logs</summary>
								{scan.logs.length ? (
									<pre className="mt-2 max-h-56 overflow-auto whitespace-pre-wrap break-all rounded bg-black/30 p-2 text-xs">
										{scan.logs.join("\n")}
									</pre>
								) : (
									<p className="mt-2 text-slate-400">No logs yet.</p>
								)}
							</details>
						</li>
					);
				})}
				{data?.processes
					.filter(
						(process) =>
							process.kind === "queue-scan" ||
							process.kind === "warmup" ||
							process.kind === "search-run",
					)
					.map((process) => (
						<li
							key={process.id}
							className="rounded-xl border border-white/10 p-3"
						>
							<p className="break-all font-medium text-white">
								{process.kind}: {process.label} — {process.state}
							</p>
							<p className="mt-1 break-words text-sm text-slate-400">
								{process.message}
							</p>
							<details className="mt-2 text-sm">
								<summary className="cursor-pointer">Logs</summary>
								{process.logs.length ? (
									<pre className="mt-2 max-h-56 overflow-auto whitespace-pre-wrap break-all rounded bg-black/30 p-2 text-xs">
										{process.logs.join("\n")}
									</pre>
								) : (
									<p className="mt-2 text-slate-400">No logs yet.</p>
								)}
							</details>
						</li>
					))}
			</ul>
		</section>
	);
}
