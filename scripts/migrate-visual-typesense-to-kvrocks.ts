import "../lib/system/load-env.ts";
import { closeThumbKvClient } from "../lib/media/thumb-store.ts";
import { migrateLegacyTypesenseVisualsToKvrocks } from "../lib/search/visual-indexing.ts";
import { Logger } from "../lib/system/logger.ts";

const logger = new Logger("migrate-visual-typesense-to-kvrocks");
const args = process.argv.slice(2);
const modelIndex = args.indexOf("--model");
const limitIndex = args.indexOf("--limit");
const modelId = modelIndex >= 0 ? args[modelIndex + 1] : undefined;
const limit = limitIndex >= 0 ? Number(args[limitIndex + 1]) : 0;
const dryRun = !args.includes("--apply");

if (args.includes("--help") || args.includes("-h")) {
	logger.log(
		[
			"Usage: pnpm visual:migrate-to-kvrocks [--apply] [--model <model-id>] [--limit <n>]",
			"",
			"One-time migration of legacy SigLIP vectors from Typesense into authoritative Kvrocks storage.",
			"Dry-run by default; pass --apply only after reviewing the preview.",
		].join("\n"),
	);
	process.exit(0);
}

if (!Number.isSafeInteger(limit) || limit < 0) {
	throw new Error("--limit must be a non-negative integer");
}

try {
	const result = await migrateLegacyTypesenseVisualsToKvrocks({ modelId, limit, dryRun });
	logger.log("visual_index.migration", {
		"visual_index.result": "succeeded",
		mode: dryRun ? "dry-run" : "apply",
		"visual.model_id": result.model,
		"documents.scanned": result.scanned,
		"records.migrated": result.migrated,
		"records.skipped": result.skipped,
	});
} catch (error) {
	logger.log("visual_index.migration", {
		"visual_index.result": "failed",
		"error.message": error instanceof Error ? error.message : String(error),
	});
	process.exitCode = 1;
} finally {
	await closeThumbKvClient();
}
