"use client";

import useSWR from "swr";
import { fetcher } from "../../lib/api/http";
import type { ProcessQueue } from "../../lib/system/process-info";
import { useScans } from "../_components/scan-list";
import type { QueueCounts, QueueInfo } from "../_components/ui-types";

export interface StageThroughput {
	jobsPerMinute: number | null;
}

interface ProcessResponse {
	queues: ProcessQueue[];
	updatedAt: string;
}

interface PipelineFlowProps {
	queue: QueueInfo;
	throughputByQueue: Record<string, StageThroughput>;
}

type StageLoadState = "saturated" | "active" | "backlogged" | "idle" | "offline";

interface StageCardData {
	id: string;
	step: string;
	title: string;
	subtitle: string;
	queueName: string;
	accent: "sky" | "cyan" | "amber" | "violet" | "emerald";
	state: StageLoadState;
	workers: number;
	concurrency: number | null;
	active: number;
	waiting: number;
	delayed: number;
	completed: number;
	failed: number;
	jobsPerMinute: number | null;
	avgTimeMs: number | null;
	currentFile?: string | null;
	loadPercent: number;
	stalled?: number;
	statusNote?: string;
}

export function computeStageLoadState({
	workers,
	active,
	waiting,
	delayed,
	configured = true,
}: {
	workers: number;
	active: number;
	waiting: number;
	delayed: number;
	configured?: boolean;
}): { state: StageLoadState; loadPercent: number } {
	if (!configured) {
		return { state: "offline", loadPercent: 0 };
	}
	const backlog = waiting + delayed;
	if (workers === 0) {
		if (backlog > 0) {
			return { state: "backlogged", loadPercent: 100 };
		}
		return { state: "offline", loadPercent: 0 };
	}
	if (active > 0 && backlog > 0) {
		return { state: "saturated", loadPercent: 100 };
	}
	if (active > 0) {
		const ratio = Math.min(100, Math.max(35, Math.round((active / Math.max(workers, 1)) * 100)));
		return { state: "active", loadPercent: ratio };
	}
	if (backlog > 0) {
		return { state: "backlogged", loadPercent: 75 };
	}
	return { state: "idle", loadPercent: 6 };
}

