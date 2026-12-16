import crypto from "node:crypto";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { ConfigSection } from "../config/config.ts";
import type { StoredDirectoryMetaEntry } from "./files-types.ts";
import { compareAndSetMetaBlobs } from "./meta-cas.ts";
import { getThumbKvClient, thumbKvPrefix } from "./thumb-store.ts";

export type DirectoryMetadata = Record<string, StoredDirectoryMetaEntry>;

const v2Prefix = `${thumbKvPrefix}:file-meta:v2`;

export function getMetadataVersion(): "1" | "2" {
	const version = process.env.KV_METADATA_VERSION?.trim() || "2";
	if (version !== "1" && version !== "2") {
		throw new Error("KV_METADATA_VERSION must be 1 or 2");
	}
	return version;
}

function hash(value: unknown): string {
	return crypto.createHash("sha1").update(JSON.stringify(value)).digest("hex");
}

function directoryPath(filePath: string[]): string {
	return path.posix.dirname(filePath.join("/"));
}

export function getSectionKeyAliases(section: ConfigSection): string[] {
	const aliases = new Set<string>();
	const hostRoot = process.env.MEDIA_ROOT_HOST_PATH?.trim() || "/Volumes/photo";
	const containerRoot =
		process.env.MEDIA_ROOT_CONTAINER_PATH?.trim() || "/media/nas/photo";
	for (const candidate of [
		section.path,
		section.dockerPath,
		section.macPath,
		section.linuxPath,
		section.winPath,
		section.pathWindows,
		section.name,
	]) {
		if (typeof candidate !== "string" || !candidate.trim()) continue;
		const normalized = candidate.trim();
		aliases.add(normalized);
		for (const [from, to] of [
			[hostRoot, containerRoot],
			[containerRoot, hostRoot],
		]) {
			if (normalized === from) aliases.add(to);
			else if (normalized.startsWith(`${from}/`))
				aliases.add(`${to}${normalized.slice(from.length)}`);
		}
	}
	return aliases.size ? [...aliases] : ["section"];
}

export function getLegacyMetadataDirectoryKeys(
	section: ConfigSection,
	filePath: string[],
): string[] {
	const directory = directoryPath(filePath);
	return getSectionKeyAliases(section).map(
		(sectionKey) =>
			`${thumbKvPrefix}:directory-meta:${hash({ sectionKey, directoryPath: directory })}`,
	);
}

export function getV2MetadataFileKey(
	section: ConfigSection,
	filePath: string[],
): string {
	return `${v2Prefix}:file:${hash({ section: section.name, path: filePath.join("/") })}`;
}

export function getV2MetadataDirectoryKey(
	section: ConfigSection,
	filePath: string[],
): string {
	return `${v2Prefix}:directory:${hash({ section: section.name, path: directoryPath(filePath) })}`;
}

function getV2MigrationMarkerKey(
	section: ConfigSection,
	filePath: string[],
): string {
	return `${v2Prefix}:migrated:${hash({ section: section.name, path: directoryPath(filePath) })}`;
}

export function getV2MetadataRegistryKey(section: ConfigSection): string {
	return `${v2Prefix}:section:${hash(section.name)}`;
}

export function getV2MetadataFilePattern(): string {
	return `${v2Prefix}:file:*`;
}

export function getLegacyMetadataDirectoryPattern(): string {
	return `${thumbKvPrefix}:directory-meta:*`;
}

function parseEntry(raw: string): StoredDirectoryMetaEntry {
	const value: unknown = JSON.parse(raw);
	if (!value || typeof value !== "object" || Array.isArray(value)) {
		throw new Error("Invalid v2 metadata entry");
	}
	return value as StoredDirectoryMetaEntry;
}

function parseDirectory(raw: string): DirectoryMetadata {
	const value: unknown = JSON.parse(raw);
	if (!value || typeof value !== "object" || Array.isArray(value)) {
		throw new Error("Invalid legacy metadata directory");
	}
	return value as DirectoryMetadata;
}

async function clientOrThrow() {
	const client = await getThumbKvClient();
	if (!client) throw new Error("Kvrocks is required to access metadata");
	return client;
}

export async function readLegacyMetadataDirectory(
	section: ConfigSection,
	filePath: string[],
): Promise<DirectoryMetadata> {
	const client = await getThumbKvClient();
	if (!client) return {};
	const rawEntries: (string | null)[] = await client.mGet(
		getLegacyMetadataDirectoryKeys(section, filePath),
	);
	const merged: DirectoryMetadata = Object.create(null);
	for (const raw of rawEntries.reverse()) {
		if (raw !== null) Object.assign(merged, parseDirectory(raw));
	}
	return merged;
}

