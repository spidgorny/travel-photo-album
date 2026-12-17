import { createHash } from "node:crypto";
import type { SearchResultGroup, SearchSection } from "./search-index.ts";
import { SearchIndexUnavailableError } from "./search-index.ts";
import { visualSectionKey } from "./visual-document.ts";
import {
	readStoredVisualRecord,
	readStoredVisualRecords,
	type StoredVisualRecord,
} from "./visual-store.ts";

export { visualDocumentId } from "./visual-document.ts";

type Embedding = { model_id: string; vector: number[] };
type VisualDocument = {
	id: string;
	section_key: string;
	section_name: string;
	folder: string;
	date: string;
	file_path: string;
	group_key: string;
	fingerprint: string;
	embedding: number[];
};

const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const sectionKey = visualSectionKey;
const collectionName = (model: string) => `photo_visual_${hash(model).slice(0, 24)}`;
const serviceUrl = () => (process.env.SIGLIP_URL?.trim() || "http://127.0.0.1:8091").replace(/\/+$/, "");

function typesenseConfig() {
	const key = process.env.TYPESENSE_API_KEY?.trim();
	const host = process.env.TYPESENSE_HOST?.trim();
	const url = process.env.TYPESENSE_URL?.trim() ||
		(host ? `${process.env.TYPESENSE_PROTOCOL?.trim() || "http"}://${host}${process.env.TYPESENSE_PORT?.trim() ? `:${process.env.TYPESENSE_PORT.trim()}` : ""}` : "");
	if (!url || !key) throw new SearchIndexUnavailableError("Configure Typesense before using visual search.");
	return { url: url.replace(/\/+$/, ""), key };
}

async function request(url: string, init?: RequestInit) {
	let response: Response;
	try {
		response = await fetch(url, { ...init, signal: AbortSignal.timeout(120_000), cache: "no-store" });
	} catch (error) {
		throw new SearchIndexUnavailableError(`Visual search service unavailable: ${error instanceof Error ? error.message : String(error)}`);
	}
	if (!response.ok) {
		throw new SearchIndexUnavailableError(`Visual search request failed (${response.status}): ${(await response.text()).slice(0, 300)}`);
	}
	return response;
}

async function typesense(path: string, init?: RequestInit) {
	const { url, key } = typesenseConfig();
	return request(`${url}${path}`, {
		...init,
		headers: { "X-TYPESENSE-API-KEY": key, "Content-Type": "application/json", ...init?.headers },
	});
}

let cachedVisualModel: { url: string; modelId: string; expiresAt: number } | null = null;

export async function getVisualModelId(): Promise<string> {
	const url = serviceUrl();
	if (cachedVisualModel && cachedVisualModel.url === url && cachedVisualModel.expiresAt > Date.now()) {
		return cachedVisualModel.modelId;
	}
	const result = await (await request(`${url}/health`)).json() as { model_id?: unknown };
	if (typeof result.model_id !== "string" || !result.model_id) throw new SearchIndexUnavailableError("Invalid SigLIP model identity");
	cachedVisualModel = { url, modelId: result.model_id, expiresAt: Date.now() + 30_000 };
	return result.model_id;
}

export async function visualEmbedding(kind: "text" | "image", value: string): Promise<Embedding> {
	const response = await request(`${serviceUrl()}/${kind}`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ [kind]: value }),
	});
	const result = await response.json() as Embedding;
	if (typeof result.model_id !== "string" || !result.model_id ||
		!Array.isArray(result.vector) || !result.vector.length ||
		result.vector.some((v) => typeof v !== "number" || !Number.isFinite(v)) ||
		!result.vector.some((v) => v !== 0)) throw new SearchIndexUnavailableError("Invalid SigLIP embedding");
	return result;
}

export async function ensureVisualCollection(model: string, dimensions: number) {
	const name = collectionName(model);
	const { url, key } = typesenseConfig();
	const existing = await fetch(`${url}/collections/${name}`, {
		headers: { "X-TYPESENSE-API-KEY": key },
		signal: AbortSignal.timeout(10_000),
		cache: "no-store",
	});
	if (existing.status === 404) {
		await typesense("/collections", {
			method: "POST",
			body: JSON.stringify({ name, fields: [
				{ name: "section_key", type: "string", facet: true },
				{ name: "section_name", type: "string" },
				{ name: "folder", type: "string" },
				{ name: "date", type: "string" },
				{ name: "file_path", type: "string" },
				{ name: "group_key", type: "string", facet: true },
				{ name: "fingerprint", type: "string" },
				{ name: "embedding", type: "float[]", num_dim: dimensions },
			] }),
		});
	} else if (!existing.ok) {
		throw new SearchIndexUnavailableError(`Cannot inspect visual index (${existing.status})`);
	} else {
		const schema = await existing.json() as { fields?: Array<{ name: string; num_dim?: number }> };
		if (schema.fields?.find((f) => f.name === "embedding")?.num_dim !== dimensions)
			throw new Error("Visual index vector dimension does not match the model");
	}
	return name;
}

