import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

export interface RawConfigSection {
	name: string;
	from?: string;
	till?: string;
	dockerPath?: string;
	linuxPath?: string;
	macPath?: string;
	path?: string;
	pathWindows?: string;
	thumbPath?: string;
	winPath?: string;
	[key: string]: unknown;
}

export interface ConfigSection extends RawConfigSection {
	path?: string;
}

export interface AppConfig {
	sections: ConfigSection[];
	[key: string]: unknown;
}

type SectionPathKey = "dockerPath" | "linuxPath" | "macPath" | "winPath";

const platformPathKey: Partial<Record<NodeJS.Platform, SectionPathKey>> = {
	darwin: "macPath",
	linux: "linuxPath",
	win32: "winPath",
};

function isRunningInDocker() {
	if (process.platform !== "linux") {
		return false;
	}

	if (process.env.DOCKER_CONTAINER?.trim() === "1") {
		return true;
	}

	if (fs.existsSync("/.dockerenv")) {
		return true;
	}

	try {
		const cgroup = fs.readFileSync("/proc/1/cgroup", "utf8").toLowerCase();
		return (
			cgroup.includes("docker") ||
			cgroup.includes("containerd") ||
			cgroup.includes("kubepods")
		);
	} catch {
		return false;
	}
}

export function getRuntimePathKey(): SectionPathKey | undefined {
	if (process.platform === "linux" && isRunningInDocker()) {
		return "dockerPath";
	}
	return platformPathKey[process.platform];
}

function getPathCandidates(
	section: RawConfigSection,
	pathKey?: SectionPathKey,
) {
	const runtimeCandidates =
		pathKey === "dockerPath"
			? [section?.dockerPath, section?.linuxPath]
			: [pathKey ? section[pathKey] : undefined];

	return [
		...runtimeCandidates,
		pathKey === "winPath" ? section?.pathWindows : undefined,
		section?.path,
		section?.dockerPath,
		section?.macPath,
		section?.linuxPath,
		section?.winPath,
		section?.pathWindows,
	] as Array<string | undefined>;
}

const moduleDir = path.dirname(fileURLToPath(import.meta.url));

function loadRawConfig(): string {
	// Resolve config.json relative to the repo root, which is two levels up from
	// lib/config/. process.cwd() is the fallback for bundled/production runs
	// (e.g. `next start` in Docker, where config.json is mounted into the cwd).
	const candidates = [
		path.join(moduleDir, "..", "..", "config.json"), // lib/config → repo root
		path.join(moduleDir, "..", "config.json"), // legacy lib/ layout
		path.join(process.cwd(), "config.json"), // cwd (docker / next start)
	];

	for (const candidate of candidates) {
		try {
			// config.json is provided at runtime (repo root or mounted in Docker),
			// so opt out of build-time tracing of this dynamic path.
			return fs.readFileSync(/*turbopackIgnore: true*/ candidate, "utf8");
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
				throw error;
			}
		}
	}

	throw new Error(
		`Unable to read config.json (tried: ${candidates.join(", ")})`,
	);
}

export function isDiskThumbPathEnabled() {
	return process.env.ENABLE_DISK_THUMB_PATH?.trim() === "1";
}

export function withoutDiskThumbPath(section: ConfigSection): ConfigSection {
	const rest = { ...section };
	delete rest.thumbPath;
	return rest;
}

export function resolveSection(section: RawConfigSection): ConfigSection {
	const pathKey = getRuntimePathKey();
	const resolvedPath = getPathCandidates(section, pathKey).find(
		(candidate): candidate is string =>
			typeof candidate === "string" && candidate.trim().length > 0,
	);

	return {
		...section,
		path: typeof resolvedPath === "string" ? resolvedPath.trim() : undefined,
	};
}

export function assertUniqueSectionNames(sections: RawConfigSection[]) {
	const seen = new Set<string>();
	for (const section of sections) {
		if (seen.has(section.name)) {
			throw new Error(`Duplicate collection name: ${section.name}`);
		}
		seen.add(section.name);
	}
}

let cachedContent: string | undefined;
let cachedConfig: AppConfig | undefined;

export function getConfig(): AppConfig {
	const content = loadRawConfig();
	if (cachedConfig && content === cachedContent) {
		return cachedConfig;
	}

	const rawConfig = JSON.parse(content) as AppConfig;
	const rawSections = Array.isArray(rawConfig?.sections)
		? rawConfig.sections
		: [];
	assertUniqueSectionNames(rawSections);
	const config: AppConfig = {
		...rawConfig,
		sections: rawSections.map((section) => {
			const resolved = resolveSection(section);
			return isDiskThumbPathEnabled() ? resolved : withoutDiskThumbPath(resolved);
		}),
	};
	cachedContent = content;
	cachedConfig = config;
	return config;
}

export default getConfig();
