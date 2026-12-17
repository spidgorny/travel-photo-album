import { useId, useMemo } from "react";

interface VectorGlyphProps {
	vector?: number[] | null;
	size?: number;
	model?: string | null;
	className?: string;
}

export function summarizeVectorToRadialBuckets(vector: number[], bucketCount = 24): number[] {
	if (!vector.length || bucketCount < 3) {
		return [];
	}

	const rawBuckets: number[] = [];
	for (let bucket = 0; bucket < bucketCount; bucket++) {
		const start = Math.floor((bucket * vector.length) / bucketCount);
		const end = Math.max(start + 1, Math.floor(((bucket + 1) * vector.length) / bucketCount));
		let sum = 0;
		for (let i = start; i < end && i < vector.length; i++) {
			sum += vector[i];
		}
		rawBuckets.push(sum / (end - start));
	}

	let min = Infinity;
	let max = -Infinity;
	for (const value of rawBuckets) {
		if (value < min) min = value;
		if (value > max) max = value;
	}

	const span = max - min;
	if (!Number.isFinite(span) || span <= 1e-9) {
		return rawBuckets.map(() => 0.6);
	}

	return rawBuckets.map((value) => 0.25 + ((value - min) / span) * 0.75);
}

export function buildVectorPolygonPoints(buckets: number[], size = 28): string {
	if (!buckets.length) {
		return "";
	}
	const center = size / 2;
	const maxRadius = center - 2;
	return buckets
		.map((magnitude, index) => {
			const angle = (index / buckets.length) * Math.PI * 2 - Math.PI / 2;
			const radius = magnitude * maxRadius;
			const x = center + Math.cos(angle) * radius;
			const y = center + Math.sin(angle) * radius;
			return `${x.toFixed(2)},${y.toFixed(2)}`;
		})
		.join(" ");
}

export function VectorGlyph({
	vector,
	size = 28,
	model,
	className = "",
}: VectorGlyphProps) {
	const gradientId = useId();
	const points = useMemo(() => {
		if (!Array.isArray(vector) || !vector.length) {
			return "";
		}
		return buildVectorPolygonPoints(summarizeVectorToRadialBuckets(vector, 24), size);
	}, [size, vector]);

	if (!points || !vector?.length) {
		return null;
	}

	const preview = vector
		.slice(0, 4)
		.map((value) => value.toFixed(3))
		.join(", ");
	const label = `SigLIP 2 vector saved (${vector.length}d)`;
	const title = `${label}${model ? ` · ${model.split(":")[0]}` : ""} · [${preview}, ...]`;
	const center = size / 2;

	return (
		<span
			role="img"
			aria-label={label}
			title={title}
			className={[
				"inline-flex shrink-0 items-center justify-center rounded-lg border border-violet-300/30 bg-slate-950/85 p-0.5 shadow-sm shadow-violet-500/20",
				className,
			].join(" ")}
		>
			<svg
				width={size}
				height={size}
				viewBox={`0 0 ${size} ${size}`}
				className="block"
				aria-hidden="true"
			>
				<defs>
					<linearGradient id={gradientId} x1="0%" y1="0%" x2="100%" y2="100%">
						<stop offset="0%" stopColor="#38bdf8" stopOpacity="0.6" />
						<stop offset="100%" stopColor="#c084fc" stopOpacity="0.7" />
					</linearGradient>
				</defs>
				<circle
					cx={center}
					cy={center}
					r={center - 2}
					fill="none"
					stroke="rgba(148, 163, 184, 0.25)"
					strokeWidth="0.75"
				/>
				<polygon
					points={points}
					fill={`url(#${gradientId})`}
					stroke="#a5b4fc"
					strokeWidth="1.25"
					strokeLinejoin="round"
				/>
			</svg>
		</span>
	);
}
