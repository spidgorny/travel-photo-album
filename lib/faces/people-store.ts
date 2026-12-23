import crypto from "node:crypto";
import path from "node:path";
import { getConfig, type ConfigSection } from "../config/config.ts";
import {
	getFaceClusterThreshold,
	getFaceModelName,
} from "../media/face-jobs.ts";
import {
	readStoredFaceDataForFile,
	readStoredFaceDataForFileRaw,
	readStoredMetaForFile,
	writeStoredFaceDataForFile,
} from "../media/file-meta.ts";
import type {
	StoredDirectoryMetaEntry,
	StoredFaceMatch,
	StoredFaceMetadata,
} from "../media/files-types.ts";
import { formatDayKey, getFileDate } from "../media/files.ts";
import { getThumbKvClient, thumbKvPrefix } from "../media/thumb-store.ts";
import { syncSearchEntryFromStoredFile, type SearchResultGroup, type SearchSection } from "../search/search-index.ts";
import { buildFaceCropPath } from "./face-urls.ts";

const UNKNOWN_PREFIX = "face-cluster-";
const PEOPLE_NAMESPACE = `${thumbKvPrefix}:people:v1`;

export interface PersonCover {
	sectionName: string;
	filePath: string;
	faceId: string;
}

export interface StoredPersonRecord {
	id: string;
	name: string;
	known: boolean;
	model?: string;
	aliases: string[];
	cover?: PersonCover;
	createdAt: string;
	updatedAt: string;
}

export interface PersonSummary {
	id: string;
	name: string;
	displayName: string;
	known: boolean;
	photoCount: number;
	coverUrl: string | null;
	aliases: string[];
	updatedAt: string;
}

export interface PersonPhotoGroup extends SearchResultGroup {
	matchingFiles: string[];
}

interface ClusterEntry {
	centroid: number[];
	count: number;
	updatedAt: string;
}

type ClusterIndex = Record<string, ClusterEntry>;

interface PhotoMember {
	sectionName: string;
	filePath: string;
}

let clientProvider: typeof getThumbKvClient = getThumbKvClient;
let clusterCache: {
	model: string;
	map: ClusterIndex;
	dirty: Set<string>;
} | null = null;
let summariesCache: { expiresAt: number; items: PersonSummary[] } | null = null;

export function invalidatePeopleSummariesCache() {
	summariesCache = null;
}

export function setPeopleStoreClientProvider(provider: typeof getThumbKvClient) {
	clientProvider = provider;
	clusterCache = null;
	summariesCache = null;
}

export function resetPeopleMemoryCache() {
	clusterCache = null;
	summariesCache = null;
}

async function getPeopleClient() {
	const client = await clientProvider();
	if (!client) {
		throw new Error("Kvrocks is required for people storage");
	}
	return client as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
}

function recordKey(id: string) {
	return `${PEOPLE_NAMESPACE}:record:${id}`;
}

function photosKey(id: string) {
	return `${PEOPLE_NAMESPACE}:photos:${id}`;
}

function legacyClusterKey(model: string) {
	const hash = crypto.createHash("sha1").update(model).digest("hex");
	return `${PEOPLE_NAMESPACE}:clusters:${hash}`;
}

function clusterHashKey(model: string) {
	const hash = crypto.createHash("sha1").update(model).digest("hex");
	return `${PEOPLE_NAMESPACE}:clusters:v2:${hash}`;
}

const indexKey = `${PEOPLE_NAMESPACE}:index`;

function sha1(value: string) {
	return crypto.createHash("sha1").update(value).digest("hex");
}

function normalizeEmbedding(value: unknown): number[] | null {
	if (!Array.isArray(value)) return null;
	const normalized = value.filter(
		(entry): entry is number => typeof entry === "number" && Number.isFinite(entry),
	);
	if (normalized.length === 0) return null;
	const norm = Math.sqrt(normalized.reduce((sum, entry) => sum + entry * entry, 0));
	if (!norm) return null;
	return normalized.map((entry) => entry / norm);
}

