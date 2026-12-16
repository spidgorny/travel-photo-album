import { getConfig, type ConfigSection } from "../config/config";
import { buildFolderListingKey, buildLegacyFolderListingKey, isLegacyFolderListingUnambiguous } from "../media/folder-store";
import {
	getThumbKvClient,
	thumbKvPrefix,
	thumbKvUrl,
} from "../media/thumb-store";
import { getLegacyMetadataDirectoryPattern, getMetadataVersion } from "../media/metadata-dao";
import { listStoredMetaFilePaths, readStoredMetaDirectory } from "../media/file-meta";

export async function getThumbStorageInfo() {
	const config = getConfig();
	const sections = Array.isArray(config?.sections) ? config.sections : [];

	return {
		configuredSections: sections.length,
		kv: await inspectThumbKv(sections),
	};
}

async function inspectThumbKv(sections: ConfigSection[]) {
	const client = await getThumbKvClient();
	if (!client) {
		return {
			configured: Boolean(thumbKvUrl),
			connectionUrl: thumbKvUrl || null,
			prefix: thumbKvPrefix,
			blobEntries: 0,
			thumbnailMetaEntries: 0,
			directoryMetaKeys: 0,
			fileMetadataEntries: 0,
			gpsEntries: 0,
			locationEntries: 0,
			descriptionEntries: 0,
			phashEntries: 0,
			cachedFileEntries: null,
			missingFolderListings: null,
			totalKeys: null,
			usedMemoryBytes: null,
			usedMemoryHuman: null,
		};
	}

	const [
		blobEntries,
		thumbnailMetaEntries,
		directoryMetaStats,
		cachedFiles,
		totalKeys,
		memory,
	] = await Promise.all([
		countKeys(client, `${thumbKvPrefix}:blob:*`),
		countKeys(client, `${thumbKvPrefix}:meta:*`),
		inspectDirectoryMetaEntries(client, sections),
		inspectCachedFileEntries(client, sections),
		getDbSize(client),
		getMemoryInfo(client),
	]);

	return {
		configured: true,
		connectionUrl: thumbKvUrl || null,
		prefix: thumbKvPrefix,
		blobEntries,
		thumbnailMetaEntries,
		directoryMetaKeys: directoryMetaStats.directoryMetaKeys,
		fileMetadataEntries: directoryMetaStats.fileMetadataEntries,
		gpsEntries: directoryMetaStats.gpsEntries,
		locationEntries: directoryMetaStats.locationEntries,
		descriptionEntries: directoryMetaStats.descriptionEntries,
		phashEntries: directoryMetaStats.phashEntries,
		cachedFileEntries: cachedFiles.files,
		missingFolderListings: cachedFiles.missingListings,
		totalKeys,
		usedMemoryBytes: memory.usedMemoryBytes,
		usedMemoryHuman: memory.usedMemoryHuman,
	};
}

interface CachedFolderEntry {
	path: string;
	isDir: boolean;
}

export async function inspectCachedFileEntries(
	client: { mGet: (keys: string[]) => Promise<(string | null)[]> },
	sections: ConfigSection[],
) {
	const pending = sections.map((section) => ({ section, folder: "" }));
	const visited = new Set<string>();
	let files = 0;
	let missingListings = 0;
	let offset = 0;

	while (offset < pending.length) {
		const batch = pending.slice(offset, offset + 100);
		offset += batch.length;
		const keys = batch.map(({ section, folder }) =>
			buildFolderListingKey(section.name, folder),
		);
		const payloads = await client.mGet(keys);
		const legacyKeys = batch.map(({ section, folder }, index) =>
			payloads[index] === null && isLegacyFolderListingUnambiguous(section.name, folder, sections)
				? buildLegacyFolderListingKey(section.name, folder)
				: null,
		);
		const legacyKeyList = legacyKeys.filter((key): key is string => key !== null);
		const legacyPayloads = legacyKeyList.length ? await client.mGet(legacyKeyList) : [];
		let legacyIndex = 0;
		for (let index = 0; index < batch.length; index++) {
			const { section, folder } = batch[index];
			const key = keys[index];
			if (visited.has(key)) continue;
			visited.add(key);
			const raw = legacyKeys[index] === null ? payloads[index] : legacyPayloads[legacyIndex++];
			if (raw === null) {
				missingListings++;
				continue;
			}
			let entries: unknown;
			try {
				entries = JSON.parse(raw);
			} catch (error) {
				if (!(error instanceof SyntaxError)) throw error;
				console.warn("storage.folder_listing", {
					"storage.result": "failed",
					"storage.reason": "invalid_json",
					"section.name": section.name,
					"folder.path": folder,
				});
				missingListings++;
				continue;
			}
			if (
				!Array.isArray(entries) ||
				!entries.every(
					(entry): entry is CachedFolderEntry =>
						typeof entry?.path === "string" &&
						entry.path.length > 0 &&
						!entry.path.includes("/") &&
						!entry.path.includes("\\") &&
						typeof entry.isDir === "boolean",
				)
			) {
				console.warn("storage.folder_listing", {
					"storage.result": "failed",
					"storage.reason": "invalid_shape",
					"section.name": section.name,
					"folder.path": folder,
				});
				missingListings++;
				continue;
			}
			let visible = entries
				.filter((entry) => !entry.path.startsWith("."))
				.sort((a, b) =>
					a.path.localeCompare(b.path, undefined, {
						numeric: true,
						sensitivity: "base",
					}),
				);
			if (!folder && section.from) {
				const start = visible.findIndex((entry) => entry.path === section.from);
				if (start >= 0) visible = visible.slice(start);
			}
			if (!folder && section.till) {
				const end = visible.findIndex((entry) => entry.path === section.till);
				if (end >= 0) visible = visible.slice(0, end + 1);
			}
			for (const entry of visible) {
				if (entry.isDir) {
					pending.push({
						section,
						folder: folder ? `${folder}/${entry.path}` : entry.path,
					});
				} else {
					files++;
				}
			}
		}
	}
	return { files, missingListings };
}

