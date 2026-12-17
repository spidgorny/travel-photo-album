import { hashVisualValue, visualDocumentId } from "./visual-document.ts";
import { getThumbKvClient, thumbKvPrefix } from "../media/thumb-store.ts";

const VISUAL_STORE_VERSION = "v1";
const VISUAL_NAMESPACE = `${thumbKvPrefix}:visual:${VISUAL_STORE_VERSION}`;
const DEFAULT_SCAN_COUNT = 250;

export interface StoredVisualRecord {
	id: string;
	modelId: string;
	sectionName: string;
	filePath: string;
	date: string;
	fingerprint: string;
	dimensions: number;
	vector: number[];
	updatedAt: string;
}

interface EncodedVisualRecord extends Omit<StoredVisualRecord, "vector"> {
	vectorF32Base64: string;
}

let clientProvider = getThumbKvClient;

/** Test seam for a small in-memory Redis-compatible fake. */
export function setVisualStoreClientProvider(
	provider: typeof getThumbKvClient,
) {
	clientProvider = provider;
}

export function buildStoredVisualRecordId(sectionName: string, filePath: string) {
	return visualDocumentId(sectionName, filePath);
}

export function getVisualModelStorageKey(modelId: string) {
	return hashVisualValue(modelId);
}

function getRecordKey(modelId: string, id: string) {
	return `${VISUAL_NAMESPACE}:${getVisualModelStorageKey(modelId)}:record:${id}`;
}

function getRegistryKey(modelId: string) {
	return `${VISUAL_NAMESPACE}:${getVisualModelStorageKey(modelId)}:registry`;
}

function encodeRecord(record: StoredVisualRecord): string {
	const vectorBytes = Buffer.allocUnsafe(record.vector.length * 4);
	for (let index = 0; index < record.vector.length; index += 1) {
		vectorBytes.writeFloatLE(record.vector[index], index * 4);
	}
	const encoded: EncodedVisualRecord = {
		id: record.id,
		modelId: record.modelId,
		sectionName: record.sectionName,
		filePath: record.filePath,
		date: record.date,
		fingerprint: record.fingerprint,
		dimensions: record.vector.length,
		updatedAt: record.updatedAt,
		vectorF32Base64: vectorBytes.toString("base64"),
	};
	return JSON.stringify(encoded);
}

function decodeRecord(raw: string | null): StoredVisualRecord | null {
	if (!raw) return null;
	try {
		const encoded = JSON.parse(raw) as Partial<EncodedVisualRecord>;
		if (
			typeof encoded.id !== "string" ||
			typeof encoded.modelId !== "string" ||
			typeof encoded.sectionName !== "string" ||
			typeof encoded.filePath !== "string" ||
			typeof encoded.date !== "string" ||
			typeof encoded.fingerprint !== "string" ||
			typeof encoded.dimensions !== "number" ||
			typeof encoded.vectorF32Base64 !== "string"
		) {
			return null;
		}
		const vectorBytes = Buffer.from(encoded.vectorF32Base64, "base64");
		if (
			!Number.isSafeInteger(encoded.dimensions) ||
			encoded.dimensions <= 0 ||
			vectorBytes.length !== encoded.dimensions * 4
		) {
			return null;
		}
		const vector = Array.from({ length: encoded.dimensions }, (_, index) =>
			vectorBytes.readFloatLE(index * 4),
		);
		if (vector.some((value) => !Number.isFinite(value))) return null;
		return {
			id: encoded.id,
			modelId: encoded.modelId,
			sectionName: encoded.sectionName,
			filePath: encoded.filePath,
			date: encoded.date,
			fingerprint: encoded.fingerprint,
			dimensions: encoded.dimensions,
			vector,
			updatedAt: typeof encoded.updatedAt === "string" ? encoded.updatedAt : "",
		};
	} catch {
		return null;
	}
}

function requireClient<T extends object>(
	client: T | null,
): T {
	if (!client) {
		throw new Error("Kvrocks is required to persist visual embeddings");
	}
	return client;
}

export async function writeStoredVisualRecord(
	input: Omit<StoredVisualRecord, "id" | "dimensions" | "updatedAt"> & {
		id?: string;
		dimensions?: number;
		updatedAt?: string;
	},
): Promise<StoredVisualRecord> {
	const client = requireClient(await clientProvider());
	if (
		!input.vector.length ||
		input.vector.some((value) => !Number.isFinite(value)) ||
		!input.sectionName.trim() ||
		!input.filePath.trim() ||
		!input.modelId.trim()
	) {
		throw new Error("Cannot store an invalid visual embedding record");
	}
	const id = input.id ?? visualDocumentId(input.sectionName, input.filePath);
	const record: StoredVisualRecord = {
		...input,
		id,
		dimensions: input.vector.length,
		updatedAt: input.updatedAt ?? new Date().toISOString(),
	};
	const registryKey = getRegistryKey(record.modelId);
	const recordKey = getRecordKey(record.modelId, record.id);
	const multi = (client as { multi: () => { set: (...args: unknown[]) => unknown; sAdd: (...args: unknown[]) => unknown; exec: () => Promise<unknown> } }).multi();
	multi.set(recordKey, encodeRecord(record));
	multi.sAdd(registryKey, record.id);
	await multi.exec();
	return record;
}

export async function readStoredVisualRecord(
	modelId: string,
	id: string,
): Promise<StoredVisualRecord | null> {
	const client = requireClient(await clientProvider());
	const raw = await (client as { get: (key: string) => Promise<string | null> }).get(
		getRecordKey(modelId, id),
	);
	const record = decodeRecord(raw);
	if (record && record.modelId !== modelId) {
		return null;
	}
	return record;
}

export async function readStoredVisualRecords(
	modelId: string,
	ids: string[],
): Promise<Array<StoredVisualRecord | null>> {
	if (!ids.length) return [];
	const client = requireClient(await clientProvider());
	const keys = ids.map((id) => getRecordKey(modelId, id));
	const values = await (client as { mGet: (keys: string[]) => Promise<Array<string | null>> }).mGet(keys);
	return values.map((value) => {
		const record = decodeRecord(value);
		return record?.modelId === modelId ? record : null;
	});
}

export async function* scanStoredVisualRecords(
	modelId: string,
	{ count = DEFAULT_SCAN_COUNT } = {},
): AsyncGenerator<StoredVisualRecord[]> {
	const client = requireClient(await clientProvider());
	const cursorClient = client as {
		sScan: (
			key: string,
			cursor: number,
			options: { COUNT: number },
		) => Promise<{ cursor: number; members: string[] }>;
		mGet: (keys: string[]) => Promise<Array<string | null>>;
	};
	let cursor = 0;
	do {
		const result = await cursorClient.sScan(getRegistryKey(modelId), cursor, { COUNT: count });
		cursor = Number(result.cursor);
		if (!result.members.length) continue;
		const keys = result.members.map((id) => getRecordKey(modelId, id));
		const values = await cursorClient.mGet(keys);
		const records = values
			.map(decodeRecord)
			.filter((record): record is StoredVisualRecord => Boolean(record && record.modelId === modelId));
		if (records.length) yield records;
	} while (cursor !== 0);
}

export async function countStoredVisualRecords(modelId: string): Promise<number> {
	const client = requireClient(await clientProvider());
	return (client as { sCard: (key: string) => Promise<number> }).sCard(getRegistryKey(modelId));
}

export function encodeStoredVisualRecordForTesting(record: StoredVisualRecord): string {
	return encodeRecord(record);
}

export function decodeStoredVisualRecordForTesting(raw: string): StoredVisualRecord | null {
	return decodeRecord(raw);
}