function cosineSimilarity(left: number[], right: number[]) {
	if (!left.length || left.length !== right.length) return -1;
	let sum = 0;
	for (let index = 0; index < left.length; index += 1) {
		sum += left[index] * right[index];
	}
	return sum;
}

function parsePersonRecord(raw: string | null, fallbackId?: string): StoredPersonRecord | null {
	if (!raw) return null;
	try {
		const parsed = JSON.parse(raw) as Partial<StoredPersonRecord>;
		const id = typeof parsed.id === "string" && parsed.id ? parsed.id : fallbackId;
		if (!id) return null;
		const cover =
			parsed.cover &&
			typeof parsed.cover === "object" &&
			typeof parsed.cover.sectionName === "string" &&
			typeof parsed.cover.filePath === "string" &&
			typeof parsed.cover.faceId === "string"
				? {
						sectionName: parsed.cover.sectionName,
						filePath: parsed.cover.filePath,
						faceId: parsed.cover.faceId,
					}
				: undefined;
		return {
			id,
			name: typeof parsed.name === "string" ? parsed.name : "",
			known: parsed.known === true,
			model: typeof parsed.model === "string" && parsed.model ? parsed.model : undefined,
			aliases: Array.isArray(parsed.aliases)
				? parsed.aliases.filter((entry): entry is string => typeof entry === "string")
				: [],
			cover,
			createdAt: typeof parsed.createdAt === "string" ? parsed.createdAt : "",
			updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : "",
		};
	} catch {
		return null;
	}
}

export async function readPersonRecord(id: string): Promise<StoredPersonRecord | null> {
	const client = await getPeopleClient();
	const raw = await client.get(recordKey(id));
	return parsePersonRecord(typeof raw === "string" ? raw : null, id);
}

export async function listPersonRecords(): Promise<StoredPersonRecord[]> {
	const client = await getPeopleClient();
	const ids = ((await client.sMembers(indexKey)) as string[]) ?? [];
	if (!ids.length) return [];
	const values = (await client.mGet(ids.map(recordKey))) as Array<string | null>;
	return values
		.map((raw, index) => parsePersonRecord(raw, ids[index]))
		.filter((record): record is StoredPersonRecord => Boolean(record));
}

async function writePersonRecord(record: StoredPersonRecord) {
	const client = await getPeopleClient();
	await client.set(recordKey(record.id), JSON.stringify(record));
	await client.sAdd(indexKey, record.id);
	summariesCache = null;
}

async function deletePersonRecord(id: string) {
	const client = await getPeopleClient();
	await client.del(recordKey(id));
	await client.sRem(indexKey, id);
	await client.del(photosKey(id));
	summariesCache = null;
}

function parseClusterEntries(raw: unknown): ClusterIndex {
	const map: ClusterIndex = {};
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return map;
	for (const [id, value] of Object.entries(raw as Record<string, Partial<ClusterEntry>>)) {
		const centroid = normalizeEmbedding(value?.centroid);
		if (!centroid) continue;
		map[id] = {
			centroid,
			count: typeof value?.count === "number" ? value.count : 1,
			updatedAt: typeof value?.updatedAt === "string" ? value.updatedAt : "",
		};
	}
	return map;
}

async function writeClusterEntries(
	client: Record<string, (...args: unknown[]) => Promise<unknown>>,
	key: string,
	entries: Array<[string, ClusterEntry]>,
) {
	if (!entries.length) return;
	const chunkSize = 500;
	for (let offset = 0; offset < entries.length; offset += chunkSize) {
		const chunk = entries.slice(offset, offset + chunkSize);
		const multi = (client as unknown as {
			multi?: () => {
				hSet: (key: string, field: string, value: string) => unknown;
				exec: () => Promise<unknown>;
			};
		}).multi;
		if (typeof multi === "function") {
			const tx = multi.call(client);
			for (const [id, entry] of chunk) {
				tx.hSet(key, id, JSON.stringify(entry));
			}
			await tx.exec();
			continue;
		}
		for (const [id, entry] of chunk) {
			await client.hSet(key, id, JSON.stringify(entry));
		}
	}
}

