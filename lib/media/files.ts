// @ts-nocheck
import path from "path";
import fs from "node:fs";
import readdir from "@jsdevtools/readdir-enhanced";
import invariant from "tiny-invariant";
import type { ConfigSection } from "../config/config.ts";
import type {
	DatedFileEntry,
	FileEntryWithOptionalDate,
	FilteredFileEntry,
} from "../media/files-types.ts";
import {
	readStoredFolderListing,
	storeFolderListing,
} from "../media/folder-store.ts";

export function joinSectionPath(
	sectionPath: string,
	filePath: string[] = [],
): string {
	if (
		typeof sectionPath !== "string" ||
		!sectionPath ||
		!Array.isArray(filePath) ||
		filePath.some(
			(segment) =>
				typeof segment !== "string" ||
				!segment ||
				isHiddenPathSegment(segment) ||
				segment.includes("/") ||
				segment.includes("\\") ||
				segment.includes("\0"),
		)
	) {
		throw new Error("Invalid section path or media path segment");
	}

	let imagePath = path.posix.join(sectionPath, ...filePath);
	const relative = path.posix.relative(
		path.posix.resolve(sectionPath),
		path.posix.resolve(imagePath),
	);
	if (relative === ".." || relative.startsWith("../") || path.posix.isAbsolute(relative)) {
		throw new Error("Media path is outside the section");
	}

	if (process.platform === "win32") {
		imagePath = imagePath.replace(
			"/media/nas/photo/",
			"//192.168.1.189/photo/",
		);
	}
	return imagePath;
}

export function joinContainedSectionPath(sectionPath: string, filePath: string[] = []): string {
	const result = joinSectionPath(sectionPath, filePath);
	const root = joinSectionPath(sectionPath, []);
	let resolvedRoot: string;
	try {
		resolvedRoot = fs.realpathSync(root);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return result;
		throw error;
	}
	let current = resolvedRoot;
	for (const segment of filePath) {
		const candidate = path.join(current, segment);
		let stat: fs.Stats;
		try {
			stat = fs.lstatSync(candidate);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") break;
			throw error;
		}
		current = stat.isSymbolicLink() ? fs.realpathSync(candidate) : candidate;
		const relative = path.relative(resolvedRoot, current);
		if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
			throw new Error("Media path resolves outside the section");
		}
	}
	return result;
}

export function isHiddenPathSegment(segment: string): boolean {
	return typeof segment === "string" && segment.startsWith(".");
}

export function hasHiddenPathSegment(filePath: string[] | string): boolean {
	const segments = Array.isArray(filePath) ? filePath : filePath.split("/");
	return segments.some((segment) => isHiddenPathSegment(segment));
}

export async function getFilteredFiles(
	section: ConfigSection,
	filePath: string[] = [],
	{ kvOnly = false } = {},
): Promise<FilteredFileEntry[] | null> {
	invariant(section.path, 'section.path');
	joinSectionPath(section.path, filePath);

	// Try Kvrocks-backed folder listing first (stable across mounts/platforms).
	const kvListing = await readStoredFolderListing(section, filePath);
	let files: FilteredFileEntry[];

	if (kvListing) {
		files = kvListing;
	} else if (kvOnly) {
		// Caller wants Kvrocks-only — don't touch the NAS.
		return null;
	} else {
		const imagePath = joinContainedSectionPath(section.path, filePath);
		files = await getFiles(imagePath);
		// Lazily persist to Kvrocks so future reads don't need the filesystem.
		const kvEntries = files.map((f) => ({
			name: f.path,
			isDirectory: () => f.isDir,
			ctime: f.stats?.ctime instanceof Date ? f.stats.ctime : null,
			mtime: f.stats?.mtime instanceof Date ? f.stats.mtime : null,
		}));
		storeFolderListing(section, filePath, kvEntries).catch((e) => {
			console.warn("folder_listing.lazy_write", {
				"folder_listing.result": "failed",
				"error.message": e instanceof Error ? e.message : String(e),
			});
		});
	}

	files.sort((a, b) => a.path.localeCompare(b.path, undefined, { numeric: true, sensitivity: "base" }));
	if (!filePath.length && section.from) {
		const iFrom = files.findIndex((x) => path.basename(x.path) === section.from);
		if (iFrom >= 0) {
			files = files.slice(iFrom);
		}
	}
	if (!filePath.length && section.till) {
		const iTill = files.findIndex((x) => path.basename(x.path) === section.till);
		if (iTill >= 0) {
			files = files.slice(0, iTill + 1);
		}
	}
	files = files.filter((entry) => !hasHiddenPathSegment(entry.path));
	return files;
}


async function getFiles(imagePath) {
	let files = await readdir.async(imagePath, { stats: true });
	files = files.map((x) => ({
		path: x.path,
		stats: { ...x },
		isDir: x.isDirectory(),
	}));
	return files;
}

export async function getFileDates(
	section: ConfigSection,
	imagePath: string[] = [],
): Promise<DatedFileEntry[]> {
	const files = await getFilesWithOptionalDates(section, imagePath);
	return files.filter((x): x is DatedFileEntry => Boolean(x.date));
}

export async function getFilesWithOptionalDates(
	section: ConfigSection,
	imagePath: string[] = [],
	{ kvOnly = false } = {},
): Promise<FileEntryWithOptionalDate[] | null> {
	const files = await getFilteredFiles(section, imagePath, { kvOnly });
	if (!files) return null;
	return files.map((x) => ({
		...x,
		dirPath: path.join(...imagePath, x.path),
		fullPath: joinSectionPath(section.path, [...imagePath, x.path]),
		date: getFileDate(
			joinSectionPath(section.path, [...imagePath, x.path]),
			x.stats?.ctime instanceof Date ? x.stats.ctime : x.stats?.mtime instanceof Date ? x.stats.mtime : null,
		),
	}));
}

export function getFileDate(
	pathName: string,
	defaultCtime: Date | null = null,
): Date | null {
	const fileName = path.basename(pathName);
	const match = fileName.match(/(20\d\d)(\d\d)(\d\d)/);
	if (match) {
		const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
		return date;
	}

	if (defaultCtime) {
		return defaultCtime;
	}

	return null;
}

export function formatDayKey(date: Date): string {
	return [
		date.getFullYear(),
		String(date.getMonth() + 1).padStart(2, "0"),
		String(date.getDate()).padStart(2, "0"),
	].join("-");
}

export function parseDayKey(value: string): string | null {
	const match = value.match(/^(\d{4})-(\d{2})-(\d{2})/);
	if (match) {
		return `${match[1]}-${match[2]}-${match[3]}`;
	}
	const date = new Date(value);
	if (Number.isNaN(date.getTime())) {
		return null;
	}
	return formatDayKey(date);
}
