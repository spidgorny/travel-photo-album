import "../lib/system/load-env.ts";
import { createWriteStream } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { Logger } from "../lib/system/logger.ts";

const logger = new Logger("download-siglip");

const MODEL_REPO = "google/siglip2-base-patch16-224";
const DEFAULT_REVISION = "75de2d55ec2d0b4efc50b3e9ad70dba96a7b2fa2";
const MODEL_FILES = [
	"config.json",
	"model.safetensors",
	"preprocessor_config.json",
	"special_tokens_map.json",
	"tokenizer.json",
	"tokenizer_config.json",
	"tokenizer.model",
] as const;

interface CliOptions {
	targetDir: string;
	revision: string;
	force: boolean;
}

function parseArgs(argv: string[]): CliOptions {
	let targetDir = process.env.SIGLIP_MODEL_HOST_PATH?.trim() || "./models/siglip2";
	let revision = process.env.SIGLIP_MODEL_REVISION?.trim() || DEFAULT_REVISION;
	let force = false;

	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (arg === "--help" || arg === "-h") {
			logger.log(
				[
					"Usage: pnpm download:siglip [options]",
					"",
					"Options:",
					`  --dir <path>        Target directory (default: SIGLIP_MODEL_HOST_PATH or ./models/siglip2)`,
					`  --revision <sha>    Hugging Face revision to fetch (default: ${DEFAULT_REVISION})`,
					"  --force             Re-download files even if they already exist",
				].join("\n"),
			);
			process.exit(0);
		} else if (arg === "--dir") {
			targetDir = argv[++i] || targetDir;
		} else if (arg === "--revision") {
			revision = argv[++i] || revision;
		} else if (arg === "--force") {
			force = true;
		}
	}

	return {
		targetDir: path.resolve(targetDir),
		revision,
		force,
	};
}

function formatBytes(bytes: number): string {
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
	if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
	return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GiB`;
}

async function downloadFile(url: string, destPath: string, fileName: string) {
	const response = await fetch(url, { redirect: "follow" });
	if (!response.ok || !response.body) {
		throw new Error(`Failed to download ${fileName}: HTTP ${response.status} ${response.statusText}`);
	}

	const totalBytes = Number(response.headers.get("content-length") || "0");
	const tmpPath = `${destPath}.tmp`;
	let downloaded = 0;
	let lastLoggedPct = -10;

	const nodeStream = Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0]);
	nodeStream.on("data", (chunk: Buffer) => {
		downloaded += chunk.length;
		if (totalBytes >= 10 * 1024 * 1024) {
			const pct = Math.floor((downloaded / totalBytes) * 100);
			if (pct >= lastLoggedPct + 10) {
				lastLoggedPct = pct;
				logger.log(
					`  ${fileName}: ${pct}% (${formatBytes(downloaded)} / ${formatBytes(totalBytes)})`,
				);
			}
		}
	});

	try {
		await pipeline(nodeStream, createWriteStream(tmpPath));
		await fs.rename(tmpPath, destPath);
	} catch (error) {
		await fs.rm(tmpPath, { force: true }).catch(() => {});
		throw error;
	}

	return downloaded;
}

async function main() {
	const options = parseArgs(process.argv.slice(2));
	const baseUrl = `https://huggingface.co/${MODEL_REPO}/resolve/${encodeURIComponent(options.revision)}`;

	logger.log(`Downloading ${MODEL_REPO}@${options.revision} -> ${options.targetDir}`);
	await fs.mkdir(options.targetDir, { recursive: true });

	let downloadedCount = 0;
	let skippedCount = 0;

	for (const fileName of MODEL_FILES) {
		const destPath = path.join(options.targetDir, fileName);
		if (!options.force) {
			const stat = await fs.stat(destPath).catch(() => null);
			if (stat?.isFile() && stat.size > 0) {
				logger.log(`skip ${fileName} (${formatBytes(stat.size)} already present)`);
				skippedCount += 1;
				continue;
			}
		}

		logger.log(`fetch ${fileName}...`);
		const bytes = await downloadFile(`${baseUrl}/${fileName}`, destPath, fileName);
		logger.log(`saved ${fileName} (${formatBytes(bytes)})`);
		downloadedCount += 1;
	}

	logger.log(
		`Done: ${downloadedCount} downloaded, ${skippedCount} skipped. Set SIGLIP_MODEL_REVISION=${options.revision} in .env.`,
	);
}

main().catch((error) => {
	console.error(error instanceof Error ? error.message : String(error));
	process.exit(1);
});
