import "../lib/system/load-env.ts";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { getVisualModelId, visualEmbedding } from "../lib/search/visual-search.ts";
import { Logger } from "../lib/system/logger.ts";

const logger = new Logger("test-siglip");
const IMAGE_EXTENSIONS = new Set([".jpg", ".jpeg", ".png", ".webp"]);
const MAX_RAW_BYTES = 10 * 1024 * 1024;

interface CliOptions {
	imagePath?: string;
	queries: string[];
	fullVector: boolean;
	typesense: boolean;
	picturesDir: string;
}

function parseArgs(argv: string[]): CliOptions {
	let imagePath: string | undefined;
	const queries: string[] = [];
	let fullVector = false;
	let typesense = true;
	let picturesDir = path.join(os.homedir(), "Pictures");

	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (arg === "--help" || arg === "-h") {
			logger.log(
				[
					"Usage: pnpm test:siglip [options] [query ...]",
					"",
					"Options:",
					"  --image <path>      Specific image to vectorize (default: first image in ~/Pictures)",
					"  --dir <path>        Directory to pick sample images from (default: ~/Pictures)",
					"  --query <text>      Query phrase to score/search (repeatable)",
					"  --full-vector       Print all vector dimensions instead of a preview",
					"  --no-typesense      Skip the temporary Typesense vector search round-trip",
				].join("\n"),
			);
			process.exit(0);
		} else if (arg === "--image") {
			imagePath = argv[++i];
		} else if (arg === "--dir") {
			picturesDir = argv[++i];
		} else if (arg === "--query" || arg === "-q") {
			const value = argv[++i];
			if (value) queries.push(value);
		} else if (arg === "--full-vector") {
			fullVector = true;
		} else if (arg === "--no-typesense") {
			typesense = false;
		} else if (!arg.startsWith("-")) {
			queries.push(arg);
		}
	}

	return {
		imagePath: imagePath ? expandHome(imagePath) : undefined,
		queries,
		fullVector,
		typesense,
		picturesDir: expandHome(picturesDir),
	};
}

function expandHome(value: string) {
	if (value === "~") return os.homedir();
	if (value.startsWith("~/")) return path.join(os.homedir(), value.slice(2));
	return value;
}

async function listImagesInDir(dir: string, limit = 10): Promise<string[]> {
	const results: string[] = [];
	let entries;
	try {
		entries = await fs.readdir(dir, { withFileTypes: true });
	} catch {
		return results;
	}

	const sorted = entries.sort((a, b) => a.name.localeCompare(b.name));
	for (const entry of sorted) {
		if (entry.name.startsWith(".")) continue;
		if (entry.isFile() && IMAGE_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) {
			results.push(path.join(dir, entry.name));
			if (results.length >= limit) return results;
		}
	}

	if (results.length === 0) {
		for (const entry of sorted) {
			if (
				entry.name.startsWith(".") ||
				entry.name.endsWith(".photoslibrary") ||
				entry.name === "Photo Booth Library"
			) {
				continue;
			}
			if (entry.isDirectory()) {
				const nested = await listImagesInDir(path.join(dir, entry.name), limit - results.length);
				results.push(...nested);
				if (results.length >= limit) return results;
			}
		}
	}

	return results;
}

async function loadImageBase64(filePath: string): Promise<{ base64: string; bytes: number }> {
	const raw = await fs.readFile(filePath);
	if (raw.length <= MAX_RAW_BYTES) {
		return { base64: raw.toString("base64"), bytes: raw.length };
	}
	const resized = await sharp(raw)
		.rotate()
		.resize({ width: 1024, height: 1024, fit: "inside", withoutEnlargement: true })
		.jpeg({ quality: 85 })
		.toBuffer();
	return { base64: resized.toString("base64"), bytes: resized.length };
}

function dotProduct(a: number[], b: number[]): number {
	const len = Math.min(a.length, b.length);
	let sum = 0;
	for (let i = 0; i < len; i++) sum += a[i] * b[i];
	return sum;
}

function vectorStats(vector: number[]) {
	let min = Infinity;
	let max = -Infinity;
	let sum = 0;
	let sumSq = 0;
	for (const v of vector) {
		if (v < min) min = v;
		if (v > max) max = v;
		sum += v;
		sumSq += v * v;
	}
	return {
		dimensions: vector.length,
		l2Norm: Math.sqrt(sumSq),
		min,
		max,
		mean: sum / vector.length,
	};
}

