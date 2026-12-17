"use client";

import Link from "next/link";
import useSWR from "swr";
import { fetcher } from "../../lib/api/http";
import { useScans } from "./scan-list";
import type { QueueCounts, QueueProgressResponse } from "./ui-types";
import { ErrorState, Loading, getErrorMessage } from "./widget/loading";

const cardClassName =
	"block rounded-2xl border border-white/10 bg-slate-950/40 px-4 py-3 transition hover:border-sky-300/30 hover:bg-slate-950/55 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-300/50 lg:w-[21rem] lg:shrink-0";

export interface VerticalQueueBarItem {
	id: string;
	label: string;
	queued: number;
	active: number;
	completed: number;
	failed: number;
	percentDone: number;
	accent: "cyan" | "sky" | "amber" | "violet";
}

export function computeQueueBarProgress({
	queued,
	active,
	completed,
}: {
	queued: number;
	active: number;
	completed: number;
}) {
	const total = queued + completed;
	if (total <= 0) {
		return active > 0 ? 15 : 0;
	}
	if (queued <= 0) {
		return 100;
	}
	return Math.max(8, Math.min(99, Math.round((completed / total) * 100)));
}

function summarizeCounts(counts?: QueueCounts) {
	const waiting = counts?.waiting ?? 0;
	const active = counts?.active ?? 0;
	const delayed = counts?.delayed ?? 0;
	const paused = counts?.paused ?? 0;
	const completed = counts?.completed ?? 0;
	const failed = counts?.failed ?? 0;
	const queued = waiting + active + delayed + paused;
	return {
		queued,
		active,
		completed,
		failed,
		percentDone: computeQueueBarProgress({ queued, active, completed }),
	};
}

function formatCompactCount(value: number) {
	if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
	if (value >= 10_000) return `${Math.round(value / 1000)}k`;
	if (value >= 1_000) return `${(value / 1000).toFixed(1)}k`;
	return String(value);
}