export function PipelineFlow({ queue, throughputByQueue }: PipelineFlowProps) {
	const scans = useScans();
	const { data: processData } = useSWR<ProcessResponse>("/api/processes", fetcher, {
		refreshInterval: 5_000,
		revalidateOnFocus: false,
	});

	const queuesByLabel = new Map((queue.queues ?? []).map((item) => [item.label, item]));
	const procByLabel = new Map((processData?.queues ?? []).map((item) => [item.label, item]));

	const scanQueueInfo = queuesByLabel.get("scan");
	const activeScans =
		scanQueueInfo?.counts.active ??
		(scans.data?.scans ?? []).filter((scan) => scan.state === "active").length;
	const waitingScans =
		scanQueueInfo?.counts.waiting ??
		(scans.data?.scans ?? []).filter(
			(scan) => scan.state === "waiting" || scan.state === "delayed",
		).length;
	const delayedScans = scanQueueInfo?.counts.delayed ?? 0;
	const scanWorkers = scans.data?.workers ?? 0;
	const scanLoad = computeStageLoadState({
		workers: scanWorkers,
		active: activeScans,
		waiting: waitingScans,
		delayed: delayedScans,
		configured: Boolean(scanQueueInfo?.configured || scans.data),
	});

	const scanStage: StageCardData = {
		id: "scan",
		step: "Stage 1",
		title: "Folder Discovery",
		subtitle: "Walks disk folders & bulk-enqueues",
		queueName: scanQueueInfo?.name ?? "folder-scans",
		accent: "cyan",
		state: scanLoad.state,
		workers: scanWorkers,
		concurrency: scanQueueInfo?.concurrency ?? 1,
		active: activeScans,
		waiting: waitingScans,
		delayed: delayedScans,
		completed:
			scanQueueInfo?.counts.completed ??
			(scans.data?.scans ?? []).filter((scan) => scan.state === "completed").length,
		failed:
			scanQueueInfo?.counts.failed ??
			(scans.data?.scans ?? []).filter((scan) => scan.state === "failed").length,
		jobsPerMinute: throughputByQueue.scan?.jobsPerMinute ?? null,
		avgTimeMs: scanQueueInfo?.averageSuccessfulJobTimeMs ?? null,
		currentFile: scans.data?.scans.find((s) => s.state === "active")?.section ?? null,
		loadPercent: scanLoad.loadPercent,
	};

	const buildQueueStage = ({
		label,
		step,
		title,
		subtitle,
		queueName,
		accent,
	}: {
		label: "media" | "description" | "visual" | "faces";
		step: string;
		title: string;
		subtitle: string;
		queueName: string;
		accent: StageCardData["accent"];
	}): StageCardData => {
		const qInfo = queuesByLabel.get(label);
		const proc = procByLabel.get(label);
		const counts: QueueCounts = qInfo?.counts ?? {
			waiting: 0,
			active: 0,
			delayed: 0,
			completed: 0,
			failed: 0,
			paused: 0,
		};
		const workers = proc?.workers ?? 0;
		const load = computeStageLoadState({
			workers,
			active: counts.active,
			waiting: counts.waiting,
			delayed: counts.delayed,
			configured: Boolean(qInfo?.configured),
		});

		return {
			id: label,
			step,
			title,
			subtitle,
			queueName: qInfo?.name ?? queueName,
			accent,
			state: load.state,
			workers,
			concurrency: qInfo?.concurrency ?? null,
			active: counts.active,
			waiting: counts.waiting,
			delayed: counts.delayed,
			completed: counts.completed,
			failed: counts.failed,
			jobsPerMinute: throughputByQueue[label]?.jobsPerMinute ?? null,
			avgTimeMs: qInfo?.averageSuccessfulJobTimeMs ?? null,
			currentFile: proc?.jobs[0]?.file ?? null,
			loadPercent: load.loadPercent,
			stalled: proc?.stalled ?? 0,
			statusNote: proc?.error,
		};
	};

	const mediaStage = buildQueueStage({
		label: "media",
		step: "Stage 2",
		title: "Thumb + EXIF + pHash",
		subtitle: "Sharp / ffmpeg → Kvrocks, fans out downstream",
		queueName: "thumb-jobs",
		accent: "sky",
	});
	const descriptionStage = buildQueueStage({
		label: "description",
		step: "Stage 3A",
		title: "Ollama Vision (llava:7b)",
		subtitle: "Metal GPU captioning → Kvrocks & Typesense",
		queueName: "description-jobs",
		accent: "amber",
	});
	const visualStage = buildQueueStage({
		label: "visual",
		step: "Stage 3B",
		title: "SigLIP 2 Visual Vectors",
		subtitle: "CPU embeddings → Kvrocks & Typesense kNN",
		queueName: "visual-jobs",
		accent: "violet",
	});
	const faceStage = buildQueueStage({
		label: "faces",
		step: "Stage 3C",
		title: "InsightFace Detection",
		subtitle: "Optional faces profile → Kvrocks & person search",
		queueName: "face-jobs",
		accent: "emerald",
	});

	const searchRun = scans.data?.processes.find(
		(proc) => proc.kind === "search-run" && proc.state === "running",
	);
	const searchService = scans.data?.processes.find((proc) => proc.kind === "search-service");
	const searchFailed = scans.data?.processes.find(
		(proc) => proc.kind === "search-run" && proc.state === "failed",
	);
	const searchOnline = Boolean(
		searchRun || (searchService && searchService.state !== "unavailable"),
	);
	const searchState: StageLoadState = searchRun
		? "active"
		: searchFailed && !searchOnline
			? "backlogged"
			: searchOnline
				? "idle"
				: "offline";

	const fanOutActive =
		mediaStage.active > 0 ||
		descriptionStage.active > 0 ||
		visualStage.active > 0 ||
		faceStage.active > 0;

	return (
		<section className="rounded-[1.75rem] border border-white/10 bg-slate-950/50 p-4 shadow-xl shadow-black/20 backdrop-blur sm:p-5">
			<div className="flex flex-col gap-2 border-b border-white/10 pb-4 sm:flex-row sm:items-end sm:justify-between">
				<div>
					<div className="text-xs font-semibold uppercase tracking-[0.22em] text-sky-300/80">
						Parallel BullMQ Architecture
					</div>
					<h2 className="mt-1 text-2xl font-semibold text-white">
						Live Processing Pipeline
					</h2>
					<p className="mt-1 text-sm text-slate-400">
						Each stage runs on its own Redis queue with independent workers. Stage 2 fans
						out every processed image to Ollama (GPU), SigLIP 2 (CPU), and optional
						InsightFace face analysis in parallel.
					</p>
				</div>
				<div className="flex flex-wrap items-center gap-2 text-xs text-slate-300">
					<LegendPill color="bg-emerald-400" label="Saturated / Running" />
					<LegendPill color="bg-amber-400" label="Backlogged (0 workers)" />
					<LegendPill color="bg-slate-500" label="Idle / Offline" />
				</div>
			</div>

			<div className="mt-5 grid items-center gap-3 xl:grid-cols-[minmax(0,0.95fr)_auto_minmax(0,1.15fr)_auto_minmax(0,1.25fr)_auto_minmax(0,0.9fr)]">
				<PipelineStageCard stage={scanStage} />

				<FlowConnector active={scanStage.active > 0 || mediaStage.active > 0} label="enqueue" />

				<PipelineStageCard stage={mediaStage} />

				<FlowConnector active={fanOutActive} label="parallel fan-out" forked />

				<div className="space-y-3">
					<PipelineStageCard stage={descriptionStage} />
					<PipelineStageCard stage={visualStage} />
					<PipelineStageCard stage={faceStage} />
				</div>

				<FlowConnector
					active={
						descriptionStage.active > 0 ||
						visualStage.active > 0 ||
						faceStage.active > 0 ||
						Boolean(searchRun)
					}
					label="upsert"
					converged
				/>

				<article className="flex flex-col justify-between gap-3 rounded-2xl border border-emerald-400/20 bg-white/[0.03] p-4 shadow-lg shadow-black/20">
					<div className="space-y-2">
						<div className="flex items-center justify-between gap-2">
							<span className="text-[11px] font-semibold uppercase tracking-[0.2em] text-emerald-300">
								Stage 4
							</span>
							<StateBadge state={searchState} />
						</div>
						<h3 className="text-base font-semibold text-white">Typesense Index</h3>
						<p className="text-xs text-slate-400">
							Text captions + faces + SigLIP 2 kNN vectors ready for instant search.
						</p>
					</div>
					<div className="space-y-1.5 border-t border-white/8 pt-3 text-xs text-slate-300">
						<div className="flex items-center justify-between">
							<span className="text-slate-400">Text sync</span>
							<span className="font-medium text-white">
								{searchRun ? "rebuilding" : searchOnline ? "scheduled" : "on-upsert"}
							</span>
						</div>
						<div className="flex items-center justify-between">
							<span className="text-slate-400">Visual kNN</span>
							<span className="font-medium text-violet-200">live upsert</span>
						</div>
					</div>
				</article>
			</div>
		</section>
	);
}