export async function readKvMetadataFile(
	section: ConfigSection,
	filePath: string[],
): Promise<StoredDirectoryMetaEntry | null> {
	const client = await getThumbKvClient();
	if (!client) return null;
	if (getMetadataVersion() === "1") {
		return (
			(await readLegacyMetadataDirectory(section, filePath))[
				filePath.at(-1) ?? ""
			] ?? null
		);
	}
	const [raw, migrated]: [string | null, string | null] = await Promise.all([
		client.get(getV2MetadataFileKey(section, filePath)),
		client.get(getV2MigrationMarkerKey(section, filePath)),
	]);
	if (raw !== null) return parseEntry(raw);
	if (migrated !== null) return null;
	return (
		(await readLegacyMetadataDirectory(section, filePath))[
			filePath.at(-1) ?? ""
		] ?? null
	);
}

export async function readKvMetadataDirectory(
	section: ConfigSection,
	filePath: string[],
): Promise<DirectoryMetadata> {
	const client = await getThumbKvClient();
	if (!client) return {};
	if (getMetadataVersion() === "1")
		return readLegacyMetadataDirectory(section, filePath);
	const [migrated, names]: [string | null, string[]] = await Promise.all([
		client.get(getV2MigrationMarkerKey(section, filePath)),
		client.sMembers(getV2MetadataDirectoryKey(section, filePath)),
	]);
	const legacy: DirectoryMetadata =
		migrated === null
			? await readLegacyMetadataDirectory(section, filePath)
			: Object.create(null);
	const folder = filePath.slice(0, -1);
	for (let offset = 0; offset < names.length; offset += 256) {
		const batch = names.slice(offset, offset + 256);
		const values: (string | null)[] = await client.mGet(
			batch.map((name) => getV2MetadataFileKey(section, [...folder, name])),
		);
		for (const [index, raw] of values.entries()) {
			if (raw === null)
				throw new Error(
					"Metadata directory index references a missing v2 entry",
				);
			legacy[batch[index]] = parseEntry(raw);
		}
	}
	return legacy;
}

const writeScript = `
local fileKind = redis.call("TYPE", KEYS[1]).ok
if fileKind ~= "none" and fileKind ~= "string" then
	return redis.error_reply("Metadata file has an invalid type")
end
local current = redis.call("GET", KEYS[1])
if (ARGV[4] == "0" and current) or (ARGV[4] == "1" and current ~= ARGV[5]) then
	return 0
end
for i = 4, #KEYS do
	local actual = redis.call("GET", KEYS[i])
	local present = ARGV[6 + (i - 4) * 2]
	local expected = ARGV[7 + (i - 4) * 2]
	if (present == "0" and actual) or (present == "1" and actual ~= expected) then
		return 0
	end
end
for i = 2, 3 do
	local kind = redis.call("TYPE", KEYS[i]).ok
	if kind ~= "none" and kind ~= "set" then
		return redis.error_reply("Metadata index has an invalid type")
	end
end
redis.call("SET", KEYS[1], ARGV[1])
redis.call("SADD", KEYS[2], ARGV[2])
redis.call("SADD", KEYS[3], ARGV[3])
return 1
`;

export async function writeKvMetadataFile(
	section: ConfigSection,
	filePath: string[],
	entry: StoredDirectoryMetaEntry,
): Promise<string> {
	return (await updateKvMetadataFile(section, filePath, () => entry)).key;
}

