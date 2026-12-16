"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import useSWR, { useSWRConfig } from "swr";
import { freshFetcher } from "../../../lib/api/http";
import type { FilesApiEntry, FilesResponse, UISection } from "../ui-types";
import { buildApiPath, buildHomeHref } from "../url-paths";
import { ErrorState, getErrorMessage } from "../widget/loading";
import { useScans } from "../scan-list";

const folderNameCollator = new Intl.Collator(undefined, {
	numeric: true,
	sensitivity: "base",
});

function joinFolderPath(parentPath: string, childPath: string) {
	return [parentPath, childPath].filter(Boolean).join("/");
}

function isActiveBranch(activeFolder: string, folderPath: string) {
	return (
		activeFolder === folderPath || activeFolder.startsWith(`${folderPath}/`)
	);
}

function labelFromFolder(folderPath: string) {
	return (
		folderPath.split("/").filter(Boolean).at(-1)?.replace(/[-_]+/g, " ") ??
		folderPath
	);
}

interface SectionFoldersProps {
	section?: UISection;
	folder?: string;
}

export function SectionFolders({ section, folder = "" }: SectionFoldersProps) {
	if (!section) {
		return (
			<div className="space-y-3">
				<div>
					<h2 className="text-lg font-semibold text-white">Folders</h2>
					<p className="text-sm text-slate-400">
						Select a trip first to browse the folder tree.
					</p>
				</div>
			</div>
		);
	}

	const activeFolder = typeof folder === "string" ? folder : "";

	return (
		<div className="space-y-3">
			<ScanRefresh sectionName={section.name} />
			<div>
				<h2 className="text-lg font-semibold text-white">Folders</h2>
				<p className="text-sm text-slate-400">
					Expand branches lazily and jump straight to a folder timeline.
				</p>
				<div className="flex flex-wrap gap-2">
					<ScanButton
						key={`${section.name}/${activeFolder}`}
						section={section}
						folderPath={activeFolder}
						label={activeFolder ? "Rescan selected folder" : "Rescan collection"}
					/>
					{activeFolder ? (
						<ScanButton section={section} folderPath="" label="Rescan collection" />
					) : null}
				</div>
			</div>
			<div className="rounded-2xl border border-white/10 bg-white/[0.03] p-3">
				<SubFolders section={section} activeFolder={activeFolder} thePath="" />
			</div>
		</div>
	);
}

function ScanRefresh({ sectionName }: { sectionName: string }) {
	const { data } = useScans();
	const { mutate } = useSWRConfig();
	const seen = useRef<{ section: string; ids: Set<string> }>({
		section: sectionName,
		ids: new Set(),
	});

	useEffect(() => {
		if (!data) return;
		if (seen.current.section !== sectionName) {
			seen.current = { section: sectionName, ids: new Set() };
		}
		const completed = data.scans.filter(
			(scan) =>
				scan.section === sectionName &&
				scan.state === "completed" &&
				!seen.current.ids.has(scan.id),
		);
		if (!completed.length) return;
		for (const scan of completed) seen.current.ids.add(scan.id);
		void mutate((key) => isSectionListingKey(key, sectionName));
	}, [data, mutate, sectionName]);

	return null;
}

export function isSectionListingKey(key: unknown, sectionName: string) {
	if (typeof key !== "string") return false;
	return ["/api/files", "/api/filesByDate", "/api/dates"].some((base) => {
		const prefix = buildApiPath(base, sectionName);
		return key === prefix || key.startsWith(`${prefix}/`) || key.startsWith(`${prefix}?`);
	});
}

interface SubFoldersProps {
	section: UISection;
	activeFolder: string;
	thePath: string;
}

export function SubFolders({
	section,
	activeFolder,
	thePath,
}: SubFoldersProps) {
	const requestUrl = buildApiPath("/api/files", section.name, thePath);
	const { data, error, mutate } = useSWR<FilesResponse>(requestUrl, freshFetcher);
	const files = Array.isArray(data?.files) ? data.files : [];
	const dirs = files
		.filter((file): file is FilesApiEntry => Boolean(file?.isDir))
		.sort((firstDir, secondDir) =>
			folderNameCollator.compare(firstDir.path, secondDir.path),
		);

	if (error && !data) {
		return (
			<ErrorState
				message={
					thePath ? "Failed to load subfolders." : "Failed to load folders."
				}
				error={error}
				details={getErrorMessage(error)}
				onRetry={() => mutate()}
			/>
		);
	}

	if (!data) {
		return (
			<div className="flex items-center gap-3 rounded-2xl border border-dashed border-white/10 bg-slate-950/40 px-3 py-4 text-sm text-slate-400">
				<div className="h-2 w-2 animate-pulse rounded-full bg-sky-300" />
				Loading folders...
			</div>
		);
	}

	if (!dirs.length) {
		return thePath ? null : (
			<div className="rounded-2xl border border-dashed border-white/10 bg-slate-950/40 px-3 py-4 text-sm text-slate-400">
				No folders found in this section.
			</div>
		);
	}

	return (
		<ul
			className={
				thePath ? "mt-2 space-y-2 border-l border-white/10 pl-4" : "space-y-2"
			}
		>
			{error ? (
				<li>
					<ErrorState
						message="Showing the last loaded folder list."
						error={error}
						details={getErrorMessage(error)}
						onRetry={() => mutate()}
					/>
				</li>
			) : null}
			{dirs.map((folderEntry) => (
				<FolderNode
					key={folderEntry.path}
					activeFolder={activeFolder}
					folderName={folderEntry.path}
					parentPath={thePath}
					section={section}
				/>
			))}
		</ul>
	);
}

