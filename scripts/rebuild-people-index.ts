import "../lib/system/load-env.ts";
import { getConfig } from "../lib/config/config.ts";
import {
	listStoredMetaFilePaths,
	readStoredFaceDataForFileRaw,
} from "../lib/media/file-meta.ts";
import { closeThumbKvClient } from "../lib/media/thumb-store.ts";
import {
	clearPeopleNamespace,
	flushPeopleClusterIndex,
	indexFaceMetadataForPeople,
	resetPeopleMemoryCache,
} from "../lib/faces/people-store.ts";
import { Logger } from "../lib/system/logger.ts";

const logger = new Logger("rebuild-people-index");

async function main() {
	const args = process.argv.slice(2);
	if (args.includes("--help") || args.includes("-h")) {
		logger.log(
			[
				"Usage: pnpm faces:rebuild-people",
				"",
				"Rebuilds the Kvrocks people directory and unknown-face clusters from stored face metadata.",
				"Optional: FACE_CLUSTER_THRESHOLD=<0..1> tunes unknown-face clustering (default 0.45).",
			].join("\n"),
		);
		return;
	}

	const sections = getConfig().sections.map((section, index) => ({
		...section,
		id: index,
	}));
	await clearPeopleNamespace();
	resetPeopleMemoryCache();

	let filesScanned = 0;
	let filesIndexed = 0;
	let facesIndexed = 0;
	let errors = 0;

	for (const section of sections) {
		const paths = await listStoredMetaFilePaths(section, {
			includeLegacySearchRegistry: false,
		});
		const uniquePaths = new Map<string, string[]>();
		for (const filePath of paths) {
			const key = filePath.join("/");
			if (key) uniquePaths.set(key, filePath);
		}
		for (const filePath of uniquePaths.values()) {
			filesScanned += 1;
			try {
				const faceMeta = await readStoredFaceDataForFileRaw(section, filePath);
				if (!faceMeta?.faces?.length) continue;
				await indexFaceMetadataForPeople({
					section,
					filePath,
					faceMetadata: faceMeta,
					options: { flushClusters: false },
				});
				filesIndexed += 1;
				facesIndexed += faceMeta.faces.length;
			} catch (error) {
				errors += 1;
				logger.log("people.rebuild.error", {
					"people.result": "failed",
					"section.name": section.name,
					"media.file_path": filePath.join("/"),
					"error.message": error instanceof Error ? error.message : String(error),
				});
			}
		}
		logger.log("people.rebuild.section", {
			"people.result": "succeeded",
			"section.name": section.name,
			"files.scanned": filesScanned,
			"files.indexed": filesIndexed,
		});
	}

	await flushPeopleClusterIndex();
	logger.log("people.rebuild", {
		"people.result": errors ? "completed_with_errors" : "succeeded",
		"section.count": sections.length,
		"files.scanned": filesScanned,
		"files.indexed": filesIndexed,
		"faces.indexed": facesIndexed,
		"errors": errors,
	});
	if (errors) process.exitCode = 1;
}

try {
	await main();
} finally {
	await closeThumbKvClient();
}
