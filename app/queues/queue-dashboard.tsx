"use client";

import Link from "next/link";
import useSWR from "swr";
import { fetcher } from "../../lib/api/http";
import { AppHeader } from "../_components/app-header";
import type {
	QueueCounts,
	QueueDurationHistogramBucket,
	QueueInfo,
	QueuePipelineStepStat,
	QueueProgressResponse,
	UISection,
} from "../_components/ui-types";
import { ErrorState, Loading, getErrorMessage } from "../_components/widget/loading";
import { PipelineFlow } from "./pipeline-flow";
import { SearchRebuildControl } from "./search-rebuild-control";

const queueStateLabels: Array<keyof QueueCounts> = [
	"waiting",
	"active",
	"delayed",
	"paused",
	"completed",
	"failed",
];

type QueueThroughputMetrics = {
	windowMs: number;
	processedDelta: number;
	jobsPerMinute: number | null;
};

export function QueueDashboard({
	sections,
	initialData,
}: {
	sections: UISection[];
	initialData: QueueProgressResponse;
}) {
	const { data, error, isLoading } = useSWR<QueueProgressResponse>("/api/queue-info", fetcher, {
		fallbackData: initialData,
		refreshInterval: 5_000,
		revalidateOnFocus: false,
	});

	const snapshot = data ?? initialData;
	const queue = snapshot.queue;
	const overallStats = summarizeQueue(queue);
	const perQueueStats = (queue.queues ?? []).map((singleQueue) => ({
		...singleQueue,
		stats: summarizeQueue(singleQueue),
	}));
	const mediaQueueStats = perQueueStats.find((singleQueue) => singleQueue.label === "media");
	// Throughput is measured server-side from completed-job finish timestamps over a
	// trailing five-minute window. BullMQ's retained completed count is capped
	// (removeOnComplete), so differencing that count would incorrectly show 0/min
	// for a saturated queue.
	const throughputByQueue: Record<string, QueueThroughputMetrics> = Object.fromEntries([
		[
			"__all__",
			{
				windowMs: 300_000,
				processedDelta: 0,
				jobsPerMinute: queue.throughputJobsPerMinute ?? null,
			} satisfies QueueThroughputMetrics,
		],
		...(queue.queues ?? []).map((singleQueue) => [
			singleQueue.label,
			{
				windowMs: 300_000,
				processedDelta: 0,
				jobsPerMinute: singleQueue.throughputJobsPerMinute ?? null,
			} satisfies QueueThroughputMetrics,
		]),
	]);

	const contextValue = queue.configured
		? `${overallStats.totalQueued} queued across ${Math.max(queue.queues?.length ?? 0, 1)} queue${(queue.queues?.length ?? 0) === 1 ? "" : "s"}`
		: "Queue processing is not configured";

	return (
		<div className="relative overflow-hidden">
			<div className="pointer-events-none absolute inset-x-0 top-0 h-64 bg-[radial-gradient(circle_at_top,rgba(125,211,252,0.18),transparent_55%)]" />
			<main className="mx-auto flex min-h-screen w-full max-w-[1800px] flex-col gap-5 px-4 py-5 lg:px-6 xl:px-8">
				<AppHeader
					sections={sections}
					contextLabel="Queue dashboard"
					contextValue={contextValue}
				/>
				<PipelineFlow queue={queue} throughputByQueue={throughputByQueue} />
				<SearchRebuildControl />
				<Link
					href="/queues/folder-scan"
					className="flex items-center justify-between gap-3 rounded-[1.5rem] border border-white/10 bg-slate-950/45 px-5 py-4 shadow-xl shadow-black/20 backdrop-blur transition hover:border-cyan-300/35 hover:bg-cyan-300/[0.04]"
				>
					<div>
						<div className="text-xs font-semibold uppercase tracking-[0.2em] text-cyan-300/80">
							Stage 1 · folder-scans
						</div>
						<div className="mt-1 text-base font-semibold text-white">Folder scans</div>
						<p className="mt-0.5 text-sm text-slate-400">
							Scan history, discovery progress, enqueued counts, and per-scan logs.
						</p>
					</div>
					<span className="shrink-0 text-sm font-medium text-sky-300">Open →</span>
				</Link>
				<section className="min-w-0 rounded-[1.75rem] border border-white/10 bg-slate-950/45 p-4 shadow-xl shadow-black/20 backdrop-blur sm:p-5">
					<div className="flex flex-col gap-4 border-b border-white/10 pb-4 lg:flex-row lg:items-end lg:justify-between">
						<div>
							<h2 className="text-2xl font-semibold text-white">Queue details</h2>
							<p className="mt-2 text-sm text-slate-400">
								Live queue snapshots for media, description, visual embedding, and face analysis jobs.
							</p>
							<p className="mt-2 text-xs uppercase tracking-[0.18em] text-slate-500">
								Finished/min counts completed and failed job finish timestamps over the trailing
								five minutes, so actively failing stages do not read as zero. Average time uses
								successful jobs only.
							</p>
						</div>
						<div className="text-sm text-slate-400">
							Updated <span className="text-slate-200" suppressHydrationWarning>{formatTimestamp(snapshot.updatedAt)}</span>
						</div>
					</div>

					{isLoading && !data ? (
						<div className="mt-5 text-sm text-slate-300">
							<Loading />
						</div>
					) : null}

					{queue.configured ? (
						<div className="mt-5 space-y-5">
							<div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
								<StatCard label="Queued now" value={overallStats.totalQueued} detail="waiting + active + delayed + paused" />
								<StatCard label="Processing now" value={queue.counts.active} detail={`${queue.counts.waiting} waiting`} />
								<StatCard label="Retries delayed" value={queue.counts.delayed} detail={`${queue.counts.failed} failed overall`} />
								<StatCard label="Success rate" value={formatPercent(overallStats.successRate)} detail={`${overallStats.totalProcessed} processed`} />
							</div>

							<div className="overflow-x-auto rounded-[1.5rem] border border-white/10 bg-slate-950/50">
								<table className="min-w-full divide-y divide-white/10 text-sm">
									<thead className="bg-white/[0.04] text-xs uppercase tracking-[0.18em] text-slate-400">
										<tr>
											<th className="px-4 py-3 text-left">Queue</th>
											<th className="px-4 py-3 text-left">Configured</th>
											<th className="px-4 py-3 text-right">Queued</th>
											<th className="px-4 py-3 text-right">Active</th>
											<th className="px-4 py-3 text-right">Delayed</th>
											<th className="px-4 py-3 text-right">Paused</th>
											<th className="px-4 py-3 text-right">Completed</th>
											<th className="px-4 py-3 text-right">Failed</th>
											<th className="px-4 py-3 text-right">Processed</th>
											<th className="px-4 py-3 text-right">Success</th>
											<th className="px-4 py-3 text-right">Finished/min</th>
											<th className="px-4 py-3 text-right">Avg success time</th>
										</tr>
									</thead>
									<tbody className="divide-y divide-white/5 text-slate-200">
										<QueueRow
											label="All queues"
											configured={queue.configured}
											counts={queue.counts}
											stats={overallStats}
											throughput={throughputByQueue.__all__ ?? emptyThroughputMetrics()}
											averageSuccessfulJobTimeMs={queue.averageSuccessfulJobTimeMs}
											sampledSuccessfulJobs={queue.sampledSuccessfulJobs}
										/>
										{perQueueStats.map((singleQueue) => (
											<QueueRow
												key={singleQueue.label}
												label={singleQueue.label}
												configured={singleQueue.configured}
												counts={singleQueue.counts}
												stats={singleQueue.stats}
												throughput={throughputByQueue[singleQueue.label] ?? emptyThroughputMetrics()}
												averageSuccessfulJobTimeMs={singleQueue.averageSuccessfulJobTimeMs}
												sampledSuccessfulJobs={singleQueue.sampledSuccessfulJobs}
											/>
										))}
									</tbody>
								</table>
							</div>

							<div className="grid gap-5 xl:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)]">
								<div className="overflow-x-auto rounded-[1.5rem] border border-white/10 bg-slate-950/50">
									<table className="min-w-full divide-y divide-white/10 text-sm">
										<thead className="bg-white/[0.04] text-xs uppercase tracking-[0.18em] text-slate-400">
											<tr>
												<th className="px-4 py-3 text-left">State</th>
												<th className="px-4 py-3 text-right">All queues</th>
												{perQueueStats.map((singleQueue) => (
													<th key={singleQueue.label} className="px-4 py-3 text-right">
														{singleQueue.label}
													</th>
												))}
											</tr>
										</thead>
										<tbody className="divide-y divide-white/5 text-slate-200">
											{queueStateLabels.map((state) => (
												<tr key={state}>
													<td className="px-4 py-3 font-medium capitalize text-white">{state}</td>
													<td className="px-4 py-3 text-right">{formatNumber(queue.counts[state])}</td>
													{perQueueStats.map((singleQueue) => (
														<td key={`${singleQueue.label}:${state}`} className="px-4 py-3 text-right">
															{formatNumber(singleQueue.counts[state])}
														</td>
													))}
												</tr>
											))}
										</tbody>
									</table>
								</div>

								<div className="overflow-x-auto rounded-[1.5rem] border border-white/10 bg-slate-950/50">
									<table className="min-w-full divide-y divide-white/10 text-sm">
										<thead className="bg-white/[0.04] text-xs uppercase tracking-[0.18em] text-slate-400">
											<tr>
												<th className="px-4 py-3 text-left">Queue</th>
												<th className="px-4 py-3 text-left">Name</th>
												<th className="px-4 py-3 text-left">Prefix</th>
												<th className="px-4 py-3 text-left">Connection</th>
											</tr>
										</thead>
										<tbody className="divide-y divide-white/5 text-slate-200">
											{perQueueStats.map((singleQueue) => (
												<tr key={`${singleQueue.label}:config`}>
													<td className="px-4 py-3 font-medium capitalize text-white">{singleQueue.label}</td>
													<td className="px-4 py-3">{singleQueue.name}</td>
													<td className="px-4 py-3">{singleQueue.prefix}</td>
													<td className="px-4 py-3 text-slate-300">
														<div className="max-w-[28rem] break-all">
															{singleQueue.connectionUrl ?? "Not configured"}
														</div>
													</td>
												</tr>
											))}
										</tbody>
									</table>
								</div>
							</div>

							<div className="rounded-[1.5rem] border border-white/10 bg-slate-950/50 p-4 shadow-xl shadow-black/20">
								<div className="flex flex-wrap items-end justify-between gap-3 border-b border-white/10 pb-4">
									<div>
										<h3 className="text-xl font-semibold text-white">Processing time histograms</h3>
										<p className="mt-2 text-sm text-slate-400">
											Distribution of preserved successful job runtimes for each queue.
										</p>
									</div>
									<p className="text-xs uppercase tracking-[0.18em] text-slate-500">
										Sourced from <span className="text-slate-300">/api/queue-info</span>
									</p>
								</div>
								<div className="mt-5 grid gap-5 xl:grid-cols-2">
									{perQueueStats.length > 0 ? (
										perQueueStats.map((singleQueue) => (
											<QueueRuntimeHistogramCard
												key={`${singleQueue.label}:histogram`}
												label={formatQueueDisplayLabel(singleQueue.label)}
												averageSuccessfulJobTimeMs={singleQueue.averageSuccessfulJobTimeMs}
												sampledSuccessfulJobs={singleQueue.sampledSuccessfulJobs}
												durationHistogram={singleQueue.durationHistogram}
											/>
										))
									) : (
										<div className="rounded-[1.25rem] border border-dashed border-white/10 bg-slate-900/40 px-5 py-6 text-sm text-slate-400 xl:col-span-2">
											No histogram buckets are available yet. The backend only draws these once preserved completed jobs include runtime timestamps.
										</div>
									)}
								</div>
							</div>

							{mediaQueueStats ? (
								<MediaPipelineStepStatsCard
									sampledJobs={mediaQueueStats.pipelineSampledJobs ?? 0}
									steps={mediaQueueStats.pipelineStepStats ?? []}
								/>
							) : null}

							{error ? (
								<ErrorState
									message="Showing the last queue snapshot."
									error={error}
									details={getErrorMessage(error) ?? "Refresh failed."}
								/>
							) : null}
						</div>
					) : (
						<div className="mt-5 rounded-[1.5rem] border border-dashed border-white/10 bg-slate-900/40 px-6 py-10 text-center">
							<h3 className="text-xl font-semibold text-white">Queues are disabled</h3>
							<p className="mt-3 text-sm leading-6 text-slate-400">
								Set the BullMQ connection environment variables to enable the media and
								description workers, then revisit this page.
							</p>
							{error ? (
								<div className="mt-5 text-left">
									<ErrorState
										message="Queue refresh failed."
										error={error}
										details={getErrorMessage(error) ?? "Refresh failed."}
									/>
								</div>
							) : null}
						</div>
					)}
				</section>
			</main>
		</div>
	);
}