export async function updateKvMetadataFile(
	section: ConfigSection,
	filePath: string[],
	update: (current: StoredDirectoryMetaEntry | null) => StoredDirectoryMetaEntry,
): Promise<{ key: string; entry: StoredDirectoryMetaEntry }> {
	const client = await clientOrThrow();
	const name = filePath.at(-1);
	if (!name) throw new Error("Metadata file path is empty");
	if (getMetadataVersion() === "1") {
		const keys = getLegacyMetadataDirectoryKeys(section, filePath);
		for (let attempt = 0; attempt < 100; attempt++) {
			const previous: (string | null)[] = await client.mGet(keys);
			const metadata: DirectoryMetadata = Object.create(null);
			for (const raw of [...previous].reverse()) {
				if (raw !== null) Object.assign(metadata, parseDirectory(raw));
			}
			const entry = update(metadata[name] ?? null);
			metadata[name] = entry;
			if (
				await compareAndSetMetaBlobs(
					client,
					keys,
					previous,
					JSON.stringify(metadata),
				)
			) {
				return { key: keys[0], entry };
			}
		}
		throw new Error("Metadata update conflicted repeatedly; retry the job");
	}
	const key = getV2MetadataFileKey(section, filePath);
	for (let attempt = 0; attempt < 100; attempt++) {
		const previous: string | null = await client.get(key);
		const fallbackKeys = previous === null
			? [getV2MigrationMarkerKey(section, filePath), ...getLegacyMetadataDirectoryKeys(section, filePath)]
			: [];
		const fallback: (string | null)[] = fallbackKeys.length ? await client.mGet(fallbackKeys) : [];
		let current: StoredDirectoryMetaEntry | null = previous === null ? null : parseEntry(previous);
		if (previous === null && fallback[0] === null) {
			const metadata: DirectoryMetadata = Object.create(null);
			for (const raw of fallback.slice(1).reverse()) {
				if (raw !== null) Object.assign(metadata, parseDirectory(raw));
			}
			current = metadata[name] ?? null;
		}
		const entry = update(current);
		const result = await client.eval(writeScript, {
			keys: [
				key,
				getV2MetadataDirectoryKey(section, filePath),
				getV2MetadataRegistryKey(section),
				...fallbackKeys,
			],
			arguments: [
				JSON.stringify(entry), name, filePath.join("/"),
				previous === null ? "0" : "1", previous ?? "",
				...fallback.flatMap((raw) => raw === null ? ["0", ""] : ["1", raw]),
			],
		});
		if (Number(result) === 1) return { key, entry };
	}
	throw new Error("Metadata update conflicted repeatedly; retry the job");
}

export async function listV2MetadataFilePaths(
	section: ConfigSection,
): Promise<string[]> {
	const client = await getThumbKvClient();
	return client ? client.sMembers(getV2MetadataRegistryKey(section)) : [];
}

export async function* scanV2MetadataEntries() {
	const client = await clientOrThrow();
	for await (const batch of client.scanIterator({
		MATCH: getV2MetadataFilePattern(),
		COUNT: 200,
	})) {
		const keys: string[] = Array.isArray(batch) ? batch : [batch];
		if (!keys.length) continue;
		const values: (string | null)[] = await client.mGet(keys);
		for (const [index, raw] of values.entries()) {
			if (raw !== null) yield { key: keys[index], raw, entry: parseEntry(raw) };
		}
	}
}

export async function replaceV2MetadataIfUnchanged(
	key: string,
	expected: string,
	entry: StoredDirectoryMetaEntry,
): Promise<boolean> {
	if (!key.startsWith(`${v2Prefix}:file:`))
		throw new Error("Not a v2 metadata file key");
	return compareAndSetMetaBlobs(
		await clientOrThrow(),
		[key],
		[expected],
		JSON.stringify(entry),
	);
}

const migrationScript = `
local legacyCount = tonumber(ARGV[1])
for i = 1, legacyCount do
	local raw = redis.call("GET", KEYS[i])
	local expected = ARGV[1 + i]
	if (not raw and expected ~= "-") or (raw and redis.sha1hex(raw) ~= expected) then
		return -1
	end
end
for i = legacyCount + 3, #KEYS do
	local arg = 2 + legacyCount + (i - legacyCount - 3) * 4
	local raw = redis.call("GET", KEYS[i])
	local expected = ARGV[arg + 3]
	if (not raw and expected ~= "-") or (raw and redis.sha1hex(raw) ~= expected) then
		return -2
	end
end
for i = legacyCount + 1, legacyCount + 2 do
	local kind = redis.call("TYPE", KEYS[i]).ok
	if kind ~= "none" and kind ~= "set" then
		return redis.error_reply("Metadata index has an invalid type")
	end
end
local created = 0
for i = legacyCount + 3, #KEYS do
	local arg = 2 + legacyCount + (i - legacyCount - 3) * 4
	if redis.call("SET", KEYS[i], ARGV[arg], "NX") then
		created = created + 1
	end
	redis.call("SADD", KEYS[legacyCount + 1], ARGV[arg + 1])
	redis.call("SADD", KEYS[legacyCount + 2], ARGV[arg + 2])
end
return created
`;

const markMigratedScript = `
for i = 1, #KEYS - 1 do
	local raw = redis.call("GET", KEYS[i])
	if (not raw and ARGV[i] ~= "-") or (raw and redis.sha1hex(raw) ~= ARGV[i]) then
		return 0
	end
end
redis.call("SET", KEYS[#KEYS], ARGV[#KEYS])
return 1
`;