function markClusterDirty(id: string) {
	clusterCache?.dirty.add(id);
}

async function loadClusterIndex(model: string): Promise<ClusterIndex> {
	if (clusterCache?.model === model) return clusterCache.map;
	const client = await getPeopleClient();
	const hashKey = clusterHashKey(model);
	const legacyRaw = await client.get(legacyClusterKey(model));
	if (typeof legacyRaw === "string" && legacyRaw) {
		let migrated: ClusterIndex = {};
		try {
			migrated = parseClusterEntries(JSON.parse(legacyRaw));
		} catch {
			migrated = {};
		}
		if (Object.keys(migrated).length > 0) {
			await writeClusterEntries(client, hashKey, Object.entries(migrated));
			await client.del(legacyClusterKey(model));
			clusterCache = { model, map: migrated, dirty: new Set() };
			return migrated;
		}
	}
	const rawHash = await client.hGetAll(hashKey);
	const hashFields =
		rawHash && typeof rawHash === "object" && !Array.isArray(rawHash)
			? Object.entries(rawHash as Record<string, unknown>)
			: [];
	const map: ClusterIndex = {};
	for (const [id, raw] of hashFields) {
		try {
			const parsed = JSON.parse(
				typeof raw === "string" ? raw : String(raw),
			) as Partial<ClusterEntry>;
			const centroid = normalizeEmbedding(parsed?.centroid);
			if (!centroid) continue;
			map[id] = {
				centroid,
				count: typeof parsed.count === "number" ? parsed.count : 1,
				updatedAt:
					typeof parsed.updatedAt === "string" ? parsed.updatedAt : "",
			};
		} catch {
			// Ignore a malformed cluster entry.
		}
	}
	clusterCache = { model, map, dirty: new Set() };
	return map;
}

export async function flushPeopleClusterIndex() {
	if (!clusterCache || clusterCache.dirty.size === 0) return;
	const client = await getPeopleClient();
	const hashKey = clusterHashKey(clusterCache.model);
	const entries: Array<[string, ClusterEntry]> = [];
	for (const id of clusterCache.dirty) {
		const entry = clusterCache.map[id];
		if (entry) entries.push([id, entry]);
	}
	await writeClusterEntries(client, hashKey, entries);
	clusterCache.dirty.clear();
}

async function removeClusterEntry(id: string, model?: string) {
	const effectiveModel = model || getFaceModelName();
	const client = await getPeopleClient();
	await client.hDel(clusterHashKey(effectiveModel), id);
	if (clusterCache?.model === effectiveModel) {
		delete clusterCache.map[id];
		clusterCache.dirty.delete(id);
	}
}

function encodePhotoMember(sectionName: string, filePath: string) {
	return JSON.stringify({ sectionName, filePath });
}

function parsePhotoMember(raw: string): PhotoMember | null {
	try {
		const parsed = JSON.parse(raw) as Partial<PhotoMember>;
		if (typeof parsed.sectionName === "string" && typeof parsed.filePath === "string") {
			return { sectionName: parsed.sectionName, filePath: parsed.filePath };
		}
	} catch {}
	return null;
}

export async function getPersonPhotoMembers(personId: string): Promise<PhotoMember[]> {
	const client = await getPeopleClient();
	const members = ((await client.sMembers(photosKey(personId))) as string[]) ?? [];
	return members
		.map((member) => parsePhotoMember(member))
		.filter((member): member is PhotoMember => Boolean(member));
}

function selectCover(record: StoredPersonRecord, sectionName: string, filePath: string, face: StoredFaceMatch) {
	if (record.cover) return record.cover;
	return { sectionName, filePath, faceId: face.faceId };
}