function summarizeQueue(queue: Pick<QueueInfo, "counts" | "totalQueued" | "totalProcessed"> | {
	counts: QueueCounts;
}) {
	const totalQueued =
		"totalQueued" in queue
			? queue.totalQueued
			: queue.counts.waiting + queue.counts.active + queue.counts.delayed + queue.counts.paused;
	const totalProcessed =
		"totalProcessed" in queue
			? queue.totalProcessed
			: queue.counts.completed + queue.counts.failed;
	const successRate = totalProcessed > 0 ? (queue.counts.completed / totalProcessed) * 100 : null;
	return {
		totalQueued,
		totalProcessed,
		successRate,
	};
}

function QueueRow({
	label,
	configured,
	counts,
	stats,
	throughput,
	averageSuccessfulJobTimeMs,
	sampledSuccessfulJobs,
}: {
	label: string;
	configured: boolean;
	counts: QueueCounts;
	stats: ReturnType<typeof summarizeQueue>;
	throughput: QueueThroughputMetrics;
	averageSuccessfulJobTimeMs: number | null;
	sampledSuccessfulJobs: number;
}) {
	return (
		<tr>
			<td className="px-4 py-3 font-medium capitalize text-white">{label}</td>
			<td className="px-4 py-3">{configured ? "Yes" : "No"}</td>
			<td className="px-4 py-3 text-right">{formatNumber(stats.totalQueued)}</td>
			<td className="px-4 py-3 text-right">{formatNumber(counts.active)}</td>
			<td className="px-4 py-3 text-right">{formatNumber(counts.delayed)}</td>
			<td className="px-4 py-3 text-right">{formatNumber(counts.paused)}</td>
			<td className="px-4 py-3 text-right">{formatNumber(counts.completed)}</td>
			<td className="px-4 py-3 text-right">{formatNumber(counts.failed)}</td>
			<td className="px-4 py-3 text-right">{formatNumber(stats.totalProcessed)}</td>
			<td className="px-4 py-3 text-right">{formatPercent(stats.successRate)}</td>
			<td className="px-4 py-3 text-right">{formatJobsPerMinute(throughput.jobsPerMinute)}</td>
			<td className="px-4 py-3 text-right" title={formatSampleTitle(sampledSuccessfulJobs)}>
				{formatDuration(averageSuccessfulJobTimeMs)}
			</td>
		</tr>
	);
}

