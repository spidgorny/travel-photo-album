import "../lib/system/load-env.ts";
import process from "node:process";
import { closeRedisClient } from "../lib/system/cache.ts";
import { closeThumbKvClient } from "../lib/media/thumb-store.ts";
import { closeThumbQueue } from "../lib/media/thumb-queue.ts";
import { closeDescriptionQueue } from "../lib/media/description-queue.ts";
import { closeVisualQueue } from "../lib/media/visual-queue.ts";
import { closeFaceQueue } from "../lib/media/face-queue.ts";
import { closeScanQueue } from "../lib/media/scan-queue.ts";
import { getQueueInfo } from "../lib/system/queue-info.ts";
import { getProcessInfo } from "../lib/system/process-info.ts";
import {
	renderQueueTui,
	type QueueTuiSnapshot,
} from "../lib/system/queue-tui-view.ts";

interface TuiOptions {
	once: boolean;
	intervalMs: number;
	width?: number;
	color: boolean;
}

function parseArgs(args: string[]): TuiOptions {
	const options: TuiOptions = {
		once: args.includes("--once"),
		intervalMs: 2000,
		color:
			Boolean(process.stdout.isTTY) &&
			!process.env.NO_COLOR &&
			!args.includes("--no-color"),
	};
	for (let index = 0; index < args.length; index += 1) {
		const arg = args[index];
		if (arg === "--once" || arg === "--no-color") continue;
		if (arg === "--interval" || arg.startsWith("--interval=")) {
			const raw = arg.includes("=")
				? arg.slice("--interval=".length)
				: args[++index];
			const value = Number(raw);
			if (!Number.isFinite(value) || value < 500) {
				throw new Error("--interval must be a number >= 500 (milliseconds)");
			}
			options.intervalMs = Math.round(value);
			continue;
		}
		if (arg === "--width" || arg.startsWith("--width=")) {
			const raw = arg.includes("=") ? arg.slice("--width=".length) : args[++index];
			const value = Number(raw);
			if (!Number.isInteger(value) || value < 72) {
				throw new Error("--width must be an integer >= 72");
			}
			options.width = value;
			continue;
		}
		if (arg === "--help" || arg === "-h") {
			console.log(
				[
					"Usage: pnpm queues:tui [--once] [--interval <ms>] [--width <cols>] [--no-color]",
					"",
					"Interactive terminal dashboard for the BullMQ pipeline queues.",
					"Keys: q quit · r refresh · p pause/resume",
					"",
					"Examples:",
					"  pnpm queues:tui",
					"  pnpm queues:tui --once --no-color",
					"  docker compose exec media-worker pnpm queues:tui",
				].join("\n"),
			);
			process.exit(0);
		}
		throw new Error(`Unknown argument: ${arg}`);
	}
	return options;
}

async function loadSnapshot(): Promise<QueueTuiSnapshot> {
	const [queue, processes] = await Promise.all([getQueueInfo(), getProcessInfo()]);
	return {
		updatedAt: new Date().toISOString(),
		queue,
		processes,
	};
}

async function closeDependencies() {
	await Promise.allSettled([
		closeThumbQueue(),
		closeDescriptionQueue(),
		closeVisualQueue(),
		closeFaceQueue(),
		closeScanQueue(),
		closeRedisClient(),
		closeThumbKvClient(),
	]);
}

async function main() {
	const options = parseArgs(process.argv.slice(2));

	if (options.once || !process.stdout.isTTY) {
		try {
			const snapshot = await loadSnapshot();
			process.stdout.write(
				renderQueueTui(snapshot, {
					width: options.width ?? process.stdout.columns ?? 120,
					color: options.color,
					intervalMs: options.intervalMs,
				}),
			);
		} finally {
			await closeDependencies();
		}
		return;
	}

	let snapshot: QueueTuiSnapshot | null = null;
	let lastError = "";
	let paused = false;
	let stopping = false;
	let refreshing = false;
	let timer: ReturnType<typeof setTimeout> | undefined;

	const draw = () => {
		const width = options.width ?? process.stdout.columns ?? 120;
		if (!snapshot) {
			const message = lastError || "Loading queue information…";
			process.stdout.write(`\x1b[H\x1b[2J${message}\n`);
			return;
		}
		const rendered = renderQueueTui(snapshot, {
			width,
			color: options.color,
			paused,
			intervalMs: options.intervalMs,
		});
		const lines = rendered.replace(/\n$/, "").split("\n");
		if (lastError) {
			lines.push(
				options.color
					? `\x1b[31m! refresh failed: ${lastError}\x1b[0m`
					: `! refresh failed: ${lastError}`,
			);
		}
		const maxRows = process.stdout.rows
			? Math.max(12, process.stdout.rows - 1)
			: lines.length;
		const visible = lines.slice(0, maxRows);
		if (lines.length > maxRows && visible.length) {
			visible[visible.length - 1] = `… ${lines.length - maxRows} more line(s) hidden (enlarge terminal)`;
		}
		process.stdout.write(`\x1b[H\x1b[2J${visible.join("\n")}\n`);
	};

	const refresh = async () => {
		if (refreshing) return;
		refreshing = true;
		try {
			snapshot = await loadSnapshot();
			lastError = "";
		} catch (error) {
			lastError = error instanceof Error ? error.message : String(error);
		} finally {
			refreshing = false;
			draw();
		}
	};

	const schedule = () => {
		if (stopping) return;
		timer = setTimeout(async () => {
			if (!paused) await refresh();
			schedule();
		}, options.intervalMs);
	};

	const cleanup = async (exitCode = 0) => {
		if (stopping) return;
		stopping = true;
		if (timer) clearTimeout(timer);
		process.stdout.write("\x1b[?25h\x1b[?1049l");
		if (process.stdin.isTTY) {
			try {
				process.stdin.setRawMode(false);
			} catch {}
		}
		process.stdin.pause();
		await closeDependencies();
		process.exit(exitCode);
	};

	process.stdout.write("\x1b[?1049h\x1b[?25l");
	if (process.stdin.isTTY) {
		process.stdin.setRawMode(true);
		process.stdin.resume();
		process.stdin.setEncoding("utf8");
		process.stdin.on("data", (data: string) => {
			if (data === "q" || data === "Q" || data === "\u0003") {
				void cleanup(0);
				return;
			}
			if (data === "r" || data === "R") {
				void refresh();
				return;
			}
			if (data === "p" || data === "P") {
				paused = !paused;
				draw();
			}
		});
	}
	process.stdout.on("resize", draw);
	process.on("SIGINT", () => void cleanup(0));
	process.on("SIGTERM", () => void cleanup(0));
	process.on("uncaughtException", (error) => {
		console.error("queue_tui.runtime", { "error.message": error.message });
		void cleanup(1);
	});
	process.on("unhandledRejection", (error) => {
		lastError = error instanceof Error ? error.message : String(error);
		draw();
	});

	await refresh();
	schedule();
}

main().catch(async (error) => {
	console.error(error instanceof Error ? error.message : String(error));
	await closeDependencies();
	process.exitCode = 1;
});
