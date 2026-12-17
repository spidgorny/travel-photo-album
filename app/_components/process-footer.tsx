"use client";

import Link from "next/link";
import useSWR from "swr";
import { fetcher } from "../../lib/api/http";
import type { ProcessQueue } from "../../lib/system/process-info";
import { useScans } from "./scan-list";

interface ProcessResponse {
	queues: ProcessQueue[];
	updatedAt: string;
}

export function ProcessFooter() {
	const scans = useScans();
	const searchService = scans.data?.processes.find(
		(process) => process.kind === "search-service",
	);
	const lastSearchRun = scans.data?.processes.find(
		(process) => process.kind === "search-run",
	);
	const searchRun = scans.data?.processes.find(
		(process) => process.kind === "search-run" && process.state === "running",
	);
	const runningScans = scans.data
		? scans.data.scans.filter((scan) => scan.state === "active").length +
			scans.data.processes.filter(
				(process) =>
					(process.kind === "queue-scan" || process.kind === "warmup") &&
					process.state === "running",
			).length
		: 0;
	const searchState = searchRun
		? "running"
		: searchService &&
			  searchService.state !== "completed" &&
			  searchService.state !== "unavailable"
			? searchService.state
			: lastSearchRun?.state === "failed"
				? "failed"
				: "unavailable";
	const { data, error, isLoading } = useSWR<ProcessResponse>(
		"/api/processes",
		fetcher,
		{
			refreshInterval: 5_000,
			revalidateOnFocus: false,
		},
	);

	return (
		<footer className="sticky bottom-0 z-30 mt-auto max-h-[50dvh] overflow-y-auto border-t border-white/10 bg-slate-950/90 px-4 py-1 text-xs text-slate-300">
			<div className="mx-auto max-w-[1800px]">
				<details>
					<summary className="cursor-pointer rounded text-slate-200 focus-visible:outline focus-visible:outline-sky-400">
						Processes
						{scans.error
							? " — scans unavailable"
							: scans.data
								? ` — scans: ${runningScans} running`
								: ""}
						{scans.data ? ` — search indexer: ${searchState}` : ""}
						{error
							? " — disconnected"
							: isLoading && !data
								? " — loading…"
								: data?.queues
										.map(
											(queue) =>
												` — ${queue.label}: ${queue.status}${queue.active ? ` (${queue.active} active)` : ""}`,
										)
										.join("")}
					</summary>
					{error ? (
						<p className="mt-1 text-amber-300">
							Unable to refresh process status. {error.message}
						</p>
					) : null}
					{scans.error ? (
						<p className="mt-1 text-amber-300">
							Scan status unavailable: {scans.error.message}
						</p>
					) : null}
					{scans.data ? (
						<div className="mt-1 space-y-0.5">
							<p className="font-semibold text-white">
								Scans:{" "}
								{scans.data.workers
									? `${scans.data.workers} worker(s) connected`
									: "worker unavailable"}
							</p>
							{scans.data.scans
								.filter(
									(scan) =>
										scan.state === "active" ||
										scan.state === "waiting" ||
										scan.state === "delayed",
								)
								.map((scan) => (
									<details
										key={scan.id}
										className="border-l border-white/10 pl-2"
									>
										<summary className="cursor-pointer break-all">
											{scan.section}/{scan.folder.join("/") || "(root)"} —{" "}
											{scan.state}
										</summary>
										{typeof scan.progress === "object" ? (
											<p className="mt-1 text-xs">
												{scan.progress.directories} folders ·{" "}
												{scan.progress.files} files · {scan.progress.enqueued}{" "}
												enqueued · {scan.progress.skipped} skipped
												{scan.progress.inaccessibleDirectories
													? ` · ${scan.progress.inaccessibleDirectories} inaccessible folder(s)`
													: ""}
											</p>
										) : null}
										{scan.logs.length ? (
											<pre className="max-h-24 overflow-auto whitespace-pre-wrap break-all">
												{scan.logs.join("\n")}
											</pre>
										) : (
											<p className="text-xs text-slate-400">No logs yet.</p>
										)}
									</details>
								))}
							{scans.data.processes
								.filter(
									(process) =>
										(process.kind === "queue-scan" ||
											process.kind === "warmup" ||
											process.kind === "search-run") &&
										process.state === "running",
								)
								.map((process) => (
									<details
										key={process.id}
										className="border-l border-white/10 pl-2"
									>
										<summary className="cursor-pointer break-all">
											{process.kind}: {process.label} — {process.state}
										</summary>
										{process.logs.length ? (
											<pre className="max-h-24 overflow-auto whitespace-pre-wrap break-all">
												{process.logs.join("\n")}
											</pre>
										) : (
											<p className="text-xs text-slate-400">No logs yet.</p>
										)}
									</details>
								))}
							<p>
								Search indexer: {searchState}
								{(searchRun ?? searchService ?? lastSearchRun)?.message
									? ` — ${(searchRun ?? searchService ?? lastSearchRun)?.message}`
									: ""}
							</p>
						</div>
					) : null}
					<div className="mt-1 space-y-0.5">
						{data?.queues.map((queue) => (
							<section
								key={queue.label}
								className="min-w-0"
							>
								<div className="flex flex-wrap items-baseline gap-x-2">
									<h2 className="font-semibold capitalize text-white">
										{queue.label} worker: {queue.status}
									</h2>
									{queue.error ? (
										<p className="break-words text-amber-300">{queue.error}</p>
									) : (
										<p className="text-slate-400">
											{queue.workers} connected · {queue.active} active ·{" "}
											{queue.waiting} queued
											{queue.stalled ? ` · ${queue.stalled} stalled` : ""}
											{queue.jobs.length === 0 ? " · No active jobs." : ""}
										</p>
									)}
								</div>
								{!queue.error && queue.jobs.length > 0 ? (
									<ul className="space-y-1 pl-2">
										{queue.jobs.map((job) => (
											<li key={job.id} className="min-w-0">
												<p className="break-all font-medium">
													{job.name}
													{job.file ? `: ${job.file}` : ""}
												</p>
												{job.logs.length ? (
													<pre className="max-h-24 overflow-auto whitespace-pre-wrap break-all rounded bg-black/30 px-1">
														{job.logs.join("\n")}
													</pre>
												) : (
													<p className="text-xs text-slate-400">
														No job logs available yet.
													</p>
												)}
											</li>
										))}
									</ul>
								) : null}
								{queue.active > queue.jobs.length ? (
									<p className="text-slate-400">
										Showing {queue.jobs.length} of {queue.active} active jobs.
									</p>
								) : null}
							</section>
						))}
					</div>
					<p className="mt-1 text-slate-400">
						Job logs are not Docker container logs.{" "}
						<Link className="text-sky-300 underline" href="/queues">
							Queue dashboard
						</Link>
					</p>
				</details>
			</div>
		</footer>
	);
}