function formatVectorPreview(vector: number[], full: boolean): string {
	if (full) return `[${vector.map((v) => v.toFixed(6)).join(", ")}]`;
	const head = vector.slice(0, 10).map((v) => v.toFixed(5)).join(", ");
	const tail = vector.slice(-4).map((v) => v.toFixed(5)).join(", ");
	return `[${head}, ..., ${tail}]`;
}

function buildDefaultQueries(imagePath: string): string[] {
	const base = path
		.basename(imagePath, path.extname(imagePath))
		.replace(/[-_]+/g, " ")
		.replace(/\s+/g, " ")
		.trim()
		.toLowerCase();

	const defaults = [
		...(base.length >= 3 ? [base] : []),
		"soda cans and soft drink bottles",
		"film camera roll or color film packaging",
		"wifi router or electronic device",
		"scanned paper document with text",
		"outdoor travel landscape with mountains",
		"ocean beach under blue sky",
		"a fluffy cat sitting on a sofa",
		"a red sports car on a city street",
	];
	return [...new Set(defaults)];
}

function getTypesenseConfig() {
	const key = process.env.TYPESENSE_API_KEY?.trim();
	const host = process.env.TYPESENSE_HOST?.trim();
	const url =
		process.env.TYPESENSE_URL?.trim() ||
		(host
			? `${process.env.TYPESENSE_PROTOCOL?.trim() || "http"}://${host}${
					process.env.TYPESENSE_PORT?.trim() ? `:${process.env.TYPESENSE_PORT.trim()}` : ""
				}`
			: "");
	if (!url || !key) return null;
	return { url: url.replace(/\/+$/, ""), key };
}

async function runTypesenseRoundTrip(
	sampleImages: string[],
	primaryImage: string,
	primaryVector: number[],
	searchQuery: string,
	queryVector: number[],
) {
	const ts = getTypesenseConfig();
	if (!ts) {
		logger.log("Typesense not configured; skipping vector search round-trip.");
		return;
	}

	try {
		const health = await fetch(`${ts.url}/health`, { signal: AbortSignal.timeout(3000) });
		if (!health.ok) {
			logger.log(`Typesense health check returned ${health.status}; skipping round-trip.`);
			return;
		}
	} catch (error) {
		logger.log(
			`Typesense unreachable at ${ts.url} (${error instanceof Error ? error.message : String(error)}); skipping round-trip.`,
		);
		return;
	}

	const collection = `photo_visual_smoke_${Date.now()}`;
	const headers = {
		"X-TYPESENSE-API-KEY": ts.key,
		"Content-Type": "application/json",
	};

	logger.log(`Testing Typesense kNN search round-trip in temporary collection "${collection}"...`);
	try {
		const createRes = await fetch(`${ts.url}/collections`, {
			method: "POST",
			headers,
			body: JSON.stringify({
				name: collection,
				fields: [
					{ name: "file_name", type: "string" },
					{ name: "file_path", type: "string" },
					{ name: "embedding", type: "float[]", num_dim: primaryVector.length },
				],
			}),
		});
		if (!createRes.ok) {
			throw new Error(`Create collection failed (${createRes.status}): ${await createRes.text()}`);
		}

		const imagesToIndex = [primaryImage, ...sampleImages.filter((p) => p !== primaryImage)].slice(0, 5);
		for (let i = 0; i < imagesToIndex.length; i++) {
			const filePath = imagesToIndex[i];
			const vec =
				filePath === primaryImage
					? primaryVector
					: (await visualEmbedding("image", (await loadImageBase64(filePath)).base64)).vector;
			const upsertRes = await fetch(`${ts.url}/collections/${collection}/documents?action=upsert`, {
				method: "POST",
				headers,
				body: JSON.stringify({
					id: `img-${i}`,
					file_name: path.basename(filePath),
					file_path: filePath,
					embedding: vec,
				}),
			});
			if (!upsertRes.ok) {
				throw new Error(`Upsert failed (${upsertRes.status}): ${await upsertRes.text()}`);
			}
		}
		logger.log(`Indexed ${imagesToIndex.length} image(s) into "${collection}".`);

		const searchRes = await fetch(`${ts.url}/multi_search`, {
			method: "POST",
			headers,
			body: JSON.stringify({
				searches: [
					{
						collection,
						q: "*",
						vector_query: `embedding:([${queryVector.join(",")}], k:${imagesToIndex.length})`,
						per_page: imagesToIndex.length,
						exclude_fields: "embedding",
					},
				],
			}),
		});
		if (!searchRes.ok) {
			throw new Error(`Search failed (${searchRes.status}): ${await searchRes.text()}`);
		}

		const data = (await searchRes.json()) as {
			results?: Array<{
				error?: string;
				hits?: Array<{
					vector_distance?: number;
					document: { file_name: string; file_path: string };
				}>;
			}>;
		};
		const first = data.results?.[0];
		if (!first || first.error) {
			throw new Error(first?.error || "Empty multi_search result");
		}

		logger.log(`Typesense kNN hits for query "${searchQuery}":`);
		for (const [idx, hit] of (first.hits ?? []).entries()) {
			const distance = typeof hit.vector_distance === "number" ? hit.vector_distance : NaN;
			const cosineSim = Number.isFinite(distance) ? 1 - distance : NaN;
			logger.log(
				`  #${idx + 1} ${hit.document.file_name} (cosine=${cosineSim.toFixed(4)}, distance=${distance.toFixed(4)})`,
			);
		}
	} finally {
		await fetch(`${ts.url}/collections/${collection}`, { method: "DELETE", headers }).catch(() => {});
		logger.log(`Cleaned up temporary Typesense collection "${collection}".`);
	}
}

