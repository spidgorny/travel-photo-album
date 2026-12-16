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
		<footer className="border-t border-white/10 bg-slate-950/90 px-4 py-3 text-sm text-slate-300">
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
						<p className="mt-2 text-amber-300">
							Unable to refresh process status. {error.message}
						</p>
					) : null}
					{scans.error ? (
						<p className="mt-2 text-amber-300">
							Scan status unavailable: {scans.error.message}
						</p>
					) : null}
					{scans.data ? (
						<div className="mt-3 space-y-2">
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
										className="rounded-lg border border-white/10 p-2"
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
											</p>
										) : null}
										{scan.logs.length ? (
											<pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap break-all text-xs">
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
										className="rounded-lg border border-white/10 p-2"
									>
										<summary className="cursor-pointer break-all">
											{process.kind}: {process.label} — {process.state}
										</summary>
										{process.logs.length ? (
											<pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap break-all text-xs">
												{process.logs.join("\n")}
											</pre>
										) : (
											<p className="text-xs text-slate-400">No logs yet.</p>
										)}
									</details>
								))}
							<p className="text-sm">
								Search indexer: {searchState}
								{(searchRun ?? searchService ?? lastSearchRun)?.message
									? ` — ${(searchRun ?? searchService ?? lastSearchRun)?.message}`
									: ""}
							</p>
						</div>
					) : null}
					<div className="mt-3 grid gap-3 md:grid-cols-2">
						{data?.queues.map((queue) => (
							<section
								key={queue.label}
								className="min-w-0 rounded-xl border border-white/10 p-3"
							>
								<h2 className="font-semibold capitalize text-white">
									{queue.label} worker: {queue.status}
								</h2>
								{!queue.error ? (
									<p className="mt-1 text-xs text-slate-400">
										{queue.workers} connected · {queue.active} active ·{" "}
										{queue.waiting} queued
									</p>
								) : null}
								{queue.error ? (
									<p className="mt-2 break-words text-amber-300">
										{queue.error}
									</p>
								) : null}
								{queue.error ? null : queue.jobs.length === 0 ? (
									<p className="mt-2 text-slate-400">No active jobs.</p>
								) : (
									<ul className="mt-2 space-y-3">
										{queue.jobs.map((job) => (
											<li key={job.id} className="min-w-0">
												<p className="break-all font-medium">
													{job.name}
													{job.file ? `: ${job.file}` : ""}
												</p>
												{job.logs.length ? (
													<pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap break-all rounded bg-black/30 p-2 text-xs">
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
								)}
								{queue.active > queue.jobs.length ? (
									<p className="mt-2 text-xs text-slate-400">
										Showing {queue.jobs.length} of {queue.active} active jobs.
									</p>
								) : null}
							</section>
						))}
					</div>
					<p className="mt-3 text-xs text-slate-400">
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