function StatCard({
	label,
	value,
	detail,
}: {
	label: string;
	value: number | string;
	detail: string;
}) {
	return (
		<div className="rounded-[1.5rem] border border-white/10 bg-white/[0.03] p-4 shadow-xl shadow-black/20">
			<p className="text-xs uppercase tracking-[0.18em] text-slate-400">{label}</p>
			<p className="mt-3 text-3xl font-semibold text-white">
				{typeof value === "number" ? formatNumber(value) : value}
			</p>
			<p className="mt-2 text-sm text-slate-400">{detail}</p>
		</div>
	);
}

function QueueRuntimeHistogramCard({
	label,
	averageSuccessfulJobTimeMs,
	sampledSuccessfulJobs,
	durationHistogram,
}: {
	label: string;
	averageSuccessfulJobTimeMs: number | null;
	sampledSuccessfulJobs: number;
	durationHistogram: QueueDurationHistogramBucket[];
}) {
	const maxCount = Math.max(...durationHistogram.map((bucket) => bucket.count), 1);

	if (!durationHistogram.length) {
		return (
			<div className="rounded-[1.5rem] border border-white/10 bg-slate-950/50 p-4 shadow-xl shadow-black/20">
				<div className="flex flex-wrap items-end justify-between gap-3">
					<div>
						<h3 className="text-lg font-semibold capitalize text-white">{label} runtime histogram</h3>
						<p className="mt-2 text-sm text-slate-400">
							No preserved successful jobs with runtime timestamps yet.
						</p>
					</div>
					<div className="text-right">
						<p className="text-xs uppercase tracking-[0.18em] text-slate-500">Average success time</p>
						<p className="mt-2 text-xl font-semibold text-white">
							{formatDuration(averageSuccessfulJobTimeMs)}
						</p>
					</div>
				</div>
			</div>
		);
	}

	return (
		<div className="rounded-[1.5rem] border border-white/10 bg-slate-950/50 p-4 shadow-xl shadow-black/20">
			<div className="flex flex-wrap items-end justify-between gap-3">
				<div>
					<h3 className="text-lg font-semibold capitalize text-white">{label} runtime histogram</h3>
					<p className="mt-2 text-sm text-slate-400">
						Typical successful job times from {formatNumber(sampledSuccessfulJobs)} preserved jobs,
						centered around the average runtime.
					</p>
				</div>
				<div className="text-right">
					<p className="text-xs uppercase tracking-[0.18em] text-slate-500">Average success time</p>
					<p className="mt-2 text-xl font-semibold text-white">
						{formatDuration(averageSuccessfulJobTimeMs)}
					</p>
				</div>
			</div>
			<div className="mt-5 flex h-48 items-stretch gap-2">
				{durationHistogram.map((bucket) => {
					const heightPercent = bucket.count > 0 ? Math.max((bucket.count / maxCount) * 100, 8) : 0;
					return (
						<div
							key={`${bucket.startMs}-${bucket.endMs}`}
							className="flex h-full min-w-0 flex-1 flex-col items-center gap-2"
						>
							<div className="text-[11px] text-slate-400">{formatNumber(bucket.count)}</div>
							<div className="flex w-full flex-1 items-end overflow-hidden rounded-md bg-slate-900/90 ring-1 ring-white/10">
								<div
									className="w-full rounded-t-md bg-gradient-to-t from-sky-500 via-sky-400 to-cyan-300 shadow-[0_0_18px_rgba(56,189,248,0.35)]"
									style={{ height: `${heightPercent}%` }}
									title={`${formatHistogramRange(bucket)}: ${formatNumber(bucket.count)} jobs`}
								/>
							</div>
							<div className="text-center text-[10px] leading-4 text-slate-500">
								{formatHistogramTick(bucket)}
							</div>
						</div>
					);
				})}
			</div>
			<p className="mt-3 text-xs text-slate-500">
				Bars show successful jobs per runtime bucket; outer buckets absorb rare outliers so the chart stays focused on typical runtimes.
			</p>
		</div>
	);
}