export interface IndexFaceMetadataOptions {
	flushClusters?: boolean;
}

/**
 * Assigns unknown faces to clusters, persists face metadata to Kvrocks, and
 * maintains the person registry index. Returns the updated face metadata.
 */
export async function indexFaceMetadataForPeople({
	section,
	filePath,
	faceMetadata,
	options = {},
}: {
	section: ConfigSection;
	filePath: string[];
	faceMetadata: StoredFaceMetadata;
	options?: IndexFaceMetadataOptions;
}): Promise<StoredFaceMetadata> {
	const relativePath = filePath.join("/");
	const model = faceMetadata.model?.trim() || getFaceModelName();
	const threshold = getFaceClusterThreshold();
	const previous = await readStoredFaceDataForFile(section, filePath);
	const faces = (faceMetadata.faces ?? []).map((face) => ({ ...face }));
	const now = new Date().toISOString();
	const newPersonIds = new Set<string>();
	const records = new Map<string, StoredPersonRecord>();
	let clusterMap: ClusterIndex | null = null;

	async function getRecord(id: string) {
		if (records.has(id)) return records.get(id)!;
		const existing = await readPersonRecord(id);
		if (existing) {
			records.set(id, existing);
			return existing;
		}
		const created: StoredPersonRecord = {
			id,
			name: "",
			known: false,
			model,
			aliases: [],
			createdAt: now,
			updatedAt: now,
		};
		records.set(id, created);
		return created;
	}

	for (const face of faces) {
		const personId = typeof face.personId === "string" ? face.personId.trim() : "";
		const isUnknownAssignment = !personId || personId.startsWith(UNKNOWN_PREFIX);
		if (!isUnknownAssignment) {
			const record = await getRecord(personId);
			if (!record.known) {
				record.known = true;
				record.updatedAt = now;
			}
			if (!record.name && typeof face.personName === "string" && face.personName.trim()) {
				record.name = face.personName.trim();
				record.updatedAt = now;
			}
			if (record.name) {
				face.personName = record.name;
			}
			if (!record.cover) {
				record.cover = selectCover(record, section.name, relativePath, face);
				record.updatedAt = now;
			}
			newPersonIds.add(personId);
			continue;
		}

		const embedding = normalizeEmbedding(face.embedding);
		let assignedId = "";
		if (embedding) {
			clusterMap ??= await loadClusterIndex(model);
			let bestId = "";
			let bestScore = -1;
			for (const [clusterId, entry] of Object.entries(clusterMap)) {
				const score = cosineSimilarity(embedding, entry.centroid);
				if (score > bestScore) {
					bestScore = score;
					bestId = clusterId;
				}
			}
			if (bestId && bestScore >= threshold) {
				assignedId = bestId;
				const entry = clusterMap[bestId];
				const total = entry.count + 1;
				entry.centroid = entry.centroid.map(
					(value, index) => (value * entry.count + embedding[index]) / total,
				);
				entry.count = total;
				entry.updatedAt = now;
				markClusterDirty(assignedId);
			} else {
				assignedId = `${UNKNOWN_PREFIX}${sha1(`${model}:${face.faceId}`).slice(0, 12)}`;
				clusterMap[assignedId] = { centroid: embedding, count: 1, updatedAt: now };
				markClusterDirty(assignedId);
			}
		} else {
			assignedId = `${UNKNOWN_PREFIX}${sha1(`${model}:${face.faceId}`).slice(0, 12)}`;
		}

		const record = await getRecord(assignedId);
		record.known = false;
		record.model = model;
		if (!record.cover) {
			record.cover = selectCover(record, section.name, relativePath, face);
		}
		record.updatedAt = now;
		face.personId = assignedId;
		delete face.personName;
		delete face.matchScore;
		newPersonIds.add(assignedId);
	}

	faceMetadata.faces = faces;
	faceMetadata.personNames = [
		...new Set(
			faces
				.map((face) => face.personName)
				.filter((name): name is string => typeof name === "string" && name.trim().length > 0)
				.map((name) => name.trim()),
		),
	].sort();

	await writeStoredFaceDataForFile(section, filePath, faceMetadata);

	const client = await getPeopleClient();
	const previousIds = new Set(
		(previous?.faces ?? [])
			.map((face) => face.personId)
			.filter((id): id is string => typeof id === "string" && id.length > 0),
	);
	const member = encodePhotoMember(section.name, relativePath);
	for (const oldId of previousIds) {
		if (!newPersonIds.has(oldId)) {
			await client.sRem(photosKey(oldId), member);
		}
	}
	for (const personId of newPersonIds) {
		const record = records.get(personId);
		if (record) {
			await writePersonRecord(record);
		}
		await client.sAdd(photosKey(personId), member);
	}
	if (clusterMap && options.flushClusters !== false) {
		await flushPeopleClusterIndex();
	}
	return faceMetadata;
}