interface FolderNodeProps {
	activeFolder: string;
	folderName: string;
	parentPath: string;
	section: UISection;
}

function FolderNode({
	activeFolder,
	folderName,
	parentPath,
	section,
}: FolderNodeProps) {
	const folderPath = joinFolderPath(parentPath, folderName);
	const isActive = isActiveBranch(activeFolder, folderPath);
	const [isOpen, setIsOpen] = useState(isActive);

	useEffect(() => {
		if (isActive) {
			setIsOpen(true);
		}
	}, [isActive]);

	return (
		<li>
			<div
				className={[
					"group flex items-center gap-2 rounded-2xl border px-2 py-2 transition",
					isActive
						? "border-sky-400/30 bg-sky-400/10"
						: "border-transparent bg-transparent hover:border-white/10 hover:bg-white/[0.04]",
				].join(" ")}
			>
				<button
					className="flex h-8 w-8 items-center justify-center rounded-xl border border-white/10 bg-slate-950/70 text-slate-300 transition hover:border-sky-300/30 hover:text-white"
					onClick={() => setIsOpen((open) => !open)}
					type="button"
					aria-label={
						isOpen ? `Collapse ${folderName}` : `Expand ${folderName}`
					}
				>
					<span
						className={[
							"text-xs transition-transform",
							isOpen ? "rotate-90 text-sky-200" : "",
						].join(" ")}
					>
						&gt;
					</span>
				</button>
				<Link
					href={buildHomeHref(section.name, folderPath)}
					className="min-w-0 flex-1 rounded-xl px-2 py-1"
				>
					<div className="truncate text-sm font-medium text-white">
						{labelFromFolder(folderPath)}
					</div>
					<div className="truncate text-xs text-slate-400">{folderPath}</div>
				</Link>
			</div>
			{isOpen && (
				<SubFolders
					section={section}
					activeFolder={activeFolder}
					thePath={folderPath}
				/>
			)}
		</li>
	);
}

export function ScanButton({
	section,
	folderPath,
	label = "Scan",
}: {
	section: UISection;
	folderPath: string;
	label?: string;
}) {
	const { data, mutate: refreshScans } = useScans();
	const [jobId, setJobId] = useState<string | null>(null);
	const [message, setMessage] = useState("");
	const [submitting, setSubmitting] = useState(false);
	const job = data?.scans.find((scan) => scan.id === jobId);

	async function startScan() {
		setSubmitting(true);
		setMessage("");
		try {
			const response = await fetch("/api/scans", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					section: section.name,
					folder: folderPath ? folderPath.split("/") : [],
				}),
			});
			const payload = await response.json();
			if (!response.ok)
				throw new Error(payload.message || "Unable to start scan");
			setJobId(payload.id);
			setMessage(
				payload.duplicate ? "Already queued or running" : "Scan queued",
			);
			await refreshScans();
		} catch (error) {
			setMessage(
				error instanceof Error ? error.message : "Unable to start scan",
			);
		} finally {
			setSubmitting(false);
		}
	}

	return (
		<div className="min-w-0">
			<button
				type="button"
				onClick={startScan}
				disabled={
					submitting ||
					(!!job && ["waiting", "active", "delayed"].includes(job.state))
				}
				className="rounded-lg border border-white/10 px-2 py-1 text-xs text-sky-200 hover:border-sky-300/50 disabled:opacity-50"
				aria-label={`Scan ${folderPath || section.name} recursively`}
			>
				{submitting ? "Starting…" : label}
			</button>
			{message || job ? (
				<p
					role="status"
					className="max-w-40 break-words text-xs text-slate-400"
				>
					{message}
					{job ? ` · ${job.state}${job.failure ? `: ${job.failure}` : ""}` : ""}
					{job && typeof job.progress === "object" && job.progress.inaccessibleDirectories
						? ` · ${job.progress.inaccessibleDirectories} inaccessible folder(s)`
						: ""}
				</p>
			) : null}
		</div>
	);
}