function PipelineStageCard({ stage }: { stage: StageCardData }) {
	const accentRing = {
		cyan: "border-cyan-400/25",
		sky: "border-sky-400/25",
		amber: "border-amber-400/25",
		violet: "border-violet-400/25",
		emerald: "border-emerald-400/25",
	}[stage.accent];

	const barFill =
		stage.state === "backlogged"
			? "bg-amber-400"
			: stage.state === "offline"
				? "bg-slate-700"
				: {
						cyan: "bg-cyan-400",
						sky: "bg-sky-400",
						amber: "bg-amber-400",
						violet: "bg-violet-400",
						emerald: "bg-emerald-400",
					}[stage.accent];

	const backlog = stage.waiting + stage.delayed;

	return (
		<article
			className={[
				"rounded-2xl border bg-white/[0.03] p-4 shadow-lg shadow-black/20",
				stage.state === "backlogged" ? "border-amber-400/40" : accentRing,
			].join(" ")}
		>
			<div className="flex items-start justify-between gap-2">
				<div className="min-w-0">
					<div className="flex items-center gap-2">
						<span className="text-[11px] font-semibold uppercase tracking-[0.2em] text-slate-400">
							{stage.step}
						</span>
						<span className="truncate rounded-md border border-white/10 bg-slate-950/70 px-1.5 py-0.5 font-mono text-[10px] text-slate-300">
							{stage.queueName}
						</span>
					</div>
					<h3 className="mt-1 truncate text-base font-semibold text-white">
						{stage.title}
					</h3>
				</div>
				<StateBadge state={stage.state} />
			</div>

			<p className="mt-1 text-xs text-slate-400">{stage.subtitle}</p>

			<div className="mt-3">
				<div className="flex items-center justify-between text-[11px] text-slate-400">
					<span>Load</span>
					<span className="font-mono text-slate-200">
						{stage.active} active · {backlog.toLocaleString()} queued
					</span>
				</div>
				<div className="mt-1.5 h-2 overflow-hidden rounded-full bg-slate-900">
					<div
						className={[
							"h-full rounded-full transition-all duration-500",
							barFill,
							stage.state === "saturated" || stage.state === "active"
								? "animate-pulse"
								: "",
						].join(" ")}
						style={{ width: `${Math.max(0, Math.min(100, stage.loadPercent))}%` }}
					/>
				</div>
			</div>

			<dl className="mt-3 grid grid-cols-3 gap-2 text-center">
				<div className="rounded-xl border border-white/8 bg-slate-950/50 px-2 py-1.5">
					<dt
						className="truncate text-[10px] uppercase tracking-[0.14em] text-slate-400"
						title={
							stage.concurrency
								? `${stage.workers} worker process(es) × concurrency ${stage.concurrency} = up to ${stage.workers * stage.concurrency} parallel jobs`
								: undefined
						}
					>
						Workers
					</dt>
					<dd className="mt-0.5 text-xs font-semibold text-white">
						{stage.concurrency
							? `${stage.workers}×${stage.concurrency}`
							: stage.workers}
					</dd>
				</div>
				<div className="rounded-xl border border-white/8 bg-slate-950/50 px-2 py-1.5">
					<dt
						className="truncate text-[10px] uppercase tracking-[0.14em] text-slate-400"
						title="Finished jobs (completed + failed) per minute over the trailing five minutes"
					>
						Finished/min
					</dt>
					<dd className="mt-0.5 text-xs font-semibold text-white">
						{stage.jobsPerMinute !== null ? `${stage.jobsPerMinute.toFixed(1)}/m` : "—"}
					</dd>
				</div>
				<div className="rounded-xl border border-white/8 bg-slate-950/50 px-2 py-1.5">
					<dt className="text-[10px] uppercase tracking-[0.14em] text-slate-400">
						Avg time
					</dt>
					<dd className="mt-0.5 text-xs font-semibold text-white">
						{formatDurationMs(stage.avgTimeMs)}
					</dd>
				</div>
			</dl>

			{stage.currentFile ? (
				<div
					className="mt-2.5 truncate rounded-lg border border-white/8 bg-slate-950/70 px-2.5 py-1 font-mono text-[11px] text-sky-200"
					title={stage.currentFile}
				>
					▶ {stage.currentFile}
				</div>
			) : stage.failed > 0 ? (
				<div className="mt-2.5 text-[11px] text-rose-300">
					{stage.failed.toLocaleString()} failed · {stage.completed.toLocaleString()} completed
				</div>
			) : null}

			{stage.stalled ? (
				<div className="mt-2 text-[11px] text-amber-300">
					{stage.stalled} possibly stalled (lock expired; will be requeued)
				</div>
			) : null}

			{stage.statusNote ? (
				<div className="mt-2 break-words text-[11px] text-amber-300">{stage.statusNote}</div>
			) : null}
		</article>
	);
}