function parseMemberPath(member: PhotoMember) {
	return member.filePath.split("/").filter(Boolean);
}

function getConfiguredSections() {
	return getConfig().sections.map((section, index) => ({
		...section,
		id: index,
	}));
}

async function sectionRecordToSearchSection(section: ConfigSection & { id: number }) {
	return {
		...section,
		id: section.id,
		name: section.name,
	} satisfies SearchSection;
}

async function syncPhotoSearchEntry(
	section: ConfigSection & { id: number },
	filePath: string[],
) {
	try {
		await syncSearchEntryFromStoredFile(
			await sectionRecordToSearchSection(section),
			filePath,
		);
	} catch (error) {
		console.warn("people.search_update", {
			"people.result": "failed",
			"section.name": section.name,
			"media.file_path": filePath.join("/"),
			"error.message": error instanceof Error ? error.message : String(error),
		});
	}
}

export async function renamePerson(personId: string, name: string): Promise<PersonSummary> {
	const trimmed = name.trim();
	if (!trimmed) throw new Error("Person name must not be empty");
	const record = await readPersonRecord(personId);
	if (!record) throw new Error(`Person not found: ${personId}`);
	const previousName = record.name;
	record.name = trimmed;
	record.known = true;
	record.updatedAt = new Date().toISOString();
	if (previousName && previousName !== trimmed && !record.aliases.includes(previousName)) {
		record.aliases.push(previousName);
	}
	await writePersonRecord(record);
	await removeClusterEntry(record.id, record.model);

	const sections = getConfiguredSections();
	const sectionsByName = new Map(sections.map((section) => [section.name, section]));
	const members = await getPersonPhotoMembers(personId);
	for (const member of members) {
		const section = sectionsByName.get(member.sectionName);
		if (!section) continue;
		const filePath = parseMemberPath(member);
		const faceMeta = await readStoredFaceDataForFileRaw(section, filePath);
		if (!faceMeta?.faces?.length) continue;
		let changed = false;
		const faces = faceMeta.faces.map((face) => {
			if (face.personId !== personId) return face;
			changed = true;
			return { ...face, personName: trimmed };
		});
		if (!changed) continue;
		faceMeta.faces = faces;
		faceMeta.personNames = [
			...new Set(
				faces
					.map((face) => face.personName)
					.filter((value): value is string => typeof value === "string" && value.trim().length > 0),
			),
		].sort();
		await writeStoredFaceDataForFile(section, filePath, faceMeta);
		await syncPhotoSearchEntry(section, filePath);
	}
	return (await getPersonSummary(personId))!;
}