async function main() {
	const options = parseArgs(process.argv.slice(2));
	const siglipUrl = process.env.SIGLIP_URL?.trim() || "http://127.0.0.1:8091";

	logger.log(`Checking SigLIP 2 service at ${siglipUrl}...`);
	const healthStart = Date.now();
	const modelId = await getVisualModelId();
	logger.log(`Health OK (${Date.now() - healthStart} ms) — model_id=${modelId}`);

	const discovered = await listImagesInDir(options.picturesDir, 10);
	const imagePath = options.imagePath ?? discovered[0];
	if (!imagePath) {
		throw new Error(`No image files found in ${options.picturesDir}. Pass --image <path>.`);
	}

	const { base64, bytes } = await loadImageBase64(imagePath);
	logger.log(`Vectorizing image: ${imagePath} (${(bytes / 1024).toFixed(1)} KiB)`);

	const imgStart = Date.now();
	const imageEmbedding = await visualEmbedding("image", base64);
	const imgMs = Date.now() - imgStart;
	const stats = vectorStats(imageEmbedding.vector);

	logger.log(`Image vectorized in ${imgMs} ms:`, {
		dimensions: stats.dimensions,
		l2Norm: Number(stats.l2Norm.toFixed(6)),
		min: Number(stats.min.toFixed(6)),
		max: Number(stats.max.toFixed(6)),
		mean: Number(stats.mean.toFixed(6)),
	});
	logger.log(`Vector preview: ${formatVectorPreview(imageEmbedding.vector, options.fullVector)}`);

	const queries = options.queries.length > 0 ? options.queries : buildDefaultQueries(imagePath);
	logger.log(`Scoring ${queries.length} text query/queries against image embedding...`);

	const scored: Array<{ query: string; similarity: number; ms: number; vector: number[] }> = [];
	for (const query of queries) {
		const t0 = Date.now();
		const textEmbedding = await visualEmbedding("text", query);
		const ms = Date.now() - t0;
		const similarity = dotProduct(imageEmbedding.vector, textEmbedding.vector);
		scored.push({ query, similarity, ms, vector: textEmbedding.vector });
	}

	scored.sort((a, b) => b.similarity - a.similarity);
	logger.log("Ranked text-to-image cosine similarity:");
	for (const [idx, item] of scored.entries()) {
		logger.log(
			`  ${idx + 1}. [${item.similarity.toFixed(4)}] "${item.query}" (${item.ms} ms)`,
		);
	}

	if (options.typesense && scored.length > 0) {
		const topQuery = scored[0];
		await runTypesenseRoundTrip(
			discovered,
			imagePath,
			imageEmbedding.vector,
			topQuery.query,
			topQuery.vector,
		);
	}
}

main().catch((error) => {
	console.error(error instanceof Error ? error.message : String(error));
	process.exit(1);
});
