"use client";

import Link from "next/link";
import { useState } from "react";
import useSWR from "swr";
import { freshFetcher } from "../../lib/api/http";
import type {
	ServiceCheckResult,
	ServiceHealthStatus,
	SystemHealthSnapshot,
} from "../../lib/system/service-health";
import { AppHeader } from "../_components/app-header";
import type { UISection } from "../_components/ui-types";
import { buildHomeHref } from "../_components/url-paths";
import { ErrorState, getErrorMessage } from "../_components/widget/loading";

interface HealthDashboardProps {
	sections: UISection[];
	initialData: SystemHealthSnapshot;
}

const STATUS_STYLES: Record<
	ServiceHealthStatus,
	{ label: string; dot: string; badge: string; border: string }
> = {
	healthy: {
		label: "Healthy",
		dot: "bg-emerald-400 shadow-[0_0_10px_rgba(52,211,153,0.75)]",
		badge: "border-emerald-400/30 bg-emerald-400/10 text-emerald-200",
		border: "border-white/10 hover:border-emerald-300/30",
	},
	degraded: {
		label: "Degraded",
		dot: "bg-amber-400 shadow-[0_0_10px_rgba(251,191,36,0.75)]",
		badge: "border-amber-400/30 bg-amber-400/10 text-amber-200",
		border: "border-amber-400/25 hover:border-amber-300/40",
	},
	down: {
		label: "Down",
		dot: "bg-rose-400 shadow-[0_0_10px_rgba(251,113,133,0.75)]",
		badge: "border-rose-400/35 bg-rose-500/15 text-rose-200",
		border: "border-rose-400/30 hover:border-rose-300/45",
	},
	unconfigured: {
		label: "Unconfigured",
		dot: "bg-slate-500",
		badge: "border-white/10 bg-white/[0.04] text-slate-300",
		border: "border-white/10 hover:border-white/20",
	},
};

const CATEGORY_LABELS: Record<ServiceCheckResult["category"], string> = {
	storage: "Storage",
	queue: "Queue",
	search: "Search",
	ai: "AI Inference",
};

