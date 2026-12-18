import Image from "next/image";
import Link from "next/link";
import type { UIFaceMatch } from "./ui-types";
import { buildFaceCropPath, buildPersonHref } from "../../lib/faces/face-urls";

export function FacesPanel({
	faces,
	sectionName,
	filePath,
}: {
	faces?: UIFaceMatch[];
	sectionName: string;
	filePath: string;
}) {
	if (!faces?.length) {
		return (
			<div className="rounded-2xl border border-white/10 bg-slate-900/60 px-4 py-3 text-sm text-slate-400">
				No faces detected for this photo yet.
			</div>
		);
	}

	return (
		<div className="rounded-2xl border border-white/10 bg-slate-900/60 p-3">
			<div className="mb-2 text-xs font-semibold uppercase tracking-[0.18em] text-slate-400">
				People in this photo
			</div>
			<div className="flex flex-wrap gap-2">
				{faces.map((face) => {
					const label = face.personName?.trim() || "Unknown person";
					const content = (
						<>
							<Image
								src={buildFaceCropPath(sectionName, filePath, face.faceId, 96)}
								alt={label}
								width={48}
								height={48}
								unoptimized
								className="h-12 w-12 rounded-xl object-cover"
							/>
							<span className="max-w-32 truncate text-xs font-medium text-slate-100">
								{label}
							</span>
						</>
					);
					return face.personId ? (
						<Link
							key={face.faceId}
							href={buildPersonHref(face.personId)}
							className="inline-flex items-center gap-2 rounded-2xl border border-white/10 bg-slate-950/70 p-1.5 pr-3 transition hover:border-sky-300/40 hover:bg-sky-300/10"
						>
							{content}
						</Link>
					) : (
						<div
							key={face.faceId}
							className="inline-flex items-center gap-2 rounded-2xl border border-white/10 bg-slate-950/70 p-1.5 pr-3"
						>
							{content}
						</div>
					);
				})}
			</div>
		</div>
	);
}