export async function migrateLegacyMetadataDirectory(
	section: ConfigSection,
	filePath: string[],
	apply: boolean,
) {
	const client = await clientOrThrow();
	const legacyKeys = getLegacyMetadataDirectoryKeys(section, filePath);
	const rawEntries: (string | null)[] = await client.mGet(legacyKeys);
	const legacyHashes = rawEntries.map((raw) =>
		raw === null ? "-" : crypto.createHash("sha1").update(raw).digest("hex"),
	);
	const markerValue = JSON.stringify(
		legacyKeys
			.map((key, index) => [key, legacyHashes[index]])
			.sort(([a], [b]) => a.localeCompare(b)),
	);
	const existingMarker: string | null = await client.get(
		getV2MigrationMarkerKey(section, filePath),
	);
	if (existingMarker !== null && existingMarker !== markerValue) {
		throw new Error(
			"Legacy metadata changed after migration; reconcile it before continuing",
		);
	}
	const entries: DirectoryMetadata = Object.create(null);
	for (const raw of rawEntries) {
		if (raw === null) continue;
		for (const [name, entry] of Object.entries(parseDirectory(raw))) {
			if (
				!name ||
				name === "." ||
				name === ".." ||
				name.includes("/") ||
				name.includes("\\") ||
				name.includes("\0")
			) {
				throw new Error("Legacy metadata contains an invalid filename");
			}
			if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
				throw new Error("Legacy metadata contains an invalid file entry");
			}
			if (
				Object.hasOwn(entries, name) &&
				!isDeepStrictEqual(entries[name], entry)
			) {
				throw new Error(
					"Legacy metadata aliases contain conflicting file entries",
				);
			}
			entries[name] = entry;
		}
	}
	const folder = filePath.slice(0, -1);
	const names = Object.keys(entries);
	let created = 0;
	let existing = 0;
	for (let offset = 0; offset < names.length; offset += 100) {
		const batch = names.slice(offset, offset + 100);
		const keys = batch.map((name) =>
			getV2MetadataFileKey(section, [...folder, name]),
		);
		const current: (string | null)[] = await client.mGet(keys);
		for (const [index, raw] of current.entries()) {
			if (raw === null) {
				if (existingMarker !== null)
					throw new Error("Migrated v2 metadata is missing");
			} else {
				const value = parseEntry(raw);
				if (
					existingMarker === null &&
					!isDeepStrictEqual(value, entries[batch[index]])
				) {
					throw new Error(
						"Existing v2 metadata conflicts with legacy data; reconcile it before migrating",
					);
				}
			}
		}
		if (!apply) {
			created += current.filter((value) => value === null).length;
			existing += current.filter((value) => value !== null).length;
			continue;
		}
		const result = Number(
			await client.eval(migrationScript, {
				keys: [
					...legacyKeys,
					getV2MetadataDirectoryKey(section, filePath),
					getV2MetadataRegistryKey(section),
					...keys,
				],
				arguments: [
					String(legacyKeys.length),
					...legacyHashes,
					...batch.flatMap((name, index) => [
						JSON.stringify(entries[name]),
						name,
						[...folder, name].join("/"),
						current[index] === null
							? "-"
							: crypto.createHash("sha1").update(current[index]!).digest("hex"),
					]),
				],
			}),
		);
		if (result < 0)
			throw new Error("Metadata changed during migration; rerun it");
		created += result;
		existing += batch.length - result;
	}
	if (apply && rawEntries.some((raw) => raw !== null)) {
		const marked = Number(
			await client.eval(markMigratedScript, {
				keys: [...legacyKeys, getV2MigrationMarkerKey(section, filePath)],
				arguments: [...legacyHashes, markerValue],
			}),
		);
		if (!marked)
			throw new Error("Legacy metadata changed during migration; rerun it");
	}
	return {
		legacyKeys: legacyKeys.filter((_key, index) => rawEntries[index] !== null),
		files: names.length,
		created,
		existing,
	};
}

export async function listLegacyMetadataKeys(): Promise<string[]> {
	const client = await clientOrThrow();
	const keys: string[] = [];
	for await (const batch of client.scanIterator({
		MATCH: getLegacyMetadataDirectoryPattern(),
		COUNT: 200,
	})) {
		keys.push(...(Array.isArray(batch) ? batch : [batch]));
	}
	return keys;
}