export async function mergePeople(targetId: string, sourceId: string): Promise<PersonSummary> {
	if (targetId === sourceId) throw new Error("Cannot merge a person into itself");
	const [target, source] = await Promise.all([
		readPersonRecord(targetId),
		readPersonRecord(sourceId),
	]);
	if (!target) throw new Error(`Person not found: ${targetId}`);
	if (!source) throw new Error(`Person not found: ${sourceId}`);
	const targetName = target.name || source.name;
	const now = new Date().toISOString();
	const sections = getConfiguredSections();
	const sectionsByName = new Map(sections.map((section) => [section.name, section]));
	const client = await getPeopleClient();
	const sourceMembers = await getPersonPhotoMembers(sourceId);
	for (const member of sourceMembers) {
		const memberKey = encodePhotoMember(member.sectionName, member.filePath);
		const section = sectionsByName.get(member.sectionName);
		await client.sAdd(photosKey(targetId), memberKey);
		if (!section) continue;
		const filePath = parseMemberPath(member);
		const faceMeta = await readStoredFaceDataForFileRaw(section, filePath);
		if (!faceMeta?.faces?.length) continue;
		let changed = false;
		const faces = faceMeta.faces.map((face) => {
			if (face.personId !== sourceId) return face;
			changed = true;
			return {
				...face,
				personId: targetId,
				...(targetName ? { personName: targetName } : { personName: undefined }),
			};
		});
		if (!changed) continue;
		faceMeta.faces = faces;
		faceMeta.personNames = [
			...new Set(
				faces
					.map((face) => face.personName)
					.filter((value): value is string => typeof value === "string" && value.trim().length > 0),
			),
		].sort();
		await writeStoredFaceDataForFile(section, filePath, faceMeta);
		await syncPhotoSearchEntry(section, filePath);
	}

	target.name = targetName || target.name;
	target.known = target.known || source.known || Boolean(target.name);
	if (source.name && source.name !== target.name && !target.aliases.includes(source.name)) {
		target.aliases.push(source.name);
	}
	target.cover = target.cover ?? source.cover;
	target.updatedAt = now;
	await writePersonRecord(target);
	await deletePersonRecord(sourceId);
	await removeClusterEntry(sourceId, source.model);
	return (await getPersonSummary(targetId))!;
}

export async function mergePeopleMany({
	personIds,
	targetId,
	name,
}: {
	personIds: string[];
	targetId?: string;
	name?: string;
}): Promise<{ person: PersonSummary; mergedIds: string[] }> {
	const ids = [...new Set(personIds.map((id) => id.trim()).filter(Boolean))];
	if (ids.length < 2) {
		throw new Error("Select at least two people to merge");
	}
	const records = await Promise.all(ids.map((id) => readPersonRecord(id)));
	const missingIndex = records.findIndex((record) => !record);
	if (missingIndex >= 0) {
		throw new Error(`Person not found: ${ids[missingIndex]}`);
	}
	let resolvedTargetId = targetId?.trim() || "";
	if (resolvedTargetId) {
		if (!ids.includes(resolvedTargetId)) {
			throw new Error("targetId must be one of the selected people");
		}
	} else {
		const known = records.filter(
			(record): record is StoredPersonRecord =>
				record !== null && record.name.trim().length > 0,
		);
		resolvedTargetId = known[0]?.id ?? ids[0];
	}
	const sourceIds = ids.filter((id) => id !== resolvedTargetId);
	for (const sourceId of sourceIds) {
		await mergePeople(resolvedTargetId, sourceId);
	}
	const trimmedName = typeof name === "string" ? name.trim() : "";
	if (trimmedName) {
		const current = await readPersonRecord(resolvedTargetId);
		if (current && current.name !== trimmedName) {
			await renamePerson(resolvedTargetId, trimmedName);
		}
	}
	const person = await getPersonSummary(resolvedTargetId);
	if (!person) {
		throw new Error(`Person not found: ${resolvedTargetId}`);
	}
	return { person, mergedIds: sourceIds };
}

export async function getPersonSummary(personId: string): Promise<PersonSummary | null> {
	const record = await readPersonRecord(personId);
	if (!record) return null;
	const client = await getPeopleClient();
	const photoCount = Number(await client.sCard(photosKey(personId))) || 0;
	return toPersonSummary(record, photoCount);
}

