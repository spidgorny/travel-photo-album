import fs from "node:fs";
import { Readable } from "node:stream";
import mime from "mime-types";

export interface ByteRange {
	start: number;
	end: number;
}

export function parseRangeHeader(
	header: string | null,
	totalSize: number,
): ByteRange | null | "invalid" {
	if (!header) return null;
	const value = header.trim();
	if (!value) return null;
	const match = /^bytes=(.+)$/i.exec(value);
	if (!match) return "invalid";
	const spec = match[1].trim();
	if (spec.includes(",")) return "invalid";
	const [rawStart, rawEnd, ...rest] = spec.split("-");
	if (rest.length > 0 || rawStart === undefined || rawEnd === undefined) return "invalid";
	if (rawStart === "" && rawEnd === "") return "invalid";
	if (rawStart === "") {
		const suffixLength = Number(rawEnd);
		if (!Number.isSafeInteger(suffixLength) || suffixLength <= 0) return "invalid";
		if (totalSize <= 0) return "invalid";
		return {
			start: Math.max(0, totalSize - suffixLength),
			end: totalSize - 1,
		};
	}
	const start = Number(rawStart);
	if (!Number.isSafeInteger(start) || start < 0) return "invalid";
	if (start >= totalSize) return "invalid";
	let end = totalSize - 1;
	if (rawEnd !== "") {
		const parsedEnd = Number(rawEnd);
		if (!Number.isSafeInteger(parsedEnd) || parsedEnd < start) return "invalid";
		end = Math.min(parsedEnd, totalSize - 1);
	}
	return { start, end };
}

function createStatEtag(stat: fs.Stats) {
	return `"${stat.size}-${Math.trunc(stat.mtimeMs)}"`;
}

function baseHeaders(mimeType: string, etag: string) {
	return {
		"Content-Type": mimeType,
		"Cache-Control":
			"public, max-age=86400, s-maxage=86400, stale-while-revalidate=604800",
		"Access-Control-Allow-Origin": "*",
		"Access-Control-Expose-Headers":
			"Accept-Ranges, Content-Length, Content-Range, ETag",
		"Accept-Ranges": "bytes",
		ETag: etag,
	};
}

export async function buildMediaResponse(
	request: Request,
	fullPath: string,
): Promise<Response> {
	const stat = await fs.promises.stat(fullPath).catch((error: NodeJS.ErrnoException) => {
		if (error.code === "ENOENT")
			throw new MediaStreamError(404, "Media file not found");
		throw error;
	});
	if (!stat.isFile()) throw new MediaStreamError(404, "Media file not found");

	const mimeType = mime.lookup(fullPath) || "application/octet-stream";
	const etag = createStatEtag(stat);
	const rangeHeader = request.headers.get("range");
	if (!rangeHeader && request.headers.get("if-none-match") === etag) {
		return new Response(null, {
			status: 304,
			headers: baseHeaders(mimeType, etag),
		});
	}

	const range = parseRangeHeader(rangeHeader, stat.size);
	if (range === "invalid") {
		return new Response(null, {
			status: 416,
			headers: {
				...baseHeaders(mimeType, etag),
				"Content-Range": `bytes */${stat.size}`,
			},
		});
	}

	const headers: Record<string, string> = {
		...baseHeaders(mimeType, etag),
	};
	if (range) {
		headers["Content-Length"] = String(range.end - range.start + 1);
		headers["Content-Range"] = `bytes ${range.start}-${range.end}/${stat.size}`;
		const stream = fs.createReadStream(fullPath, {
			start: range.start,
			end: range.end,
		});
		return new Response(Readable.toWeb(stream) as ReadableStream, {
			status: 206,
			headers,
		});
	}

	headers["Content-Length"] = String(stat.size);
	const stream = fs.createReadStream(fullPath);
	return new Response(Readable.toWeb(stream) as ReadableStream, {
		status: 200,
		headers,
	});
}

export class MediaStreamError extends Error {
	status: number;

	constructor(status: number, message: string) {
		super(message);
		this.status = status;
	}
}
