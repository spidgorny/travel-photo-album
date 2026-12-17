export interface QueueTuiCounts {
	waiting: number;
	active: number;
	delayed: number;
	completed: number;
	failed: number;
	paused: number;
}

export interface QueueTuiQueue {
	label: string;
	configured: boolean;
	connectionUrl?: string | null;
	name: string;
	prefix: string;
	concurrency?: number;
	error?: string;
	counts: QueueTuiCounts;
	averageSuccessfulJobTimeMs: number | null;
	sampledSuccessfulJobs: number;
	throughputJobsPerMinute?: number | null;
}

export interface QueueTuiProcessJob {
	id: string;
	name: string;
	file: string | null;
	startedAt: number | null;
	possiblyStalled?: boolean;
	logs: string[];
}

export interface QueueTuiProcess {
	label: string;
	status: string;
	workers: number;
	active: number;
	waiting: number;
	stalled?: number;
	jobs: QueueTuiProcessJob[];
	error?: string;
}

export interface QueueTuiSnapshot {
	updatedAt?: string;
	queue: {
		configured: boolean;
		connectionUrl: string | null;
		name: string;
		prefix: string;
		counts: QueueTuiCounts;
		totalQueued: number;
		totalProcessed: number;
		averageSuccessfulJobTimeMs: number | null;
		throughputJobsPerMinute?: number | null;
		queues?: QueueTuiQueue[];
	};
	processes: QueueTuiProcess[];
}

export interface RenderQueueTuiOptions {
	width?: number;
	color?: boolean;
	now?: number;
	paused?: boolean;
	intervalMs?: number;
}

type StageState = "saturated" | "active" | "backlogged" | "idle" | "offline";

const ANSI = {
	reset: "\x1b[0m",
	bold: "\x1b[1m",
	dim: "\x1b[2m",
	red: "\x1b[31m",
	green: "\x1b[32m",
	yellow: "\x1b[33m",
	blue: "\x1b[34m",
	magenta: "\x1b[35m",
	cyan: "\x1b[36m",
	white: "\x1b[37m",
	gray: "\x1b[90m",
} as const;

function makePainter(color: RenderQueueTuiOptions["color"]) {
	const enabled = color === undefined ? true : Boolean(color);
	return (text: string, code: string) => (enabled ? `${code}${text}${ANSI.reset}` : text);
}