function MediaPipelineStepStatsCard({
	sampledJobs,
	steps,
}: {
	sampledJobs: number;
	steps: QueuePipelineStepStat[];
}) {
	const totalDurationMs = steps.reduce((sum, step) => sum + step.totalDurationMs, 0);

	return (
		<div className="rounded-[1.5rem] border border-sky-400/20 bg-slate-950/50 p-4 shadow-xl shadow-black/20 sm:p-5">
			<div className="flex flex-wrap items-end justify-between gap-3 border-b border-white/10 pb-4">
				<div>
					<div className="text-xs font-semibold uppercase tracking-[0.2em] text-sky-300/80">
						thumb-jobs internals
					</div>
					<h3 className="mt-1 text-xl font-semibold text-white">
						Media worker step breakdown
					</h3>
					<p className="mt-1 text-sm text-slate-400">
						Where media processing time goes, aggregated from the most recent{" "}
						{formatNumber(sampledJobs)} completed jobs with pipeline timings. Parent step
						durations have nested sub-steps subtracted, so shares do not double-count.
						Rows are sorted by typical per-job share, so rare multi-minute video jobs do
						not dominate the ordering; Total still shows their absolute time.
					</p>
				</div>
				<div className="text-right">
					<p className="text-xs uppercase tracking-[0.18em] text-slate-500">
						Measured step time
					</p>
					<p className="mt-1 text-xl font-semibold text-white">
						{formatDuration(totalDurationMs)}
					</p>
				</div>
			</div>

			{steps.length ? (
				<div className="mt-4 overflow-x-auto rounded-[1.25rem] border border-white/10 bg-slate-900/40">
					<table className="min-w-[52rem] divide-y divide-white/10 text-sm">
						<thead className="bg-white/[0.04] text-xs uppercase tracking-[0.16em] text-slate-400">
							<tr>
								<th className="px-4 py-3 text-left">Step</th>
								<th className="px-4 py-3 text-right">Runs</th>
								<th className="px-4 py-3 text-right">Avg</th>
								<th className="px-4 py-3 text-right">Median</th>
								<th className="px-4 py-3 text-right">p95</th>
								<th className="px-4 py-3 text-right">Max</th>
								<th className="px-4 py-3 text-right">Total</th>
								<th
									className="px-4 py-3 text-left"
									title="Median of this step's percentage of each sampled job (jobs without the step count as 0%)"
								>
									Typical share
								</th>
							</tr>
						</thead>
						<tbody className="divide-y divide-white/5 text-slate-200">
							{[...steps]
								.sort(
									(a, b) =>
										b.typicalSharePercent - a.typicalSharePercent ||
										b.totalDurationMs - a.totalDurationMs,
								)
								.map((step) => (
								<tr key={step.id}>
									<td className="px-4 py-3">
										<div className="font-medium text-white">{step.label}</div>
										{step.failed > 0 || step.skipped > 0 ? (
											<div className="mt-0.5 text-xs text-amber-300">
												{step.failed ? `${formatNumber(step.failed)} failed · ` : ""}
												{step.skipped ? `${formatNumber(step.skipped)} skipped` : ""}
											</div>
										) : null}
									</td>
									<td className="px-4 py-3 text-right">
										{formatNumber(step.runs)}
										<div className="text-xs text-slate-500">
											{formatNumber(step.jobsCovered)} jobs
										</div>
									</td>
									<td className="px-4 py-3 text-right">{formatDuration(step.averageDurationMs)}</td>
									<td className="px-4 py-3 text-right">{formatDuration(step.medianDurationMs)}</td>
									<td className="px-4 py-3 text-right">{formatDuration(step.p95DurationMs)}</td>
									<td className="px-4 py-3 text-right">{formatDuration(step.maxDurationMs)}</td>
									<td className="px-4 py-3 font-medium text-white text-right">
										{formatDuration(step.totalDurationMs)}
									</td>
									<td
										className="px-4 py-3"
										title={`Total-duration share ${step.sharePercent.toFixed(1)}%`}
									>
										<div className="flex min-w-36 items-center gap-2">
											<div className="h-2 flex-1 overflow-hidden rounded-full bg-white/10">
												<div
													className="h-full rounded-full bg-gradient-to-r from-sky-500 to-cyan-300"
													style={{ width: `${Math.max(0, Math.min(100, step.typicalSharePercent))}%` }}
												/>
											</div>
											<span className="w-12 text-right font-mono text-xs text-slate-300">
												{step.typicalSharePercent.toFixed(1)}%
											</span>
										</div>
									</td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
			) : (
				<div className="mt-4 rounded-[1.25rem] border border-dashed border-white/10 bg-slate-900/40 px-5 py-6 text-sm text-slate-400">
					No pipeline timings in the sampled completed media jobs yet. New jobs record
					per-step durations (source read, thumbnail resize/encode, metadata parsing,
					pHash, Kvrocks/Typesense writes, downstream queueing) into their BullMQ return
					value, so this table populates as jobs complete.
				</div>
			)}
		</div>
	);
}

function formatQueueDisplayLabel(label: string) {
	const labels: Record<string, string> = {
		scan: "Folder scans",
		media: "Media (thumb-jobs)",
		description: "Description (Ollama)",
		visual: "Visual (SigLIP 2)",
		faces: "Faces (InsightFace)",
	};
	return labels[label] ?? label;
}

function formatNumber(value: number) {
	return new Intl.NumberFormat().format(value);
}

function formatPercent(value: number | null) {
	if (value === null || Number.isNaN(value)) {
		return "--";
	}
	return `${value.toFixed(1)}%`;
}

function formatJobsPerMinute(value: number | null) {
	if (value === null || Number.isNaN(value)) {
		return "--";
	}
	return value.toFixed(2);
}

function formatDuration(value: number | null) {
	if (value === null || Number.isNaN(value)) {
		return "--";
	}
	if (value < 1000) {
		return `${Math.round(value)}ms`;
	}
	const seconds = value / 1000;
	if (seconds < 60) {
		return `${seconds.toFixed(1)}s`;
	}
	const minutes = Math.floor(seconds / 60);
	const remainingSeconds = seconds - minutes * 60;
	return `${minutes}m ${remainingSeconds.toFixed(0)}s`;
}

function formatDurationTick(valueMs: number) {
	if (valueMs < 1000) {
		return `${Math.round(valueMs)}ms`;
	}
	const seconds = valueMs / 1000;
	if (seconds < 60) {
		return `${seconds.toFixed(seconds < 10 ? 1 : 0)}s`;
	}
	const minutes = seconds / 60;
	if (minutes < 10) {
		return `${minutes.toFixed(1)}m`;
	}
	return `${Math.round(minutes)}m`;
}

function formatHistogramTick(bucket: QueueDurationHistogramBucket) {
	if (bucket.includesLowerTail) {
		return `<=${formatDurationTick(bucket.endMs)}`;
	}
	if (bucket.includesUpperTail) {
		return `>=${formatDurationTick(bucket.startMs)}`;
	}
	return formatDurationTick(bucket.endMs);
}

function formatHistogramRange(bucket: QueueDurationHistogramBucket) {
	if (bucket.includesLowerTail) {
		return `<=${formatDurationTick(bucket.endMs)}`;
	}
	if (bucket.includesUpperTail) {
		return `>=${formatDurationTick(bucket.startMs)}`;
	}
	return `${formatDurationTick(bucket.startMs)}–${formatDurationTick(bucket.endMs)}`;
}

function emptyThroughputMetrics(): QueueThroughputMetrics {
	return {
		windowMs: 0,
		processedDelta: 0,
		jobsPerMinute: null,
	};
}

function formatSampleTitle(sampledSuccessfulJobs: number) {
	if (sampledSuccessfulJobs <= 0) {
		return "No completed jobs available";
	}
	return `Average from ${sampledSuccessfulJobs} preserved successful jobs`;
}

function formatTimestamp(value: string) {
	return new Intl.DateTimeFormat(undefined, {
		dateStyle: "medium",
		timeStyle: "medium",
	}).format(new Date(value));
}
