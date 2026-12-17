"use client";

import { useCallback, useEffect, useState } from "react";
import useSWR from "swr";
import { freshFetcher } from "../../lib/api/http";
import { buildApiPath } from "./url-paths";
import { VectorGlyph } from "./vector-glyph";
import { Toast, type ToastMessage } from "./widget/toast";

interface VisualVectorResponse {
	available: boolean;
	model: string | null;
	indexed: boolean;
	dimensions: number;
	vector: number[] | null;
	reason?: string;
}

interface PhotoAiActionsProps {
	sectionName: string;
	folder?: string;
	photoPath: string;
	isOpen: boolean;
	isVideo?: boolean;
	onDescriptionGenerated?: (description: string, model?: string) => void;
}

async function readJsonOrErrorText<T>(response: Response): Promise<T & { message?: string }> {
	const text = await response.text();
	if (!text) {
		return {} as T & { message?: string };
	}
	try {
		return JSON.parse(text) as T & { message?: string };
	} catch {
		return { message: text } as T & { message?: string };
	}
}

export function PhotoAiActions({
	sectionName,
	folder = "",
	photoPath,
	isOpen,
	isVideo = false,
	onDescriptionGenerated,
}: PhotoAiActionsProps) {
	const visualUrl =
		isOpen && photoPath ? buildApiPath("/api/visual", sectionName, folder, photoPath) : null;
	const describeUrl =
		isOpen && photoPath && !isVideo
			? buildApiPath("/api/describe", sectionName, folder, photoPath)
			: null;

	const { data: visualData, mutate: mutateVisual } = useSWR<VisualVectorResponse>(
		visualUrl,
		freshFetcher,
		{ revalidateOnFocus: false },
	);

	const [isVectorizing, setIsVectorizing] = useState(false);
	const [isCaptioning, setIsCaptioning] = useState(false);
	const [toast, setToast] = useState<ToastMessage | null>(null);

	useEffect(() => {
		setToast(null);
	}, [photoPath, sectionName, folder]);

	const runSiglip = useCallback(async () => {
		if (!visualUrl || isVectorizing) {
			return;
		}
		setIsVectorizing(true);
		setToast(null);
		try {
			const response = await fetch(visualUrl, { method: "POST" });
			const payload = await readJsonOrErrorText<VisualVectorResponse>(response);
			if (!response.ok) {
				throw new Error(payload.message || `SigLIP 2 failed (${response.status})`);
			}
			await mutateVisual(payload, { revalidate: false });
			setToast({
				id: Date.now(),
				variant: "success",
				title: "SigLIP 2 vector saved",
				message: `Stored ${payload.dimensions || payload.vector?.length || 0}-dimensional embedding.`,
			});
		} catch (error) {
			setToast({
				id: Date.now(),
				variant: "error",
				title: "SigLIP 2 failed",
				message: error instanceof Error ? error.message : String(error),
			});
		} finally {
			setIsVectorizing(false);
		}
	}, [isVectorizing, mutateVisual, visualUrl]);

	const runCaption = useCallback(async () => {
		if (!describeUrl || isCaptioning) {
			return;
		}
		setIsCaptioning(true);
		setToast(null);
		try {
			const response = await fetch(describeUrl, { method: "POST" });
			const payload = await readJsonOrErrorText<{
				description?: string;
				model?: string;
			}>(response);
			if (!response.ok) {
				throw new Error(payload.message || `Caption failed (${response.status})`);
			}
			if (typeof payload.description === "string") {
				onDescriptionGenerated?.(payload.description, payload.model);
			}
			setToast({
				id: Date.now(),
				variant: "success",
				title: payload.model ? `Caption generated (${payload.model})` : "Caption generated",
				message: payload.description || "Description saved.",
			});
		} catch (error) {
			setToast({
				id: Date.now(),
				variant: "error",
				title: "Caption generation failed",
				message: error instanceof Error ? error.message : String(error),
			});
		} finally {
			setIsCaptioning(false);
		}
	}, [describeUrl, isCaptioning, onDescriptionGenerated]);

	const savedVector =
		visualData?.indexed && Array.isArray(visualData.vector) && visualData.vector.length > 0
			? visualData.vector
			: null;

	return (
		<div className="flex items-center gap-2">
			<Toast toast={toast} onDismiss={() => setToast(null)} />
			{savedVector ? (
				<VectorGlyph vector={savedVector} model={visualData?.model} size={28} />
			) : null}
			<button
				type="button"
				onClick={() => void runSiglip()}
				disabled={isVectorizing || !visualUrl}
				title={
					savedVector
						? `SigLIP 2 vector saved (${savedVector.length}d) — click to re-vectorize`
						: "Vectorize this image with SigLIP 2"
				}
				className={[
					"inline-flex items-center gap-1.5 rounded-xl border px-3 py-2 text-sm transition disabled:cursor-not-allowed disabled:opacity-50",
					savedVector
						? "border-violet-300/35 bg-violet-400/10 text-violet-100 hover:border-violet-200/50 hover:bg-violet-400/20 hover:text-white"
						: "border-white/10 text-slate-200 hover:border-sky-300/40 hover:bg-sky-300/10 hover:text-white",
				].join(" ")}
			>
				<VectorNodesIcon spinning={isVectorizing} />
				<span>{isVectorizing ? "SigLIP 2…" : "SigLIP 2"}</span>
			</button>
			{!isVideo ? (
				<button
					type="button"
					onClick={() => void runCaption()}
					disabled={isCaptioning || !describeUrl}
					aria-label="Generate caption with llava:7b"
					title={
						isCaptioning
							? "Generating caption with llava:7b…"
							: "Generate caption with llava:7b"
					}
					className={[
						"inline-flex items-center justify-center rounded-xl border px-2.5 py-2 text-sm transition disabled:cursor-not-allowed disabled:opacity-50",
						isCaptioning
							? "border-amber-300/40 bg-amber-300/15 text-amber-100"
							: "border-white/10 text-slate-200 hover:border-amber-300/40 hover:bg-amber-300/10 hover:text-amber-100",
					].join(" ")}
				>
					<MagicWandIcon spinning={isCaptioning} />
				</button>
			) : null}
		</div>
	);
}

function VectorNodesIcon({ spinning }: { spinning: boolean }) {
	return (
		<svg
			width="16"
			height="16"
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			strokeWidth="1.8"
			strokeLinecap="round"
			strokeLinejoin="round"
			aria-hidden="true"
			className={spinning ? "animate-spin" : ""}
		>
			<circle cx="5" cy="12" r="2.5" />
			<circle cx="19" cy="6" r="2.5" />
			<circle cx="19" cy="18" r="2.5" />
			<path d="M7.3 11.1L16.7 6.9M7.3 12.9l9.4 4.2" />
		</svg>
	);
}

function MagicWandIcon({ spinning }: { spinning: boolean }) {
	return (
		<svg
			width="18"
			height="18"
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			strokeWidth="1.8"
			strokeLinecap="round"
			strokeLinejoin="round"
			aria-hidden="true"
			className={spinning ? "animate-pulse" : ""}
		>
			<path d="M15 4V2M15 16v-2M8 9h2M20 9h2M17.8 11.8L19 13M17.8 6.2L19 5M3 21l9-9M12.2 6.2L11 5" />
		</svg>
	);
}