export async function getVisualEmbedding(
	model: string,
	id: string,
): Promise<{ fingerprint: string | null; embedding: number[] } | null> {
	const record = await readStoredVisualRecord(model, id);
	if (!record) return null;
	return { fingerprint: record.fingerprint, embedding: record.vector };
}

export async function getVisualFingerprint(model: string, id: string): Promise<string | null> {
	return (await readStoredVisualRecord(model, id))?.fingerprint ?? null;
}

export function toVisualDocument(record: StoredVisualRecord): VisualDocument {
	const folder = record.filePath.includes("/")
		? record.filePath.slice(0, record.filePath.lastIndexOf("/"))
		: "";
	return {
		id: record.id,
		section_key: sectionKey(record.sectionName),
		section_name: record.sectionName,
		folder,
		date: record.date,
		file_path: record.filePath,
		group_key: hash(JSON.stringify([record.sectionName, folder, record.date])),
		fingerprint: record.fingerprint,
		embedding: record.vector,
	};
}

/** Typesense is a disposable search projection; all document fields come from Kvrocks. */
export async function upsertVisualDocument(record: StoredVisualRecord) {
	await ensureVisualCollection(record.modelId, record.dimensions);
	const document = toVisualDocument(record);
	await typesense(`/collections/${collectionName(record.modelId)}/documents?action=upsert`, {
		method: "POST",
		body: JSON.stringify(document),
	});
}

export async function importVisualDocuments(records: StoredVisualRecord[]) {
	if (!records.length) return 0;
	const modelId = records[0].modelId;
	const dimensions = records[0].dimensions;
	if (records.some((record) => record.modelId !== modelId || record.dimensions !== dimensions)) {
		throw new Error("Visual import batch contains mixed model IDs or vector dimensions");
	}
	await ensureVisualCollection(modelId, dimensions);
	const body = records.map((record) => JSON.stringify(toVisualDocument(record))).join("\n");
	const response = await typesense(
		`/collections/${collectionName(modelId)}/documents/import?action=upsert`,
		{ method: "POST", headers: { "Content-Type": "text/plain" }, body },
	);
	const raw = await response.text();
	const failures = raw
		.split("\n")
		.map((line) => line.trim())
		.filter(Boolean)
		.map((line) => JSON.parse(line) as { success?: boolean; error?: string })
		.filter((line) => line.success === false);
	if (failures.length) {
		throw new Error(failures.map((failure) => failure.error || "Unknown import failure").join("; "));
	}
	return records.length;
}

export async function recreateVisualCollection(model: string, dimensions: number) {
	const { url, key } = typesenseConfig();
	const name = collectionName(model);
	const existing = await fetch(`${url}/collections/${name}`, {
		headers: { "X-TYPESENSE-API-KEY": key },
		signal: AbortSignal.timeout(10_000),
		cache: "no-store",
	});
	if (existing.ok) {
		const deleted = await fetch(`${url}/collections/${name}`, {
			method: "DELETE",
			headers: { "X-TYPESENSE-API-KEY": key },
			signal: AbortSignal.timeout(30_000),
			cache: "no-store",
		});
		if (!deleted.ok) {
			throw new SearchIndexUnavailableError(`Cannot replace visual index (${deleted.status})`);
		}
	} else if (existing.status !== 404) {
		throw new SearchIndexUnavailableError(`Cannot inspect visual index (${existing.status})`);
	}
	return ensureVisualCollection(model, dimensions);
}

export interface LegacyTypesenseVisualDocument {
	id: string;
	section_key: string;
	section_name: string;
	folder: string;
	date: string;
	file_path: string;
	group_key: string;
	fingerprint: string;
	embedding: number[];
}

/**
 * One-time recovery/migration reader only. Normal application reads must use
 * Kvrocks; this exports the old Typesense-backed records into Kvrocks once.
 */
