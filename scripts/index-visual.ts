import "../lib/system/load-env.ts";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import { getConfig } from "../lib/config/config.ts";
import { getSectionById } from "../lib/api/api-route.ts";
import { readStoredMetaForFile, getStoredMetaDate } from "../lib/media/file-meta.ts";
import { joinContainedSectionPath } from "../lib/media/files.ts";
import { boundScanEntries, readScanDirectory } from "../lib/media/scan-path.ts";
import { closeThumbKvClient, getThumbKvClient, isSupportedMediaPath, readStoredSectionThumb } from "../lib/media/thumb-store.ts";
import { ensureVisualCollection, getVisualFingerprint, getVisualModelId, upsertVisualDocument, visualDocumentId, visualEmbedding } from "../lib/search/visual-search.ts";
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
		throw new Error("Usage: yarn index:visual --section NAME [--limit N | --all]");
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
	let collectionReady = false;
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
		const fullPath = joinContainedSectionPath(section.path, filePath);
		const storedDate = getStoredMetaDate(fullPath, meta);
		const date = storedDate || (await fs.stat(fullPath)).mtime.toISOString().slice(0, 10);
		const fingerprint = createHash("sha256").update(model).update(date).update(thumb.buffer).digest("hex");
		if (!collectionReady) {
			await ensureVisualCollection(model, probe.vector.length);
			collectionReady = true;
		}
		if (await getVisualFingerprint(model, visualDocumentId(section.name, relative)) === fingerprint) {
			unchanged++;
			continue;
		}
		const embedding = await visualEmbedding("image", thumb.buffer.toString("base64"));
		if (embedding.model_id !== model || embedding.vector.length !== probe.vector.length)
			throw new Error("SigLIP image and text embeddings do not match");
		await upsertVisualDocument(model, section.name, relative, date, fingerprint, embedding.vector);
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