function toPersonSummary(record: StoredPersonRecord, photoCount: number): PersonSummary {
	const trimmedName = record.name.trim();
	const known = record.known || trimmedName.length > 0;
	const displayName = trimmedName
		? trimmedName
		: record.known
			? record.id
			: "Unknown person";
	return {
		id: record.id,
		name: record.name,
		displayName,
		known,
		photoCount,
		coverUrl: record.cover
			? buildFaceCropPath(
					record.cover.sectionName,
					record.cover.filePath,
					record.cover.faceId,
					192,
				)
			: null,
		aliases: record.aliases,
		updatedAt: record.updatedAt,
	};
}

async function readPhotoCounts(
	client: Record<string, (...args: unknown[]) => Promise<unknown>>,
	ids: string[],
): Promise<Map<string, number>> {
	const counts = new Map<string, number>();
	const chunkSize = 500;
	for (let offset = 0; offset < ids.length; offset += chunkSize) {
		const chunk = ids.slice(offset, offset + chunkSize);
		const multi = (client as unknown as {
			multi?: () => {
				sCard: (key: string) => unknown;
				exec: () => Promise<unknown[]>;
			};
		}).multi;
		if (typeof multi === "function") {
			const tx = multi.call(client);
			for (const id of chunk) {
				tx.sCard(photosKey(id));
			}
			const results = await tx.exec();
			chunk.forEach((id, index) => {
				counts.set(id, Number(results[index]) || 0);
			});
			continue;
		}
		const values = await Promise.all(
			chunk.map(async (id) => Number(await client.sCard(photosKey(id))) || 0),
		);
		chunk.forEach((id, index) => counts.set(id, values[index] ?? 0));
	}
	return counts;
}

async function readPersonRecordsBatched(
	client: Record<string, (...args: unknown[]) => Promise<unknown>>,
	ids: string[],
): Promise<StoredPersonRecord[]> {
	const records: StoredPersonRecord[] = [];
	const chunkSize = 500;
	for (let offset = 0; offset < ids.length; offset += chunkSize) {
		const chunk = ids.slice(offset, offset + chunkSize);
		const values = (await client.mGet(chunk.map(recordKey))) as Array<string | null>;
		values.forEach((raw, index) => {
			const record = parsePersonRecord(
				typeof raw === "string" ? raw : null,
				chunk[index],
			);
			if (record) records.push(record);
		});
	}
	return records;
}

export async function listPeopleSummaries(): Promise<PersonSummary[]> {
	if (summariesCache && summariesCache.expiresAt > Date.now()) {
		return summariesCache.items;
	}
	const client = await getPeopleClient();
	const ids = ((await client.sMembers(indexKey)) as string[]) ?? [];
	if (!ids.length) {
		summariesCache = { expiresAt: Date.now() + 3000, items: [] };
		return [];
	}
	const records = await readPersonRecordsBatched(client, ids);
	const counts = await readPhotoCounts(client, records.map((record) => record.id));
	const items = records
		.map((record) => toPersonSummary(record, counts.get(record.id) ?? 0))
		.filter((person) => person.photoCount > 0)
		.sort(
			(left, right) =>
				Number(right.known) - Number(left.known) ||
				left.displayName.localeCompare(right.displayName) ||
				right.photoCount - left.photoCount,
		);
	summariesCache = { expiresAt: Date.now() + 3000, items };
	return items;
}

export interface PeopleDirectoryPage {
	people: PersonSummary[];
	total: number;
	knownCount: number;
	unknownCount: number;
	page: number;
	pageSize: number;
	pageCount: number;
}