function FlowConnector({
	active,
	label,
	forked = false,
	converged = false,
}: {
	active: boolean;
	label: string;
	forked?: boolean;
	converged?: boolean;
}) {
	return (
		<div className="flex flex-row items-center justify-center gap-1.5 py-1 xl:flex-col xl:px-1">
			<span className="text-[10px] font-semibold uppercase tracking-[0.16em] text-slate-400">
				{label}
			</span>
			<svg
				width="38"
				height={forked || converged ? "44" : "18"}
				viewBox={forked || converged ? "0 0 38 44" : "0 0 38 18"}
				className={[
					"hidden xl:block",
					active ? "text-sky-300" : "text-slate-600",
				].join(" ")}
				aria-hidden="true"
			>
				{forked ? (
					<path
						d="M2 22 H14 C20 22 20 8 28 8 H35 M2 22 H14 C20 22 20 36 28 36 H35 M31 4 L36 8 L31 12 M31 32 L36 36 L31 40"
						fill="none"
						stroke="currentColor"
						strokeWidth="2"
						strokeLinecap="round"
						strokeLinejoin="round"
						className={active ? "animate-pulse" : ""}
					/>
				) : converged ? (
					<path
						d="M2 8 H10 C18 8 18 22 24 22 H35 M2 36 H10 C18 36 18 22 24 22 H35 M31 18 L36 22 L31 26"
						fill="none"
						stroke="currentColor"
						strokeWidth="2"
						strokeLinecap="round"
						strokeLinejoin="round"
						className={active ? "animate-pulse" : ""}
					/>
				) : (
					<path
						d="M2 9 H35 M30 4 L36 9 L30 14"
						fill="none"
						stroke="currentColor"
						strokeWidth="2"
						strokeLinecap="round"
						strokeLinejoin="round"
						className={active ? "animate-pulse" : ""}
					/>
				)}
			</svg>
			<span className="text-sm text-slate-500 xl:hidden" aria-hidden="true">
				↓
			</span>
		</div>
	);
}

