import "../lib/system/load-env.ts";
import { closeThumbKvClient } from "../lib/media/thumb-store.ts";
import { rebuildVisualTypesenseFromKvrocks } from "../lib/search/visual-indexing.ts";
import { Logger } from "../lib/system/logger.ts";

const logger = new Logger("rebuild-visual-index");
const modelIndex = process.argv.indexOf("--model");
const model = modelIndex >= 0 ? process.argv[modelIndex + 1] : undefined;

if (process.argv.includes("--help") || process.argv.includes("-h")) {
	logger.log(
		"Usage: pnpm visual:rebuild [--model <model-id>]\nRecreates the disposable Typesense visual index from authoritative Kvrocks visual records.",
	);
	process.exit(0);
}

try {
	const result = await rebuildVisualTypesenseFromKvrocks(model);
	logger.log("visual_index.rebuilt", {
		"visual_index.result": "succeeded",
		"visual.model_id": result.model,
		"visual.records": result.records,
	});
} catch (error) {
	logger.log("visual_index.rebuilt", {
		"visual_index.result": "failed",
		"error.message": error instanceof Error ? error.message : String(error),
	});
	process.exitCode = 1;
} finally {
	await closeThumbKvClient();
}
