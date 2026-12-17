import "../lib/system/load-env.ts";
import { Redis } from "ioredis";
import { Logger } from "../lib/system/logger.ts";

const logger = new Logger("ingest-kvrocks");

interface CliOptions {
	sourceUrl: string;
	targetUrl: string | null;
	pattern: string;
	apply: boolean;
	overwrite: boolean;
	batchSize: number;
	limit: number;
}

function parseArgs(argv: string[]): CliOptions {
	const sourceUrl =
		optionValue(argv, "--source") ||
		process.env.INGEST_SOURCE_KVROCKS_URL?.trim() ||
		process.env.THUMB_KV_URL?.trim() ||
		process.env.REDIS_URL?.trim() ||
		"";
	const targetUrl =
		optionValue(argv, "--target") ||
		process.env.INGEST_TARGET_KVROCKS_URL?.trim() ||
		process.env.KVROCKS_TARGET_URL?.trim() ||
		null;
	const prefixFlag = optionValue(argv, "--prefix");
	const all = argv.includes("--all");
	const pattern = all
		? "*"
		: prefixFlag
			? prefixFlag.endsWith("*")
				? prefixFlag
				: `${prefixFlag}*`
			: `${process.env.THUMB_KV_PREFIX?.trim() || "travel-photo-album:thumb:v1"}:*`;
	const batchSize = Math.max(
		1,
		Number(optionValue(argv, "--batch-size") ?? process.env.INGEST_BATCH_SIZE ?? 100) || 100,
	);
	const limit = Math.max(0, Number(optionValue(argv, "--limit") ?? 0) || 0);

	if (argv.includes("--help") || argv.includes("-h")) {
		logger.log(
			[
				"Usage: pnpm ingest:kvrocks --target redis://<server-kvrocks-url> [--apply] [options]",
				"",
				"Copies keys from the local Kvrocks (source) to a server Kvrocks (target)",
				"using binary-safe DUMP/RESTORE, preserving TTLs. Dry-run unless --apply.",
				"",
				"Options:",
				"  --source <url>      Source Kvrocks URL (default: INGEST_SOURCE_KVROCKS_URL, THUMB_KV_URL, or REDIS_URL)",
				"  --target <url>      Target Kvrocks URL (required unless INGEST_TARGET_KVROCKS_URL is set)",
				"  --prefix <prefix>   Key prefix to copy (default: $THUMB_KV_PREFIX)",
				"  --all               Copy every key in the source database",
				"  --apply             Actually write to the target (default is dry-run)",
				"  --overwrite         Replace keys that already exist on the target (default: skip)",
				"  --batch-size <n>    SCAN/pipeline batch size (default: 100)",
				"  --limit <n>         Only consider the first n scanned keys (for testing)",
			].join("\n"),
		);
		process.exit(0);
	}

	return {
		sourceUrl,
		targetUrl,
		pattern,
		apply: argv.includes("--apply"),
		overwrite: argv.includes("--overwrite"),
		batchSize,
		limit,
	};
}

function optionValue(argv: string[], name: string): string | undefined {
	const index = argv.indexOf(name);
	if (index < 0) {
		return undefined;
	}
	return argv[index + 1];
}

function endpointOf(rawUrl: string): string {
	try {
		const url = new URL(rawUrl);
		return `${url.protocol}//${url.hostname}:${url.port || "(default)"}${url.pathname === "/" ? "" : url.pathname}`;
	} catch {
		return "invalid URL";
	}
}

function sameEndpoint(left: string, right: string): boolean {
	try {
		const a = new URL(left);
		const b = new URL(right);
		const normalize = (url: URL) =>
			`${url.protocol}//${url.hostname.toLowerCase()}:${url.port || (url.protocol === "rediss:" ? "6380" : "6379")}${url.pathname === "/" ? "/0" : url.pathname}`;
		return normalize(a) === normalize(b);
	} catch {
		return left === right;
	}
}