export async function queryPeopleDirectory({
	tab = "all",
	query = "",
	page = 1,
	pageSize = 120,
}: {
	tab?: "all" | "known" | "unknown";
	query?: string;
	page?: number;
	pageSize?: number;
} = {}): Promise<PeopleDirectoryPage> {
	const all = await listPeopleSummaries();
	const knownCount = all.filter((person) => person.known).length;
	const unknownCount = all.length - knownCount;
	const normalizedQuery = query.trim().toLowerCase();
	const filtered = all.filter((person) => {
		if (tab === "known" && !person.known) return false;
		if (tab === "unknown" && person.known) return false;
		if (!normalizedQuery) return true;
		return [person.displayName, person.name, ...person.aliases]
			.join(" ")
			.toLowerCase()
			.includes(normalizedQuery);
	});
	const safePageSize = Math.max(1, Math.min(300, Math.floor(pageSize) || 120));
	const pageCount = Math.max(1, Math.ceil(filtered.length / safePageSize));
	const safePage = Math.max(1, Math.min(pageCount, Math.floor(page) || 1));
	const start = (safePage - 1) * safePageSize;
	return {
		people: filtered.slice(start, start + safePageSize),
		total: filtered.length,
		knownCount,
		unknownCount,
		page: safePage,
		pageSize: safePageSize,
		pageCount,
	};
}

export async function getPersonPhotoGroups(personId: string): Promise<PersonPhotoGroup[]> {
	const members = await getPersonPhotoMembers(personId);
	const sections = getConfiguredSections();
	const sectionsByName = new Map(sections.map((section) => [section.name, section]));
	const groups = new Map<string, PersonPhotoGroup & { filePaths: string[] }>();

	for (const member of members) {
		const section = sectionsByName.get(member.sectionName);
		if (!section) continue;
		const filePath = parseMemberPath(member);
		if (!filePath.length) continue;
		const meta: StoredDirectoryMetaEntry | null = await readStoredMetaForFile(
			section,
			filePath,
		).catch(() => null);
		const fileName = path.posix.basename(member.filePath);
		const inferred = getFileDate(fileName, null);
		const date =
			typeof meta?.date === "string" && meta.date.trim()
				? meta.date.trim()
				: inferred
					? formatDayKey(inferred)
					: "undated";
		const folder = path.posix.dirname(member.filePath);
		const groupKey = `${section.id}:${folder}:${date}`;
		let group = groups.get(groupKey);
		if (!group) {
			group = {
				sectionId: section.id,
				sectionName: section.name,
				folder,
				date,
				count: 0,
				matchingFileCount: 0,
				previewFiles: [],
				matchingFiles: [],
				locations: [],
				filePaths: [],
			};
			groups.set(groupKey, group);
		}
		group.filePaths.push(member.filePath);
		const label = meta?.location?.label || meta?.location?.locality;
		if (label && !group.locations.includes(label)) group.locations.push(label);
	}

	return [...groups.values()]
		.map((group) => {
			const sortedPaths = [...new Set(group.filePaths)].sort();
			return {
				sectionId: group.sectionId,
				sectionName: group.sectionName,
				folder: group.folder,
				date: group.date,
				count: sortedPaths.length,
				matchingFileCount: sortedPaths.length,
				previewFiles: sortedPaths.slice(0, 4),
				matchingFiles: sortedPaths,
				locations: group.locations.slice(0, 3),
			};
		})
		.sort(
			(left, right) =>
				right.date.localeCompare(left.date) ||
				left.sectionName.localeCompare(right.sectionName) ||
				left.folder.localeCompare(right.folder),
		);
}

export async function clearPeopleNamespace() {
	const client = await getPeopleClient();
	const pattern = `${PEOPLE_NAMESPACE}:*`;
	const keys: string[] = [];
	for await (const batch of (client as unknown as {
		scanIterator: (options: { MATCH: string; COUNT: number }) => AsyncIterable<string | string[]>;
	}).scanIterator({ MATCH: pattern, COUNT: 200 })) {
		if (Array.isArray(batch)) keys.push(...batch);
		else if (typeof batch === "string") keys.push(batch);
	}
	for (const key of keys) {
		await client.del(key);
	}
	clusterCache = null;
	summariesCache = null;
}