export async function inspectDirectoryMetaEntries(
	client: Awaited<ReturnType<typeof getThumbKvClient>>,
	sections: ConfigSection[],
) {
	const stats = {
		directoryMetaKeys: 0,
		fileMetadataEntries: 0,
		gpsEntries: 0,
		locationEntries: 0,
		descriptionEntries: 0,
		phashEntries: 0,
	};

	if (getMetadataVersion() === "2") {
		stats.directoryMetaKeys = await countKeys(client, getLegacyMetadataDirectoryPattern());
		for (const section of sections) {
			if (section.thumbPath) continue;
			const folders = new Map<string, string[]>();
			for (const filePath of await listStoredMetaFilePaths(section)) {
				const folder = filePath.slice(0, -1);
				folders.set(JSON.stringify(folder), folder);
			}
			for (const folder of folders.values()) {
				const metadata = await readStoredMetaDirectory(section, [...folder, "meta.json"]);
				for (const entry of Object.values(metadata)) accumulateMetadataStats(stats, entry);
			}
		}
		return stats;
	}

	for await (const batch of client.scanIterator({
		MATCH: getLegacyMetadataDirectoryPattern(),
		COUNT: 100,
	})) {
		const keys = normalizeScanBatch(batch);
		if (!keys.length) {
			continue;
		}

		stats.directoryMetaKeys += keys.length;
		const payloads = await client.mGet(keys);
		for (const raw of payloads) {
			if (typeof raw !== "string" || raw.length === 0) {
				continue;
			}

			let parsed: Record<string, unknown>;
			try {
				parsed = JSON.parse(raw) as Record<string, unknown>;
			} catch {
				continue;
			}

			for (const metaEntry of Object.values(parsed)) {
				if (!metaEntry || typeof metaEntry !== "object") {
					continue;
				}

				accumulateMetadataStats(stats, metaEntry);
			}
		}
	}

	function accumulateMetadataStats(
		stats: { fileMetadataEntries: number; gpsEntries: number; locationEntries: number; descriptionEntries: number; phashEntries: number },
		value: unknown,
	) {
		if (!value || typeof value !== "object") return;
		stats.fileMetadataEntries += 1;
		const candidate = value as Record<string, unknown>;
		if (hasGps(candidate.GPS)) stats.gpsEntries += 1;
		if (hasLocation(candidate.location)) stats.locationEntries += 1;
		if (hasNonEmptyString(candidate.description)) stats.descriptionEntries += 1;
		if (hasNonEmptyString(candidate.phash)) stats.phashEntries += 1;
	}

	return stats;
}

async function countKeys(
	client: Awaited<ReturnType<typeof getThumbKvClient>>,
	match: string,
) {
	let count = 0;
	for await (const batch of client.scanIterator({ MATCH: match, COUNT: 200 })) {
		count += normalizeScanBatch(batch).length;
	}
	return count;
}

async function getDbSize(client: Awaited<ReturnType<typeof getThumbKvClient>>) {
	try {
		return await client.dbSize();
	} catch {
		return null;
	}
}

async function getMemoryInfo(
	client: Awaited<ReturnType<typeof getThumbKvClient>>,
) {
	try {
		const raw = await client.info("memory");
		return {
			usedMemoryBytes: parseIntegerInfoValue(raw, "used_memory"),
			usedMemoryHuman: parseStringInfoValue(raw, "used_memory_human"),
		};
	} catch {
		return {
			usedMemoryBytes: null,
			usedMemoryHuman: null,
		};
	}
}

function parseIntegerInfoValue(raw: string, key: string) {
	const value = parseStringInfoValue(raw, key);
	if (!value) {
		return null;
	}
	const parsed = Number(value);
	return Number.isFinite(parsed) ? parsed : null;
}

function parseStringInfoValue(raw: string, key: string) {
	const prefix = `${key}:`;
	for (const line of raw.split(/\r?\n/)) {
		if (line.startsWith(prefix)) {
			return line.slice(prefix.length).trim() || null;
		}
	}
	return null;
}

function normalizeScanBatch(batch: unknown) {
	if (Array.isArray(batch)) {
		return batch.filter((value): value is string => typeof value === "string");
	}
	return typeof batch === "string" ? [batch] : [];
}

function hasGps(value: unknown) {
	if (!value || typeof value !== "object") {
		return false;
	}
	const candidate = value as Record<string, unknown>;
	return (
		Number.isFinite(candidate.latitude as number) &&
		Number.isFinite(candidate.longitude as number)
	);
}

function hasLocation(value: unknown) {
	if (!value || typeof value !== "object") {
		return false;
	}
	const candidate = value as Record<string, unknown>;
	return (
		hasNonEmptyString(candidate.label) || hasNonEmptyString(candidate.locality)
	);
}

function hasNonEmptyString(value: unknown) {
	return typeof value === "string" && value.trim().length > 0;
}