async function main() {
	const options = parseArgs(process.argv.slice(2));

	if (!options.sourceUrl) {
		throw new Error(
			"Source Kvrocks URL is not configured; pass --source or set THUMB_KV_URL/REDIS_URL",
		);
	}
	if (!options.targetUrl) {
		throw new Error(
			"Target Kvrocks URL is required; pass --target redis://<server-host>:6666 or set INGEST_TARGET_KVROCKS_URL",
		);
	}
	if (sameEndpoint(options.sourceUrl, options.targetUrl)) {
		throw new Error("Source and target Kvrocks endpoints are identical; refusing to ingest into itself");
	}

	const connectionOptions = {
		connectTimeout: 10_000,
		maxRetriesPerRequest: 2,
	} as const;

	const source = new Redis(options.sourceUrl, connectionOptions);
	const target = new Redis(options.targetUrl, connectionOptions);
	source.on("error", (error) => {
		console.error("ingest_kvrocks.source_connection", {
			"ingest_kvrocks.result": "failed",
			"error.message": error.message,
		});
	});
	target.on("error", (error) => {
		console.error("ingest_kvrocks.target_connection", {
			"ingest_kvrocks.result": "failed",
			"error.message": error.message,
		});
	});

	let scanned = 0;
	let copied = 0;
	let skippedExisting = 0;
	let skippedMissing = 0;
	let failed = 0;
	const firstFailures: string[] = [];

	try {
		await Promise.all([source.ping(), target.ping()]);
		logger.log("ingest_kvrocks.start", {
			"ingest_kvrocks.result": options.apply ? "apply" : "dry-run",
			source: endpointOf(options.sourceUrl),
			target: endpointOf(options.targetUrl),
			pattern: options.pattern,
			overwrite: options.overwrite,
			batchSize: options.batchSize,
			limit: options.limit || "all",
		});

		let cursor = "0";
		do {
			const [nextCursor, keys] = await source.scan(
				cursor,
				"MATCH",
				options.pattern,
				"COUNT",
				options.batchSize,
			);
			cursor = nextCursor;

			const batchKeys =
				options.limit > 0 ? keys.slice(0, Math.max(0, options.limit - scanned)) : keys;
			scanned += batchKeys.length;

			if (batchKeys.length) {
				const existsPipeline = target.pipeline();
				for (const key of batchKeys) {
					existsPipeline.exists(key);
				}
				const existsResults = await existsPipeline.exec();
				const existsByKey = new Map<string, boolean>();
				batchKeys.forEach((key, index) => {
					const result = existsResults?.[index];
					existsByKey.set(key, result?.[0] === null && result[1] === 1);
				});

				const keysToCopy = batchKeys.filter((key) => {
					if (!options.overwrite && existsByKey.get(key)) {
						skippedExisting += 1;
						return false;
					}
					return true;
				});

				if (options.apply && keysToCopy.length) {
					type BinaryPipeline = {
						pttl(key: string): void;
						sendCommand(command: unknown): void;
						exec(): Promise<Array<[Error | null, unknown]> | null>;
					};
					const readPipeline = source.pipeline() as unknown as BinaryPipeline;
					for (const key of keysToCopy) {
						readPipeline.pttl(key);
						readPipeline.sendCommand(
							new Redis.Command("DUMP", [key], { replyEncoding: null }),
						);
					}
					const readResults = await readPipeline.exec();

					const writePipeline = target.pipeline() as unknown as Omit<BinaryPipeline, "pttl">;
					const writeIndexes: number[] = [];
					for (const [index, key] of keysToCopy.entries()) {
						const ttl = readResults?.[index * 2]?.[1] as number | undefined;
						const dump = readResults?.[index * 2 + 1]?.[1] as Buffer | string | null | undefined;
						if (ttl === -2 || !dump) {
							skippedMissing += 1;
							continue;
						}
						const payload = Buffer.isBuffer(dump) ? dump : Buffer.from(String(dump), "latin1");
						const restoreTtl = typeof ttl === "number" && ttl > 0 ? ttl : 0;
						writeIndexes.push(index);
						writePipeline.sendCommand(
							new Redis.Command("RESTORE", [key, restoreTtl, payload, "REPLACE"]),
						);
					}

					if (writeIndexes.length) {
						const writeResults = await writePipeline.exec();
						writeIndexes.forEach((keyIndex, writeIndex) => {
							const result = writeResults?.[writeIndex];
							if (result?.[0] === null) {
								copied += 1;
							} else {
								failed += 1;
								if (firstFailures.length < 10) {
									const error = result?.[0];
									firstFailures.push(
										`${keysToCopy[keyIndex]}: ${error instanceof Error ? error.message : String(error)}`,
									);
								}
							}
						});
					}
				} else if (!options.apply) {
					copied += keysToCopy.length;
				}
			}

			logger.log("ingest_kvrocks.progress", {
				"ingest_kvrocks.result": "running",
				"keys.scanned": scanned,
				"keys.copied": optionLabel(options, copied),
				"keys.skippedExisting": skippedExisting,
				"keys.skippedMissing": skippedMissing,
				"keys.failed": failed,
			});

			if (options.limit > 0 && scanned >= options.limit) {
				break;
			}
		} while (cursor !== "0");
	} finally {
		await Promise.allSettled([source.quit(), target.quit()]);
	}

	logger.log("ingest_kvrocks.done", {
		"ingest_kvrocks.result": failed > 0 ? "failed" : "succeeded",
		mode: options.apply ? "apply" : "dry-run",
		"keys.scanned": scanned,
		"keys.copied": optionLabel(options, copied),
		"keys.skippedExisting": skippedExisting,
		"keys.skippedMissing": skippedMissing,
		"keys.failed": failed,
	});

	for (const failure of firstFailures) {
		console.error("ingest_kvrocks.key_failed", { failure });
	}

	if (failed > 0) {
		process.exitCode = 1;
	}
}

function optionLabel(options: CliOptions, value: number) {
	return options.apply ? value : `${value} (would copy)`;
}

main().catch((error) => {
	console.error(error instanceof Error ? error.message : String(error));
	process.exit(1);
});