export function HealthDashboard({ sections, initialData }: HealthDashboardProps) {
	const [autoRefresh, setAutoRefresh] = useState(true);
	const { data, error, isValidating, mutate } = useSWR<SystemHealthSnapshot>(
		"/api/health/services",
		freshFetcher,
		{
			fallbackData: initialData,
			refreshInterval: autoRefresh ? 10_000 : 0,
			revalidateOnFocus: false,
		},
	);

	const snapshot = data ?? initialData;
	const healthyCount = snapshot.services.filter((service) => service.status === "healthy").length;
	const accessibleCollections = snapshot.collections.filter((col) => col.accessible).length;
	const overallStyle = STATUS_STYLES[snapshot.status];
	const overallHeadline =
		snapshot.status === "healthy"
			? "All dependent services operational"
			: snapshot.status === "degraded"
				? "Some services degraded or optional services offline"
				: "Core infrastructure issue detected";

	return (
		<div className="relative overflow-clip">
			<div className="pointer-events-none absolute inset-x-0 top-0 h-64 bg-[radial-gradient(circle_at_top,_rgba(56,189,248,0.16),_transparent_55%)]" />
			<main className="mx-auto flex min-h-screen w-full max-w-[1800px] flex-col gap-5 px-4 py-5 lg:px-6 xl:px-8">
				<AppHeader
					sections={sections}
					contextLabel="System health"
					contextValue={`${healthyCount} / ${snapshot.services.length} services healthy · ${accessibleCollections} / ${snapshot.collections.length} collections accessible`}
				/>

				<section className="space-y-5 rounded-[1.75rem] border border-white/10 bg-slate-950/45 p-4 shadow-xl shadow-black/20 backdrop-blur sm:p-6">
					<div className="flex flex-col gap-4 border-b border-white/10 pb-5 lg:flex-row lg:items-center lg:justify-between">
						<div className="space-y-2">
							<div className="flex flex-wrap items-center gap-3">
								<span
									className={[
										"inline-flex items-center gap-2 rounded-full border px-3 py-1 text-xs font-semibold uppercase tracking-[0.2em]",
										overallStyle.badge,
									].join(" ")}
								>
									<span className={`h-2 w-2 rounded-full ${overallStyle.dot}`} />
									{overallStyle.label}
								</span>
								<span className="text-xs text-slate-400">
									Last checked {formatTimestamp(snapshot.checkedAt)}
								</span>
							</div>
							<h2 className="text-2xl font-semibold text-white">{overallHeadline}</h2>
							<p className="text-sm text-slate-400">
								Live probes for Kvrocks, Redis, BullMQ workers, Typesense, Ollama, SigLIP 2,
								InsightFace, and configured media roots.
							</p>
						</div>

						<div className="flex flex-wrap items-center gap-2">
							<button
								type="button"
								onClick={() => setAutoRefresh((enabled) => !enabled)}
								className={[
									"rounded-full border px-3.5 py-2 text-xs font-semibold uppercase tracking-[0.18em] transition",
									autoRefresh
										? "border-sky-300/35 bg-sky-300/10 text-sky-100 hover:bg-sky-300/20"
										: "border-white/10 bg-white/[0.04] text-slate-300 hover:border-white/20 hover:text-white",
								].join(" ")}
							>
								Auto-refresh: {autoRefresh ? "10s" : "Off"}
							</button>
							<button
								type="button"
								onClick={() => void mutate()}
								disabled={isValidating}
								className="rounded-full border border-white/15 bg-white/[0.06] px-4 py-2 text-xs font-semibold uppercase tracking-[0.18em] text-white transition hover:border-sky-300/40 hover:bg-sky-300/15 disabled:cursor-not-allowed disabled:opacity-50"
							>
								{isValidating ? "Checking…" : "Refresh now"}
							</button>
						</div>
					</div>

					{error ? (
						<ErrorState
							message="Showing last known health snapshot; latest probe failed."
							error={error}
							details={getErrorMessage(error)}
							onRetry={() => mutate()}
						/>
					) : null}

					<div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
						{snapshot.services.map((service) => (
							<ServiceWidget key={service.id} service={service} />
						))}
					</div>

					<div className="grid gap-4 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
						<div className="rounded-[1.5rem] border border-white/10 bg-white/[0.03] p-5 shadow-lg shadow-black/20">
							<div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 pb-3">
								<div>
									<div className="text-xs font-semibold uppercase tracking-[0.2em] text-slate-400">
										Media mounts
									</div>
									<h3 className="mt-1 text-lg font-semibold text-white">
										Configured collections ({accessibleCollections}/{snapshot.collections.length})
									</h3>
								</div>
								<span
									className={[
										"inline-flex items-center gap-2 rounded-full border px-2.5 py-1 text-xs font-medium",
										snapshot.dataDir.writable
											? STATUS_STYLES.healthy.badge
											: STATUS_STYLES.down.badge,
									].join(" ")}
								>
									<span
										className={`h-1.5 w-1.5 rounded-full ${
											snapshot.dataDir.writable
												? STATUS_STYLES.healthy.dot
												: STATUS_STYLES.down.dot
										}`}
									/>
									./data {snapshot.dataDir.writable ? "writable" : "not writable"}
								</span>
							</div>

							<div className="mt-4 space-y-2.5">
								{snapshot.collections.map((collection) => (
									<div
										key={collection.id}
										className="flex flex-col gap-2 rounded-2xl border border-white/8 bg-slate-950/50 px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
									>
										<div className="min-w-0">
											<div className="flex flex-wrap items-center gap-2">
												<span
													className={`h-2 w-2 shrink-0 rounded-full ${
														collection.accessible
															? STATUS_STYLES.healthy.dot
															: STATUS_STYLES.down.dot
													}`}
												/>
												<Link
													href={buildHomeHref(collection.name)}
													className="truncate text-sm font-semibold text-white transition hover:text-sky-200"
												>
													{collection.name}
												</Link>
												{collection.thumbPath ? (
													<span
														className={[
															"rounded-full border px-2 py-0.5 text-[11px]",
															collection.thumbAccessible
																? "border-emerald-400/25 bg-emerald-400/10 text-emerald-200"
																: "border-amber-400/25 bg-amber-400/10 text-amber-200",
														].join(" ")}
													>
														disk thumbs: {collection.thumbAccessible ? "ok" : "missing"}
													</span>
												) : (
													<span className="rounded-full border border-sky-400/20 bg-sky-400/10 px-2 py-0.5 text-[11px] text-sky-200">
														Kvrocks thumbs
													</span>
												)}
											</div>
											<p className="mt-1 truncate font-mono text-xs text-slate-400">
												{collection.path ?? "Unresolved path"}
											</p>
											{collection.error && !collection.accessible ? (
												<p className="mt-1 break-all text-xs text-rose-300/90">
													{collection.error}
												</p>
											) : null}
										</div>
										<span
											className={[
												"w-fit shrink-0 rounded-full border px-2.5 py-1 text-xs font-medium",
												collection.accessible
													? STATUS_STYLES.healthy.badge
													: STATUS_STYLES.down.badge,
											].join(" ")}
										>
											{collection.accessible ? "Readable" : "Unavailable"}
										</span>
									</div>
								))}
							</div>
						</div>

						<div className="rounded-[1.5rem] border border-white/10 bg-white/[0.03] p-5 shadow-lg shadow-black/20">
							<div className="border-b border-white/10 pb-3">
								<div className="text-xs font-semibold uppercase tracking-[0.2em] text-slate-400">
									Application process
								</div>
								<h3 className="mt-1 text-lg font-semibold text-white">Next.js Runtime</h3>
							</div>
							<dl className="mt-4 grid grid-cols-2 gap-3">
								<MetricTile label="Node.js" value={snapshot.runtime.nodeVersion} />
								<MetricTile
									label="Platform"
									value={`${snapshot.runtime.platform}/${snapshot.runtime.arch}`}
								/>
								<MetricTile
									label="Uptime"
									value={formatDuration(snapshot.runtime.uptimeSeconds)}
								/>
								<MetricTile
									label="Metadata DAO"
									value={snapshot.runtime.metadataVersion}
								/>
								<MetricTile
									label="RSS Memory"
									value={formatBytes(snapshot.runtime.rssBytes)}
								/>
								<MetricTile
									label="Heap Used"
									value={formatBytes(snapshot.runtime.heapUsedBytes)}
								/>
							</dl>
						</div>
					</div>
				</section>
			</main>
		</div>
	);
}