export function QueueProgressWidget() {
	const { data, error, isLoading } = useSWR<QueueProgressResponse>("/api/queue-info", fetcher, {
		refreshInterval: 10_000,
		revalidateOnFocus: false,
	});
	const scans = useScans();

	if (error && !data) {
		return (
			<Link href="/queues" className={cardClassName}>
				<div className="text-xs uppercase tracking-[0.2em] text-slate-400">
					Queue progress
				</div>
				<div className="mt-3">
					<ErrorState
						message="Failed to load queue progress."
						error={error}
						details={getErrorMessage(error)}
					/>
				</div>
			</Link>
		);
	}

	if (isLoading && !data) {
		return (
			<Link href="/queues" className={cardClassName}>
				<div className="text-xs uppercase tracking-[0.2em] text-slate-400">
					Queue progress
				</div>
				<div className="mt-3 text-sm text-slate-300">
					<Loading />
				</div>
			</Link>
		);
	}

	if (!data?.queue.configured) {
		return (
			<Link href="/queues" className={cardClassName}>
				<div className="text-xs uppercase tracking-[0.2em] text-slate-400">
					Queue progress
				</div>
				<div className="mt-2 text-sm font-medium text-slate-300">Queue disabled</div>
			</Link>
		);
	}

	const queuesByLabel = new Map((data.queue.queues ?? []).map((item) => [item.label, item]));
	const scanQueueInfo = queuesByLabel.get("scan");
	const scanJobs = scans.data?.scans ?? [];
	const fallbackScanActive = scanJobs.filter((scan) => scan.state === "active").length;
	const fallbackScanWaiting = scanJobs.filter(
		(scan) => scan.state === "waiting" || scan.state === "delayed",
	).length;
	const fallbackScanCompleted = scanJobs.filter((scan) => scan.state === "completed").length;
	const fallbackScanFailed = scanJobs.filter((scan) => scan.state === "failed").length;
	const scanStats = scanQueueInfo
		? summarizeCounts(scanQueueInfo.counts)
		: {
				queued: fallbackScanActive + fallbackScanWaiting,
				active: fallbackScanActive,
				completed: fallbackScanCompleted,
				failed: fallbackScanFailed,
				percentDone: computeQueueBarProgress({
					queued: fallbackScanActive + fallbackScanWaiting,
					active: fallbackScanActive,
					completed: fallbackScanCompleted,
				}),
			};

	const bars: VerticalQueueBarItem[] = [
		{
			id: "scan",
			label: "Scan",
			...scanStats,
			accent: "cyan",
		},
		{
			id: "media",
			label: "Media",
			...summarizeCounts(queuesByLabel.get("media")?.counts),
			accent: "sky",
		},
		{
			id: "description",
			label: "LLM",
			...summarizeCounts(queuesByLabel.get("description")?.counts),
			accent: "amber",
		},
		{
			id: "visual",
			label: "SigLIP",
			...summarizeCounts(queuesByLabel.get("visual")?.counts),
			accent: "violet",
		},
	];

	const totalQueued = scanQueueInfo
		? data.queue.totalQueued
		: data.queue.totalQueued + scanStats.queued;
	const totalActive = scanQueueInfo
		? data.queue.counts.active
		: data.queue.counts.active + scanStats.active;

	return (
		<Link href="/queues" className={cardClassName}>
			<div className="flex items-center justify-between gap-2">
				<div className="text-xs uppercase tracking-[0.2em] text-slate-400">
					Queues
				</div>
				<div className="text-xs font-medium text-sky-100">
					{totalQueued > 0
						? `${formatCompactCount(totalQueued)} left${totalActive > 0 ? ` · ${totalActive} active` : ""}`
						: "All idle"}
				</div>
			</div>

			<div
				className="mt-2.5 grid grid-cols-4 gap-2"
				role="list"
				aria-label="Pipeline queue progress"
			>
				{bars.map((bar) => (
					<VerticalQueueBar key={bar.id} bar={bar} />
				))}
			</div>

			{error ? (
				<div className="mt-2">
					<ErrorState
						message="Showing the last queue snapshot."
						error={error}
						details={getErrorMessage(error) ?? "Refresh failed."}
					/>
				</div>
			) : null}
		</Link>
	);
}

function VerticalQueueBar({ bar }: { bar: VerticalQueueBarItem }) {
	const fillClass = {
		cyan: "from-cyan-500 to-cyan-300",
		sky: "from-sky-500 to-sky-300",
		amber: "from-amber-500 to-amber-300",
		violet: "from-violet-500 to-violet-300",
	}[bar.accent];

	const dotClass = {
		cyan: "bg-cyan-300",
		sky: "bg-sky-300",
		amber: "bg-amber-300",
		violet: "bg-violet-300",
	}[bar.accent];

	const title = `${bar.label}: ${bar.queued.toLocaleString()} left (${bar.active} active) · ${bar.completed.toLocaleString()} completed${bar.failed ? ` · ${bar.failed.toLocaleString()} failed` : ""}`;

	return (
		<div
			role="listitem"
			title={title}
			className="flex flex-col items-center rounded-xl border border-white/8 bg-slate-900/50 px-1.5 py-1.5"
		>
			<div className="relative flex h-9 w-3.5 items-end overflow-hidden rounded-full bg-white/10">
				<div
					className={[
						"w-full rounded-full bg-gradient-to-t transition-[height] duration-500",
						fillClass,
						bar.active > 0 ? "animate-pulse" : "",
					].join(" ")}
					style={{ height: `${bar.percentDone}%` }}
				/>
			</div>
			<div className="mt-1.5 flex items-center gap-1 text-[10px] font-semibold uppercase tracking-[0.08em] text-slate-300">
				{bar.active > 0 ? (
					<span className={`h-1.5 w-1.5 rounded-full ${dotClass}`} />
				) : null}
				<span>{bar.label}</span>
			</div>
			<div className="font-mono text-[10px] text-slate-400">
				{bar.queued > 0 ? formatCompactCount(bar.queued) : "0"}
			</div>
		</div>
	);
}
