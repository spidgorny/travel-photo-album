import fs from "fs/promises";
import { normalizeStoredDescription } from "../media/file-meta.ts";
import type { ThumbImageMetaData } from "../media/thumb-jobs.ts";

const defaultCaptionPrompt =
	"Write one short searchable description for this travel photo. Mention the scene, location clues, landmarks, notable objects, weather, and time of day if clearly visible. Use plain factual language, one sentence, no markdown.";

export const ollamaBaseUrl = process.env.OLLAMA_BASE_URL?.trim() || "";
export const ollamaModel = process.env.OLLAMA_MODEL?.trim() || "";

export function getOllamaConfig() {
	return {
		baseUrl: process.env.OLLAMA_BASE_URL?.trim() || ollamaBaseUrl,
		model: process.env.OLLAMA_MODEL?.trim() || ollamaModel,
		captionPrompt: process.env.OLLAMA_CAPTION_PROMPT?.trim() || defaultCaptionPrompt,
	};
}

export function isAutoDescriptionEnabled() {
	const config = getOllamaConfig();
	return Boolean(config.baseUrl && config.model);
}

export async function generateImageDescription({
	thumb,
	model,
}: {
	thumb: {
		kind: "buffer" | "file";
		buffer?: Buffer;
		path?: string;
		mimeType: string;
	};
	model?: string;
}) {
	const config = getOllamaConfig();
	const targetModel = model?.trim() || config.model;
	if (!config.baseUrl || !targetModel) {
		throw new Error("Ollama captioning requires OLLAMA_BASE_URL and OLLAMA_MODEL");
	}

	const imagePayload = await readThumbPayload(thumb);
	const description = await requestOllamaCaption(imagePayload, {
		baseUrl: config.baseUrl,
		model: targetModel,
		prompt: config.captionPrompt,
	});
	return {
		model: targetModel,
		description: normalizeStoredDescription(description),
	};
}

export async function maybeGenerateImageDescription({
	thumb,
	metaData,
}: {
	thumb: {
		kind: "buffer" | "file";
		buffer?: Buffer;
		path?: string;
		mimeType: string;
	};
	metaData: ThumbImageMetaData;
}) {
	const existingDescription = normalizeStoredDescription(metaData.description);
	if (existingDescription || !isAutoDescriptionEnabled()) {
		return existingDescription;
	}

	const { description } = await generateImageDescription({ thumb });
	return description;
}

async function readThumbPayload(thumb: {
	kind: "buffer" | "file";
	buffer?: Buffer;
	path?: string;
	mimeType: string;
}) {
	const buffer =
		thumb.kind === "buffer" ? thumb.buffer : thumb.path ? await fs.readFile(thumb.path) : null;
	if (!buffer) {
		throw new Error("thumbnail payload missing");
	}
	return {
		base64: buffer.toString("base64"),
	};
}

async function requestOllamaCaption(
	imagePayload: { base64: string },
	{ baseUrl, model, prompt }: { baseUrl: string; model: string; prompt: string },
) {
	const endpoint = new URL("api/generate", ensureTrailingSlash(baseUrl)).toString();
	const response = await fetch(endpoint, {
		method: "POST",
		signal: AbortSignal.timeout(10 * 60 * 1000),
		headers: {
			"Content-Type": "application/json",
		},
		body: JSON.stringify({
			model,
			prompt,
			stream: false,
			images: [imagePayload.base64],
		}),
	});
	const rawBody = await response.text();
	if (!response.ok) {
		const detail = summarizeOllamaResponse(rawBody);
		throw new Error(
			detail
				? `Ollama returned ${response.status}: ${detail}`
				: `Ollama returned ${response.status}`,
		);
	}
	let payload: {
		response?: string;
		error?: string;
	};
	try {
		payload = JSON.parse(rawBody) as {
			response?: string;
			error?: string;
		};
	} catch {
		throw new Error(
			rawBody.trim()
				? `Ollama returned invalid JSON: ${truncateDetail(rawBody.replace(/\s+/g, " ").trim())}`
				: "Ollama returned an empty response",
		);
	}
	if (typeof payload.response === "string") {
		return payload.response;
	}
	throw new Error(payload.error || "Ollama response did not include caption text");
}

function ensureTrailingSlash(value: string) {
	return value.endsWith("/") ? value : `${value}/`;
}

function summarizeOllamaResponse(rawBody: string) {
	if (!rawBody) {
		return "";
	}

	try {
		const parsed = JSON.parse(rawBody) as {
			error?: string;
			response?: string;
		};
		if (typeof parsed.error === "string" && parsed.error.trim()) {
			return truncateDetail(parsed.error);
		}
		if (typeof parsed.response === "string" && parsed.response.trim()) {
			return truncateDetail(parsed.response);
		}
	} catch {}

	return truncateDetail(rawBody.replace(/\s+/g, " ").trim());
}

function truncateDetail(value: string, maxLength = 2000) {
	if (value.length <= maxLength) {
		return value;
	}
	return `${value.slice(0, maxLength - 1)}…`;
}
