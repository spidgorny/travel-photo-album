"use client";

import { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";

export interface ToastMessage {
	id: number;
	variant: "error" | "success";
	title: string;
	message: string;
}

interface ToastProps {
	toast: ToastMessage | null;
	onDismiss: () => void;
}

export function Toast({ toast, onDismiss }: ToastProps) {
	const [copied, setCopied] = useState(false);

	useEffect(() => {
		setCopied(false);
	}, [toast?.id]);

	useEffect(() => {
		if (!toast || toast.variant !== "success") {
			return;
		}
		const timer = window.setTimeout(onDismiss, 4000);
		return () => window.clearTimeout(timer);
	}, [onDismiss, toast]);

	const copyMessage = useCallback(async () => {
		if (!toast || typeof navigator === "undefined" || !navigator.clipboard) {
			return;
		}
		try {
			await navigator.clipboard.writeText(`${toast.title}: ${toast.message}`);
			setCopied(true);
		} catch {}
	}, [toast]);

	if (!toast || typeof document === "undefined") {
		return null;
	}

	const isError = toast.variant === "error";

	return createPortal(
		<div
			role={isError ? "alert" : "status"}
			aria-live={isError ? "assertive" : "polite"}
			onClick={(event) => event.stopPropagation()}
			className={[
				"fixed bottom-5 right-5 z-[120] w-[calc(100vw-2.5rem)] max-w-xl rounded-2xl border p-4 shadow-2xl shadow-black/60 backdrop-blur-md",
				isError
					? "border-red-400/35 bg-slate-950/95 text-red-100"
					: "border-emerald-400/35 bg-slate-950/95 text-emerald-100",
			].join(" ")}
		>
			<div className="flex items-start justify-between gap-3">
				<div className="min-w-0 flex-1">
					<div
						className={[
							"text-xs font-semibold uppercase tracking-[0.18em]",
							isError ? "text-red-300" : "text-emerald-300",
						].join(" ")}
					>
						{toast.title}
					</div>
					<p className="mt-1.5 max-h-60 overflow-y-auto whitespace-pre-wrap break-words text-sm leading-relaxed text-slate-100">
						{toast.message}
					</p>
				</div>
				<div className="flex shrink-0 items-center gap-1.5">
					{isError ? (
						<button
							type="button"
							onClick={() => void copyMessage()}
							className="rounded-lg border border-white/10 px-2.5 py-1 text-xs text-slate-300 transition hover:border-white/25 hover:bg-white/[0.06] hover:text-white"
						>
							{copied ? "Copied" : "Copy"}
						</button>
					) : null}
					<button
						type="button"
						onClick={onDismiss}
						aria-label="Dismiss notification"
						className="rounded-lg border border-white/10 px-2 py-1 text-xs text-slate-300 transition hover:border-white/25 hover:bg-white/[0.06] hover:text-white"
					>
						Dismiss
					</button>
				</div>
			</div>
		</div>,
		document.body,
	);
}
