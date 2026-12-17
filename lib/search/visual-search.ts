import { createHash } from "node:crypto";
import type { SearchResultGroup, SearchSection } from "./search-index.ts";
import { SearchIndexUnavailableError } from "./search-index.ts";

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
export const visualDocumentId = (section: string, filePath: string) =>
	hash(JSON.stringify([section, filePath]));
const sectionKey = (name: string) => hash(name);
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

export async function getVisualModelId(): Promise<string> {
	const result = await (await request(`${serviceUrl()}/health`)).json() as { model_id?: unknown };
	if (typeof result.model_id !== "string" || !result.model_id) throw new SearchIndexUnavailableError("Invalid SigLIP model identity");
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
	const { url, key } = typesenseConfig();
	const response = await fetch(`${url}/collections/${collectionName(model)}/documents/${id}`, {
		headers: { "X-TYPESENSE-API-KEY": key },
		signal: AbortSignal.timeout(10_000),
		cache: "no-store",
	});
	if (response.status === 404) return null;
	if (!response.ok) throw new Error(`Cannot read visual index (${response.status})`);
	const result = (await response.json()) as { fingerprint?: string; embedding?: unknown };
	if (
		!Array.isArray(result.embedding) ||
		!result.embedding.length ||
		result.embedding.some((v) => typeof v !== "number" || !Number.isFinite(v))
	) {
		return null;
	}
	return {
		fingerprint: result.fingerprint ?? null,
		embedding: result.embedding as number[],
	};
}

export async function getVisualFingerprint(model: string, id: string): Promise<string | null> {
	const { url, key } = typesenseConfig();
	const response = await fetch(`${url}/collections/${collectionName(model)}/documents/${id}`, {
		headers: { "X-TYPESENSE-API-KEY": key }, signal: AbortSignal.timeout(10_000), cache: "no-store",
	});
	if (response.status === 404) return null;
	if (!response.ok) throw new Error(`Cannot read visual index (${response.status})`);
	const result = await response.json() as { fingerprint?: string };
	return result.fingerprint ?? null;
}

export async function upsertVisualDocument(
	model: string,
	section: string,
	filePath: string,
	date: string,
	fingerprint: string,
	embedding: number[],
) {
	const folder = filePath.includes("/") ? filePath.slice(0, filePath.lastIndexOf("/")) : "";
	const document: VisualDocument = {
		id: visualDocumentId(section, filePath), section_key: sectionKey(section), section_name: section,
		folder, date, file_path: filePath,
		group_key: hash(JSON.stringify([section, folder, date])), fingerprint, embedding,
	};
	await typesense(`/collections/${collectionName(model)}/documents?action=upsert`, {
		method: "POST", body: JSON.stringify(document),
	});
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
	const groups = new Map<string, SearchResultGroup>();
	for (const { document: doc } of search.hits ?? []) {
		const section = sectionsByName.get(doc.section_name);
		if (!section || !doc.group_key || !doc.file_path || !doc.date) continue;
		const group = groups.get(doc.group_key);
		if (group) {
			group.matchingFileCount++;
			group.matchingFiles?.push(doc.file_path);
			if (group.previewFiles.length < 4) group.previewFiles.push(doc.file_path);
		} else {
			groups.set(doc.group_key, {
				sectionId: section.id, sectionName: section.name, folder: doc.folder,
				date: doc.date, count: 1, matchingFileCount: 1, previewFiles: [doc.file_path],
				matchingFiles: [doc.file_path], locations: [],
			});
		}
	}
	return [...groups.values()].slice((page - 1) * limit, page * limit);
}
