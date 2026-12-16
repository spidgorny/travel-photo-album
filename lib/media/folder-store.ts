import { getConfig, type ConfigSection } from "../config/config.ts";
import { getThumbKvClient, thumbKvPrefix } from "../media/thumb-store.ts";

interface StoredFolderEntry {
	path: string; // filename (basename)
	isDir: boolean;
	ctime: string | null; // ISO-8601 or null
	mtime?: string | null;
}

export function buildFolderListingKey(
	sectionName: string,
	folderRelPath: string,
): string {
	const identity = Buffer.from(JSON.stringify([sectionName, folderRelPath])).toString("base64url");
	return `${thumbKvPrefix}:folder-listing:v2:${identity}`;
}

export function buildLegacyFolderListingKey(
	sectionName: string,
	folderRelPath: string,
): string {
	const pathSuffix = folderRelPath ? `:${folderRelPath}` : "";
	return `${thumbKvPrefix}:folder-listing:v1:${sectionName}${pathSuffix}`;
}

export function isLegacyFolderListingUnambiguous(
	sectionName: string,
	folderRelPath: string,
	sections: ConfigSection[],
) {
	const legacyIdentity = `${sectionName}${folderRelPath ? `:${folderRelPath}` : ""}`;
	return !sections.some((other) =>
		other.name !== sectionName &&
		(legacyIdentity === other.name || legacyIdentity.startsWith(`${other.name}:`)),
	);
}

export async function storeFolderListing(
	section: ConfigSection,
	folderPath: string[],
	entries: ReadonlyArray<{
		name: string;
		isDirectory(): boolean;
		ctime?: Date | null;
		mtime?: Date | null;
	}>,
	options: { strict?: boolean } = {},
): Promise<void> {
	if (!section.name) return;
	const client = await getThumbKvClient();
	if (!client) {
		if (options.strict) throw new Error("Folder listing store is unavailable");
		return;
	}

	const relPath = folderPath.join("/");
	const key = buildFolderListingKey(section.name, relPath);
	const stored: StoredFolderEntry[] = entries.map((entry) => ({
		path: entry.name,
		isDir: entry.isDirectory(),
		ctime: entry.ctime?.toISOString() ?? null,
		mtime: entry.mtime?.toISOString() ?? null,
	}));

	try {
		await client.set(key, JSON.stringify(stored));
	} catch (err: unknown) {
		if (options.strict) throw err;
		const msg = err instanceof Error ? err.message : String(err);
		console.warn("folder_listing.store", {
			"folder_listing.result": "failed",
			"error.message": msg,
		});
	}
}

export async function readStoredFolderListing(
	section: ConfigSection,
	folderPath: string[],
): Promise<Array<{
	path: string;
	isDir: boolean;
	stats: { ctime: Date | null; mtime: Date | null };
}> | null> {
	if (!section.name) return null;
	const client = await getThumbKvClient();
	if (!client) return null;

	const relPath = folderPath.join("/");
	const key = buildFolderListingKey(section.name, relPath);

	try {
		let raw = await client.get(key);
		if (!raw) {
			const legacy = await client.get(buildLegacyFolderListingKey(section.name, relPath));
			if (legacy && isLegacyFolderListingUnambiguous(section.name, relPath, getConfig().sections)) raw = legacy;
		}
		if (!raw) return null;
		const stored = JSON.parse(raw) as StoredFolderEntry[];
		return stored.map((entry) => ({
			path: entry.path,
			isDir: entry.isDir,
			stats: {
				ctime: entry.ctime ? new Date(entry.ctime) : null,
				mtime: entry.mtime ? new Date(entry.mtime) : null,
			},
		}));
	} catch (err: unknown) {
		const msg = err instanceof Error ? err.message : String(err);
		console.warn("folder_listing.read", {
			"folder_listing.result": "failed",
			"error.message": msg,
		});
		return null;
	}
}