function ServiceWidget({ service }: { service: ServiceCheckResult }) {
	const style = STATUS_STYLES[service.status];

	return (
		<article
			className={[
				"flex flex-col justify-between gap-4 rounded-[1.5rem] border bg-white/[0.03] p-5 shadow-lg shadow-black/20 transition",
				style.border,
			].join(" ")}
		>
			<div className="space-y-3">
				<div className="flex items-start justify-between gap-3">
					<div className="min-w-0">
						<div className="text-[11px] font-semibold uppercase tracking-[0.22em] text-slate-400">
							{CATEGORY_LABELS[service.category]}
						</div>
						<h3 className="mt-1 truncate text-lg font-semibold text-white">
							{service.name}
						</h3>
					</div>
					<span
						className={[
							"inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium",
							style.badge,
						].join(" ")}
					>
						<span className={`h-1.5 w-1.5 rounded-full ${style.dot}`} />
						{style.label}
					</span>
				</div>

				<p className="text-sm text-slate-300">{service.summary}</p>

				{service.endpoint ? (
					<div className="truncate rounded-xl border border-white/8 bg-slate-950/60 px-3 py-1.5 font-mono text-xs text-slate-300">
						{service.endpoint}
					</div>
				) : null}

				{service.metrics.length ? (
					<dl className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
						{service.metrics.map((metric) => (
							<MetricTile
								key={`${service.id}:${metric.label}`}
								label={metric.label}
								value={metric.value}
							/>
						))}
					</dl>
				) : null}

				{service.tags?.length ? (
					<div className="flex flex-wrap gap-1.5">
						{service.tags.map((tag) => (
							<span
								key={`${service.id}:${tag}`}
								className="rounded-lg border border-white/10 bg-slate-900/70 px-2 py-0.5 font-mono text-[11px] text-slate-300"
							>
								{tag}
							</span>
						))}
					</div>
				) : null}

				{service.error ? (
					<div className="rounded-xl border border-rose-400/25 bg-rose-500/10 px-3 py-2 text-xs leading-relaxed text-rose-200 whitespace-pre-wrap break-words">
						{service.error}
					</div>
				) : null}
			</div>

			<div className="flex items-center justify-between gap-2 border-t border-white/8 pt-3 text-xs text-slate-400">
				<span>
					{service.latencyMs !== null ? `Probe: ${service.latencyMs} ms` : "Not probed"}
				</span>
				{service.href ? (
					<Link
						href={service.href}
						className="font-medium text-sky-300 transition hover:text-sky-200"
					>
						{service.hrefLabel ?? "Inspect"} →
					</Link>
				) : null}
			</div>
		</article>
	);
}

function MetricTile({ label, value }: { label: string; value: string }) {
	return (
		<div className="min-w-0 rounded-xl border border-white/8 bg-slate-950/45 px-3 py-2">
			<dt className="truncate text-[11px] uppercase tracking-[0.14em] text-slate-400">
				{label}
			</dt>
			<dd className="mt-1 truncate text-sm font-semibold text-white" title={value}>
				{value}
			</dd>
		</div>
	);
}

function formatBytes(bytes: number): string {
	if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
	if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
	return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GiB`;
}

function formatDuration(totalSeconds: number): string {
	const seconds = Math.max(0, Math.floor(totalSeconds));
	const hours = Math.floor(seconds / 3600);
	const minutes = Math.floor((seconds % 3600) / 60);
	const secs = seconds % 60;
	if (hours > 0) return `${hours}h ${minutes}m`;
	if (minutes > 0) return `${minutes}m ${secs}s`;
	return `${secs}s`;
}

function formatTimestamp(iso: string): string {
	const parsed = Date.parse(iso);
	if (!Number.isFinite(parsed)) {
		return iso;
	}
	return new Intl.DateTimeFormat("en", {
		hour: "2-digit",
		minute: "2-digit",
		second: "2-digit",
		hour12: false,
	}).format(new Date(parsed));
}
