import "../lib/system/load-env.ts";
import { getConfig } from "../lib/config/config.ts";
import { getSectionById } from "../lib/api/api-route.ts";
import { readStoredMetaForFile } from "../lib/media/file-meta.ts";
import { boundScanEntries, readScanDirectory } from "../lib/media/scan-path.ts";
import { closeThumbKvClient, getThumbKvClient, isSupportedMediaPath, readStoredSectionThumb } from "../lib/media/thumb-store.ts";
import { getVisualModelId, visualEmbedding } from "../lib/search/visual-search.ts";
import { indexVisualThumbnail, resolveVisualDate } from "../lib/search/visual-indexing.ts";
import type { ConfigSection } from "../lib/config/config.ts";
import { Logger } from "../lib/system/logger.ts";

const logger = new Logger("index-visual");

async function* files(section: ConfigSection, folder: string[] = []): AsyncGenerator<string[]> {
	const entries = boundScanEntries(await readScanDirectory(section, folder), section, folder);
	for (const entry of entries) {
		const path = [...folder, entry.name];
		if (entry.isDirectory()) yield* files(section, path);
		else if (entry.isFile() && isSupportedMediaPath(path)) yield path;
	}
}

async function main() {
	const args = process.argv.slice(2);
	const sectionIndex = args.indexOf("--section");
	const sectionName = args[sectionIndex + 1];
	if (sectionIndex < 0 || !sectionName || sectionName.startsWith("--"))
		throw new Error("Usage: pnpm index:visual --section NAME [--limit N | --all]");
	const limitIndex = args.indexOf("--limit");
	if (args.includes("--all") && limitIndex >= 0) throw new Error("Use --all or --limit, not both");
	const limit = args.includes("--all") ? Infinity : limitIndex >= 0 ? Number(args[limitIndex + 1]) : 200;
	if (limit !== Infinity && (!Number.isSafeInteger(limit) || limit < 1))
		throw new Error("--limit must be a positive integer");
	const section = getSectionById(getConfig().sections, sectionName);
	if (!section?.path) throw new Error("Section or section path not found");
	if (!section.thumbPath) {
		const client = await getThumbKvClient();
		if (!client) throw new Error("Kvrocks is required to read this section's thumbnails");
		await client.ping();
	}
	const model = await getVisualModelId();
	const probe = await visualEmbedding("text", "a photo");
	if (probe.model_id !== model) throw new Error("SigLIP model changed during initialization");
	let processed = 0, indexed = 0, unchanged = 0, missing = 0;
	for await (const filePath of files(section)) {
		if (processed >= limit) break;
		processed++;
		const thumb = await readStoredSectionThumb(section, filePath, undefined, undefined);
		if (!thumb?.buffer?.length) {
			if (!section.thumbPath) {
				const client = await getThumbKvClient();
				if (!client) throw new Error("Kvrocks became unavailable during visual indexing");
				await client.ping();
			}
			missing++;
			console.warn(`No stored thumbnail: ${filePath.join("/")}`);
			continue;
		}
		const relative = filePath.join("/");
		const meta = await readStoredMetaForFile(section, filePath);
		const date = await resolveVisualDate({
			section,
			filePath,
			meta,
			allowFileStat: true,
		});
		const result = await indexVisualThumbnail({
			section,
			filePath,
			date,
			buffer: thumb.buffer,
			force: false,
			model,
		});
		if (result.status === "unchanged") {
			unchanged++;
			continue;
		}
		indexed++;
		logger.log(`Indexed ${relative} (${processed} processed)`);
	}
	logger.log(JSON.stringify({ section: section.name, model, processed, indexed, unchanged, missing }));
}

try {
	await main();
} finally {
	await closeThumbKvClient();
}