function stripAnsi(value: string) {
	return value.replace(/\x1b\[[0-9;]*m/g, "");
}

function visibleLength(value: string) {
	return stripAnsi(value).length;
}

function truncate(value: string, width: number) {
	if (width <= 0) return "";
	if (visibleLength(value) <= width) return value;
	const plain = stripAnsi(value);
	const chars = [...plain];
	if (chars.length <= width) return plain;
	return `${chars.slice(0, Math.max(0, width - 1)).join("")}…`;
}

function pad(value: string, width: number, align: "left" | "right" = "left") {
	const truncated = truncate(value, width);
	const padding = " ".repeat(Math.max(0, width - visibleLength(truncated)));
	return align === "right" ? `${padding}${truncated}` : `${truncated}${padding}`;
}

function formatNumber(value: number) {
	return new Intl.NumberFormat("en-US").format(Math.max(0, Math.round(value)));
}

function formatDuration(value: number | null | undefined) {
	if (value === null || value === undefined || !Number.isFinite(value)) return "—";
	if (value < 1000) return `${Math.round(value)}ms`;
	const seconds = value / 1000;
	if (seconds < 60) return `${seconds.toFixed(1)}s`;
	const minutes = Math.floor(seconds / 60);
	const remainingSeconds = Math.round(seconds % 60);
	if (minutes >= 60) {
		const hours = Math.floor(minutes / 60);
		return `${hours}h ${minutes % 60}m`;
	}
	return `${minutes}m ${remainingSeconds}s`;
}

function formatRate(value: number | null | undefined) {
	if (value === null || value === undefined || !Number.isFinite(value)) return "—";
	return `${value.toFixed(1)}/m`;
}

function redactUrl(raw: string | null | undefined) {
	if (!raw) return "not configured";
	return raw.replace(/\/\/[^@/]+@/, "//***@");
}

function computeStageState({
	label,
	configured,
	workers,
	concurrency,
	active,
	waiting,
	delayed,
	paused,
}: {
	label: string;
	configured: boolean;
	workers: number;
	concurrency: number;
	active: number;
	waiting: number;
	delayed: number;
	paused: number;
}): { state: StageState; loadPercent: number; capacity: number } {
	const backlog = waiting + delayed + paused;
	if (!configured) return { state: "offline", loadPercent: 0, capacity: 0 };
	if (label === "scan") {
		const capacity = active > 0 ? 1 : 0;
		if (active > 0 && backlog > 0) return { state: "saturated", loadPercent: 100, capacity };
		if (active > 0) return { state: "active", loadPercent: 75, capacity };
		if (backlog > 0) return { state: "backlogged", loadPercent: 75, capacity: 0 };
		return { state: "idle", loadPercent: 6, capacity };
	}
	const capacity = Math.max(workers, 0) * Math.max(concurrency, 1);
	if (workers === 0) {
		return backlog > 0
			? { state: "backlogged", loadPercent: 100, capacity: 0 }
			: { state: "offline", loadPercent: 0, capacity: 0 };
	}
	if (active > 0 && backlog > 0) return { state: "saturated", loadPercent: 100, capacity };
	if (active > 0) {
		return {
			state: "active",
			loadPercent: Math.min(100, Math.max(35, Math.round((active / Math.max(capacity, 1)) * 100))),
			capacity,
		};
	}
	if (backlog > 0) return { state: "backlogged", loadPercent: 75, capacity };
	return { state: "idle", loadPercent: 6, capacity };
}

function stateColor(state: StageState) {
	switch (state) {
		case "saturated":
			return ANSI.green;
		case "active":
			return ANSI.cyan;
		case "backlogged":
			return ANSI.yellow;
		case "offline":
			return ANSI.red;
		default:
			return ANSI.gray;
	}
}

function busyBar(
	percent: number,
	width: number,
	color: (text: string, code: string) => string,
	state: StageState,
) {
	const clamped = Math.max(0, Math.min(100, Math.round(percent)));
	const filled = Math.round((clamped / 100) * width);
	return color(`${"█".repeat(filled)}${"░".repeat(Math.max(0, width - filled))}`, stateColor(state));
}

function latestLogLine(logs: string[]) {
	const last = logs.at(-1);
	if (!last) return "";
	return last.replace(/^\[?[0-9T:.Z-]+\]?\s*/, "").trim();
}

export function renderQueueTui(
	snapshot: QueueTuiSnapshot,
	options: RenderQueueTuiOptions = {},
): string {
	const width = Math.max(72, Math.floor(options.width ?? 120));
	const now = options.now ?? Date.now();
	const paint = makePainter(options.color);
	const colorize = (code: string) => (text: string) => paint(text, code);
	const bold = colorize(ANSI.bold);
	const dim = colorize(ANSI.dim);
	const queues = snapshot.queue.queues ?? [];
	const queuesByLabel = new Map(queues.map((queue) => [queue.label, queue]));
	const processesByLabel = new Map(
		snapshot.processes.map((process) => [process.label, process]),
	);
	const stageLabels = queues.length
		? queues.map((queue) => queue.label)
		: ["scan", "media", "description", "visual", "faces"];

	const rows = stageLabels.map((label) => {
		const queue = queuesByLabel.get(label);
		const process = processesByLabel.get(label);
		const counts = queue?.counts ?? {
			waiting: 0,
			active: 0,
			delayed: 0,
			completed: 0,
			failed: 0,
			paused: 0,
		};
		const workers = process?.workers ?? 0;
		const concurrency = queue?.concurrency ?? 1;
		const status = computeStageState({
			label,
			configured: queue?.configured ?? false,
			workers,
			concurrency,
			active: counts.active,
			waiting: counts.waiting,
			delayed: counts.delayed,
			paused: counts.paused,
		});
		return {
			label,
			queue,
			process,
			counts,
			workers,
			concurrency,
			...status,
		};
	});

	const counts = snapshot.queue.counts;
	const totalActive = counts.active;
	const totalBacklog = counts.waiting + counts.delayed + counts.paused;
	const totalCapacity = rows.reduce((sum, row) => sum + row.capacity, 0);
	const overallState: StageState = !snapshot.queue.configured
		? "offline"
		: rows.some((row) => row.state === "saturated")
			? "saturated"
			: totalActive > 0
				? "active"
				: totalBacklog > 0 || rows.some((row) => row.state === "backlogged")
					? "backlogged"
					: rows.some((row) => row.state === "offline" && row.queue?.configured)
						? "idle"
						: "idle";
	const overallLabel =
		overallState === "saturated"
			? "BUSY / SATURATED"
			: overallState === "active"
				? "BUSY"
				: overallState === "backlogged"
					? "BACKLOGGED"
					: overallState === "offline"
						? "OFFLINE"
						: "IDLE";
	const capacityPercent =
		totalCapacity > 0
			? Math.min(100, Math.round((totalActive / totalCapacity) * 100))
			: totalActive > 0
				? 100
				: 0;
	const overallPercent = Math.max(
		capacityPercent,
		totalActive === 0 && totalBacklog > 0 ? 75 : 0,
		...rows.map((row) => row.loadPercent),
	);
	const updatedAt = snapshot.updatedAt ?? new Date(now).toISOString();
	const updatedLabel = Number.isNaN(Date.parse(updatedAt))
		? updatedAt
		: new Date(updatedAt).toLocaleTimeString();
	const statusColor =
		overallState === "saturated"
			? ANSI.green
			: overallState === "active"
				? ANSI.cyan
				: overallState === "backlogged"
					? ANSI.yellow
					: overallState === "offline"
						? ANSI.red
						: ANSI.gray;

	const lines: string[] = [];
	const title = `${bold("Photo Album")} ${dim("·")} ${bold("Pipeline Queue TUI")}`;
	const statusBadge = paint(` ${overallLabel} `, `${ANSI.bold}${statusColor}`);
	lines.push(`${title}   ${statusBadge}   ${dim(`updated ${updatedLabel}${options.paused ? " · PAUSED" : ""}`)}`);
	const connectionUrls = [
		...new Set(
			(snapshot.queue.connectionUrl ?? "")
				.split(",")
				.map((value) => value.trim())
				.filter(Boolean),
		),
	];
	lines.push(
		dim(
			`Redis ${connectionUrls.length ? connectionUrls.map(redactUrl).join(", ") : "not configured"} · queues ${queues.length || stageLabels.length} · interval ${(options.intervalMs ?? 2000) / 1000}s`,
		),
	);

	lines.push("");
	const compact = width < 108;
	const narrowOverall = width < 130;
	const overallBarWidth = narrowOverall
		? Math.max(12, Math.min(18, width - 84))
		: Math.max(16, Math.min(28, width - 64));
	const overallBar = busyBar(
		overallPercent,
		overallBarWidth,
		paint,
		overallState,
	);
	const overallSummary = [
		overallBar,
		paint(`${String(overallPercent).padStart(3)}%`, `${ANSI.bold}${statusColor}`),
		narrowOverall
			? `${bold(formatNumber(totalActive))}${totalCapacity ? dim(`/${formatNumber(totalCapacity)}`) : ""} active`
			: `${bold(formatNumber(totalActive))} active${totalCapacity ? dim(`/${formatNumber(totalCapacity)} slots`) : ""}`,
		`${bold(formatNumber(snapshot.queue.totalQueued))} queued`,
		`${counts.failed > 0 ? paint(`${formatNumber(counts.failed)} failed`, ANSI.red) : dim("0 failed")}`,
		`${bold(formatRate(snapshot.queue.throughputJobsPerMinute))}${narrowOverall ? "" : " finished"}`,
		dim(`avg ${formatDuration(snapshot.queue.averageSuccessfulJobTimeMs)}`),
	].join("  ·  ");
	lines.push(`${bold("OVERALL")}  ${overallSummary}`);

	lines.push("");
	const barWidth = compact ? 10 : 16;
	const stageWidth = compact ? 10 : 12;
	const stateWidth = 10;
	const header = [
		pad(bold("STAGE"), stageWidth),
		pad(bold("STATE"), stateWidth),
		pad(bold("LOAD"), barWidth + 5),
		pad(bold("WORKERS"), 7),
		pad(bold("ACT"), 5, "right"),
		pad(bold("WAIT"), 7, "right"),
		pad(bold("DELAY"), 6, "right"),
		pad(bold("FAIL"), 6, "right"),
		pad(bold("DONE"), 7, "right"),
		pad(bold("FIN/M"), 8, "right"),
		pad(bold("AVG"), 8, "right"),
	].join(" ");
	lines.push(header);
	lines.push(dim("─".repeat(Math.min(width, visibleLength(header)))));

	for (const row of rows) {
		const stateText = paint(
			row.state.toUpperCase(),
			`${ANSI.bold}${stateColor(row.state)}`,
		);
		const bar = busyBar(row.loadPercent, barWidth, paint, row.state);
		const loadCell = `${bar} ${String(row.loadPercent).padStart(3)}%`;
		const workers =
			row.label === "scan"
				? row.process
					? `${row.workers}×${row.concurrency}`
					: row.counts.active > 0
						? `1×${row.concurrency}`
						: "?"
				: `${row.workers}×${row.concurrency}`;
		lines.push(
			[
				pad(row.label, stageWidth),
				pad(stateText, stateWidth),
				pad(loadCell, barWidth + 5),
				pad(workers, 7),
				pad(formatNumber(row.counts.active), 5, "right"),
				pad(formatNumber(row.counts.waiting), 7, "right"),
				pad(formatNumber(row.counts.delayed), 6, "right"),
				pad(
					row.counts.failed > 0
						? paint(formatNumber(row.counts.failed), ANSI.red)
						: "0",
					6,
					"right",
				),
				pad(formatNumber(row.counts.completed), 7, "right"),
				pad(formatRate(row.queue?.throughputJobsPerMinute), 8, "right"),
				pad(formatDuration(row.queue?.averageSuccessfulJobTimeMs), 8, "right"),
			].join(" "),
		);
	}

	const activeJobs = snapshot.processes.flatMap((process) =>
		process.jobs.map((job) => ({ process, job })),
	);
	lines.push("");
	lines.push(bold("ACTIVE JOBS"));
	if (activeJobs.length === 0) {
		lines.push(dim("  none"));
	} else {
		const maxJobs = 10;
		for (const { process, job } of activeJobs.slice(0, maxJobs)) {
			const elapsed =
				job.startedAt !== null ? Math.max(0, now - job.startedAt) : null;
			const pathWidth = Math.max(20, width - 54);
			const fileLabel = truncate(job.file ?? job.name, pathWidth);
			const stalled = job.possiblyStalled ? paint(" STALLED", ANSI.red) : "";
			lines.push(
				`  ${bold(process.label.padEnd(12))} ${paint("▶", ANSI.cyan)} ${fileLabel}${stalled}  ${dim(
					`${formatDuration(elapsed)} elapsed`,
				)}`,
			);
			const log = latestLogLine(job.logs);
			if (log) {
				lines.push(`    ${dim(truncate(log, Math.max(20, width - 8)))}`);
			}
		}
		if (activeJobs.length > maxJobs) {
			lines.push(dim(`  … and ${activeJobs.length - maxJobs} more active jobs`));
		}
	}

	const issues = [
		...queues.flatMap((queue) => (queue.error ? [`${queue.label}: ${queue.error}`] : [])),
		...snapshot.processes.flatMap((process) =>
			process.error ? [`${process.label}: ${process.error}`] : [],
		),
	];
	if (issues.length) {
		lines.push("");
		lines.push(paint(bold("ISSUES"), ANSI.red));
		for (const issue of issues) {
			lines.push(`  ${paint(`! ${truncate(issue, Math.max(20, width - 4))}`, ANSI.red)}`);
		}
	}

	lines.push("");
	lines.push(
		dim(
			`Keys: q quit · r refresh · p pause   ${compact ? "" : "Queues: scan/media/description/visual/faces"}`.trim(),
		),
	);
	return `${lines.map((line) => truncate(line, width)).join("\n")}\n`;
}