function StateBadge({ state }: { state: StageLoadState }) {
	const config: Record<StageLoadState, { label: string; dot: string; classes: string }> = {
		saturated: {
			label: "Saturated",
			dot: "bg-emerald-400 animate-pulse",
			classes: "border-emerald-400/35 bg-emerald-400/15 text-emerald-200",
		},
		active: {
			label: "Running",
			dot: "bg-sky-400 animate-pulse",
			classes: "border-sky-400/35 bg-sky-400/15 text-sky-200",
		},
		backlogged: {
			label: "Backlogged",
			dot: "bg-amber-400",
			classes: "border-amber-400/35 bg-amber-400/15 text-amber-200",
		},
		idle: {
			label: "Idle",
			dot: "bg-slate-400",
			classes: "border-white/10 bg-white/[0.04] text-slate-300",
		},
		offline: {
			label: "Offline",
			dot: "bg-slate-600",
			classes: "border-white/10 bg-white/[0.03] text-slate-400",
		},
	};
	const item = config[state];
	return (
		<span
			className={[
				"inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-medium",
				item.classes,
			].join(" ")}
		>
			<span className={`h-1.5 w-1.5 rounded-full ${item.dot}`} />
			{item.label}
		</span>
	);
}

function LegendPill({ color, label }: { color: string; label: string }) {
	return (
		<span className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.03] px-2.5 py-1">
			<span className={`h-2 w-2 rounded-full ${color}`} />
			{label}
		</span>
	);
}

function formatDurationMs(value: number | null) {
	if (value === null || !Number.isFinite(value)) {
		return "—";
	}
	if (value < 1000) {
		return `${Math.round(value)} ms`;
	}
	if (value < 60_000) {
		return `${(value / 1000).toFixed(1)} s`;
	}
	return `${(value / 60_000).toFixed(1)} m`;
}