export async function* exportLegacyVisualDocuments(
	model: string,
): AsyncGenerator<LegacyTypesenseVisualDocument> {
	const { url, key } = typesenseConfig();
	const response = await fetch(
		`${url}/collections/${collectionName(model)}/documents/export`,
		{
			headers: { "X-TYPESENSE-API-KEY": key },
			signal: AbortSignal.timeout(120_000),
			cache: "no-store",
		},
	);
	if (response.status === 404) return;
	if (!response.ok || !response.body) {
		throw new SearchIndexUnavailableError(
			`Cannot export legacy visual index (${response.status}): ${(await response.text()).slice(0, 300)}`,
		);
	}

	const reader = response.body.getReader();
	const decoder = new TextDecoder();
	let pending = "";
	while (true) {
		const { done, value } = await reader.read();
		pending += decoder.decode(value, { stream: !done });
		let newline = pending.indexOf("\n");
		while (newline >= 0) {
			const line = pending.slice(0, newline).trim();
			pending = pending.slice(newline + 1);
			if (line) {
				const parsed = JSON.parse(line) as LegacyTypesenseVisualDocument;
				if (isLegacyVisualDocument(parsed)) yield parsed;
			}
			newline = pending.indexOf("\n");
		}
		if (done) break;
	}
	const lastLine = pending.trim();
	if (lastLine) {
		const parsed = JSON.parse(lastLine) as LegacyTypesenseVisualDocument;
		if (isLegacyVisualDocument(parsed)) yield parsed;
	}
}

function isLegacyVisualDocument(value: LegacyTypesenseVisualDocument): boolean {
	return Boolean(
		value &&
			typeof value.id === "string" &&
			typeof value.section_name === "string" &&
			typeof value.file_path === "string" &&
			typeof value.date === "string" &&
			typeof value.fingerprint === "string" &&
			Array.isArray(value.embedding) &&
			value.embedding.length > 0 &&
			value.embedding.every((number) => Number.isFinite(number)),
	);
}

export async function searchVisualLibrary(
	sections: SearchSection[], query: string, limit = 30, page = 1,
): Promise<SearchResultGroup[]> {
	if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100 || !Number.isSafeInteger(page) || page < 1)
		throw new RangeError("Invalid visual search page");
	if (!sections.length || !query.trim()) return [];
	const embedding = await visualEmbedding("text", query);
	const result = await (await typesense("/multi_search", {
		method: "POST",
		body: JSON.stringify({ searches: [{
			collection: collectionName(embedding.model_id), q: "*",
			filter_by: `section_key:=[${sections.map((s) => `\`${sectionKey(s.name)}\``).join(",")}]`,
			vector_query: `embedding:([${embedding.vector.join(",")}], k:250)`,
			per_page: 250, exclude_fields: "embedding",
		}] }),
	})).json() as { results?: Array<{ error?: string; hits?: Array<{ document: VisualDocument }> }> };
	const search = result.results?.[0];
	if (!search || search.error) throw new SearchIndexUnavailableError(search?.error || "Invalid visual search response");
	const sectionsByName = new Map(sections.map((section) => [section.name, section]));
	const hits = search.hits ?? [];
	// Typesense supplies vector ranking only. Resolve all searchable metadata from
	// Kvrocks so stale/missing index documents cannot become authoritative.
	const records = await readStoredVisualRecords(
		embedding.model_id,
		hits.map(({ document }) => document.id),
	);
	const groups = new Map<string, SearchResultGroup>();
	for (let index = 0; index < records.length; index += 1) {
		const record = records[index];
		if (!record) continue;
		const section = sectionsByName.get(record.sectionName);
		if (!section || !record.date || !record.filePath) continue;
		const folder = record.filePath.includes("/")
			? record.filePath.slice(0, record.filePath.lastIndexOf("/"))
			: "";
		const groupKey = hash(JSON.stringify([record.sectionName, folder, record.date]));
		const group = groups.get(groupKey);
		if (group) {
			group.matchingFileCount++;
			group.matchingFiles?.push(record.filePath);
			if (group.previewFiles.length < 4) group.previewFiles.push(record.filePath);
		} else {
			groups.set(groupKey, {
				sectionId: section.id, sectionName: section.name, folder,
				date: record.date, count: 1, matchingFileCount: 1, previewFiles: [record.filePath],
				matchingFiles: [record.filePath], locations: [],
			});
		}
	}
	return [...groups.values()].slice((page - 1) * limit, page * limit);
}
