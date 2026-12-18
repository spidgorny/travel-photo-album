"use client";

import type { CSSProperties, ComponentType, MouseEvent, ReactNode } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Image from "next/image";
import Gallery from "react-photo-gallery";
import useSWR from "swr";
import { fetcher, freshFetcher } from "../../lib/api/http";
import { PhashBitmap } from "./phash-bitmap";
import { PhotoAiActions } from "./photo-ai-actions";
import type { FilenameGroup } from "./filename-navigation";
import { MetadataSidebar, PhotoLightbox, isVideoPhoto } from "./photo-lightbox";
import { FacesPanel } from "./faces-panel";
import type { FilesResponse, GalleryPhoto, MetaResponse } from "./ui-types";
import {
	PHOTO_DAY_QUERY_PARAM,
	PHOTO_QUERY_PARAM,
	buildApiPath,
	normalizeSafeRelativePhotoPath,
} from "./url-paths";
import { ErrorState, Loading, getErrorMessage } from "./widget/loading";

interface GalleryOneDayProps {
	sectionName: string;
	folder: string;
	date: string;
	maxPhashDistance: number;
	filenameGroups?: FilenameGroup[];
	requestedPhoto?: string | null;
	onPhotoUrlChange?: (photoPath: string | null, mode: "push" | "replace") => void;
}

const FULLSCREEN_THUMB_VARIANT = "w1600-jpeg";

interface LightboxArgs {
	photo: GalleryPhoto;
	index: number;
}

interface GroupedGalleryPhoto extends GalleryPhoto {
	lightboxIndex: number;
	groupedPhotoCount: number;
	groupMemberIndices: number[];
}

interface ImageRendererProps {
	index: number;
	left: number;
	top: number;
	key?: string;
	photo: GroupedGalleryPhoto;
}

type PhotoGalleryComponentProps = {
	photos: GroupedGalleryPhoto[];
	direction?: "row" | "column";
	margin?: number;
	columns?: number | ((containerWidth: number) => number);
	targetRowHeight?: number;
	onClick: (_event: MouseEvent<HTMLElement>, args: LightboxArgs) => void;
	renderImage: (props: ImageRendererProps) => ReactNode;
};

const PhotoGallery = Gallery as unknown as ComponentType<PhotoGalleryComponentProps>;
export function buildGalleryPhoto(
	sectionName: string,
	folder: string,
	file: {
		path?: unknown;
		width?: unknown;
		height?: unknown;
		description?: unknown;
		phash?: unknown;
		dominantColor?: unknown;
		[key: string]: unknown;
	},
): GalleryPhoto {
	const filePath = typeof file.path === "string" ? file.path : "";
	const src = buildApiPath("/api/photo", sectionName, folder, filePath);
	const thumbSrc = buildApiPath("/api/thumb", sectionName, folder, filePath);
	const photoKey = `${sectionName}:${folder}:${filePath}`;
	const fileName = filePath.split("/").at(-1) ?? filePath;

	return {
		...file,
		path: filePath,
		key: photoKey,
		src,
		source: {
			regular: src,
			fullscreen: `${thumbSrc}?variant=${FULLSCREEN_THUMB_VARIANT}`,
			thumbnail: thumbSrc,
		},
		width: typeof file.width === "number" && file.width > 0 ? file.width : 3,
		height: typeof file.height === "number" && file.height > 0 ? file.height : 2,
		caption: fileName,
		description: typeof file.description === "string" ? file.description : undefined,
		phash: typeof file.phash === "string" ? file.phash : undefined,
		dominantColor:
			typeof file.dominantColor === "string" && file.dominantColor
				? file.dominantColor
				: "#0f172a",
		original:
			typeof file.width === "number" && typeof file.height === "number"
				? { width: file.width, height: file.height }
				: undefined,
	};
}

export function GalleryOneDay({
	sectionName,
	folder,
	date,
	maxPhashDistance,
	filenameGroups,
	requestedPhoto = null,
	onPhotoUrlChange,
}: GalleryOneDayProps) {
	const apiUrl = buildApiPath("/api/filesByDate", sectionName, folder, date);
	const { data, error, mutate } = useSWR<FilesResponse>(apiUrl, freshFetcher, {
		revalidateOnFocus: false,
	});

	const [currentImage, setCurrentImage] = useState(0);
	const [viewerIsOpen, setViewerIsOpen] = useState(false);
	const [lightboxPhotoKeys, setLightboxPhotoKeys] = useState<string[]>([]);
	const [photoOverrides, setPhotoOverrides] = useState<
		Record<string, Pick<GalleryPhoto, "description" | "phash">>
	>({});

	const closeLightbox = useCallback(() => {
		setCurrentImage(0);
		setLightboxPhotoKeys([]);
		setViewerIsOpen(false);
		onPhotoUrlChange?.(null, "replace");
	}, [onPhotoUrlChange]);

	const photos = useMemo<GalleryPhoto[]>(() => {
		const files = Array.isArray(data?.files) ? data.files : [];
		return files.map((file) => buildGalleryPhoto(sectionName, folder, file));
	}, [data, folder, sectionName]);

	const dimensions = useMemo<GalleryPhoto[]>(
		() =>
			photos.map((photo) => ({
				...photo,
				...(photoOverrides[photo.key] ?? {}),
			})),
		[photoOverrides, photos],
	);
	const photoSections = useMemo(() => {
		if (!filenameGroups) {
			return [
				{
					anchorId: null,
					label: null,
					photos: groupSimilarPhotosForDay(dimensions, maxPhashDistance),
				},
			];
		}
		return groupPhotosByFilename(dimensions, filenameGroups, maxPhashDistance);
	}, [dimensions, filenameGroups, maxPhashDistance]);
	const lightboxPhotos = useMemo(() => {
		if (!lightboxPhotoKeys.length) {
			return dimensions;
		}
		const photosByKey = new Map(dimensions.map((photo) => [photo.key, photo]));
		return lightboxPhotoKeys
			.map((key) => photosByKey.get(key))
			.filter((photo): photo is GalleryPhoto => Boolean(photo));
	}, [dimensions, lightboxPhotoKeys]);

	const openLightbox = useCallback(
		(_event: MouseEvent<HTMLElement>, { photo, index }: LightboxArgs) => {
			const lightboxIndex =
				typeof (photo as GroupedGalleryPhoto).lightboxIndex === "number"
					? (photo as GroupedGalleryPhoto).lightboxIndex
					: index;
			const groupedPhoto = photo as GroupedGalleryPhoto;
			const memberIndices = Array.isArray(groupedPhoto.groupMemberIndices)
				? groupedPhoto.groupMemberIndices
				: [];
			let openedPhoto: GalleryPhoto | undefined;
			if (memberIndices.length > 1) {
				const groupKeys = memberIndices
					.map((memberIndex) => dimensions[memberIndex]?.key)
					.filter((key): key is string => typeof key === "string");
				const groupedKeySet = new Set(groupKeys);
				const remainingKeys = dimensions
					.map((item) => item.key)
					.filter((key) => !groupedKeySet.has(key));
				setLightboxPhotoKeys([...groupKeys, ...remainingKeys]);
				setCurrentImage(0);
				openedPhoto = dimensions[memberIndices[0]];
			} else {
				setLightboxPhotoKeys([]);
				setCurrentImage(lightboxIndex);
				openedPhoto = dimensions[lightboxIndex];
			}
			setViewerIsOpen(true);
			if (openedPhoto?.path) {
				onPhotoUrlChange?.(openedPhoto.path, "push");
			}
		},
		[dimensions, onPhotoUrlChange],
	);

	const updatePhotoDescription = useCallback((photoKey: string, description?: string) => {
		setPhotoOverrides((current) => ({
			...current,
			[photoKey]: {
				...(current[photoKey] ?? {}),
				description,
			},
		}));
	}, []);

	const showPreviousImage = useCallback(() => {
		if (currentImage <= 0) {
			return;
		}
		const nextIndex = currentImage - 1;
		setCurrentImage(nextIndex);
		const nextPhoto = lightboxPhotos[nextIndex];
		if (nextPhoto?.path) {
			onPhotoUrlChange?.(nextPhoto.path, "replace");
		}
	}, [currentImage, lightboxPhotos, onPhotoUrlChange]);

	const showNextImage = useCallback(() => {
		if (currentImage >= lightboxPhotos.length - 1) {
			return;
		}
		const nextIndex = currentImage + 1;
		setCurrentImage(nextIndex);
		const nextPhoto = lightboxPhotos[nextIndex];
		if (nextPhoto?.path) {
			onPhotoUrlChange?.(nextPhoto.path, "replace");
		}
	}, [currentImage, lightboxPhotos, onPhotoUrlChange]);

	const currentPhoto = lightboxPhotos[currentImage] ?? null;
	const viewerStateRef = useRef({
		isOpen: viewerIsOpen,
		photoPath: currentPhoto?.path ?? null,
	});

	useEffect(() => {
		viewerStateRef.current = {
			isOpen: viewerIsOpen,
			photoPath: currentPhoto?.path ?? null,
		};
	}, [currentPhoto?.path, viewerIsOpen]);

	useEffect(() => {
		if (typeof window !== "undefined") {
			const windowParams = new URLSearchParams(window.location.search);
			const windowPhoto = normalizeSafeRelativePhotoPath(windowParams.get(PHOTO_QUERY_PARAM));
			const windowDay = windowParams.get(PHOTO_DAY_QUERY_PARAM)?.trim() || null;
			const expectedForThisDay =
				windowPhoto && (!windowDay || windowDay === date) ? windowPhoto : null;
			if (requestedPhoto !== expectedForThisDay) {
				return;
			}
		}

		if (requestedPhoto) {
			if (viewerStateRef.current.isOpen && viewerStateRef.current.photoPath === requestedPhoto) {
				return;
			}
			const matchedIndex = dimensions.findIndex((photo) => photo.path === requestedPhoto);
			if (matchedIndex >= 0) {
				setLightboxPhotoKeys([]);
				setCurrentImage(matchedIndex);
				setViewerIsOpen(true);
			}
			return;
		}

		if (viewerStateRef.current.isOpen) {
			setCurrentImage(0);
			setLightboxPhotoKeys([]);
			setViewerIsOpen(false);
		}
	}, [date, dimensions, requestedPhoto]);
	const currentMetaUrl =
		viewerIsOpen && currentPhoto
			? buildApiPath("/api/meta", sectionName, folder, currentPhoto.path)
			: null;
	const {
		data: currentMeta,
		error: currentMetaError,
		mutate: mutateCurrentMeta,
	} = useSWR<MetaResponse>(currentMetaUrl, fetcher, {
		revalidateOnFocus: false,
	});
	const currentMetaDescription =
		typeof currentMeta?.description === "string" ? currentMeta.description : undefined;
	const currentMetaPhash = typeof currentMeta?.phash === "string" ? currentMeta.phash : undefined;
	const currentStoredMeta =
		currentMeta?.storedMeta && typeof currentMeta.storedMeta === "object"
			? currentMeta.storedMeta
			: null;
	const currentFaces = Array.isArray(currentMeta?.faces)
		? currentMeta.faces
		: Array.isArray((currentStoredMeta as Record<string, unknown> | null)?.faces)
			? ((currentStoredMeta as Record<string, unknown>).faces as import("./ui-types").UIFaceMatch[])
			: [];

	useEffect(() => {
		if (!currentPhoto || currentMetaDescription === currentPhoto.description) {
			return;
		}
		updatePhotoDescription(currentPhoto.key, currentMetaDescription);
	}, [currentMetaDescription, currentPhoto, updatePhotoDescription]);

	useEffect(() => {
		if (!currentPhoto || currentMetaPhash === currentPhoto.phash) {
			return;
		}
		setPhotoOverrides((current) => ({
			...current,
			[currentPhoto.key]: {
				...(current[currentPhoto.key] ?? {}),
				phash: currentMetaPhash,
			},
		}));
	}, [currentMetaPhash, currentPhoto]);

	const imageRenderer = (props: ImageRendererProps) => {
		const { index, left, top, key, photo } = props;

		return (
			<SelectedImage
				key={key ?? photo.key}
				margin="2px"
				index={index}
				photo={photo}
				left={left}
				top={top}
				onClick={openLightbox}
			/>
		);
	};

	return (
		<div className="space-y-4">
			{error ? (
				<ErrorState
					message={`Failed to load photos for ${date === "undated" ? "undated photos" : date}.`}
					error={error}
					details={getErrorMessage(error)}
					onRetry={() => mutate()}
				/>
			) : null}
			{!data && !error && (
				<div className="flex min-h-[12rem] items-center justify-center rounded-3xl border border-dashed border-white/10 bg-slate-950/40">
					<Loading />
				</div>
			)}
			{data && !dimensions.length && (
				<div className="rounded-3xl border border-dashed border-white/10 bg-slate-950/40 px-4 py-8 text-center text-sm text-slate-400">
					No photos matched this day.
				</div>
			)}
			{photoSections.map((section) =>
				section.photos.length ? (
					<section
						key={section.anchorId ?? date}
						id={section.anchorId ?? undefined}
						className="scroll-mt-6"
					>
						{section.label ? (
							<h4 className="mb-3 text-sm font-semibold text-slate-300">
								{section.label}
							</h4>
						) : null}
						<PhotoGallery
							photos={section.photos}
							direction="column"
							columns={(containerWidth) => {
								if (containerWidth >= 1800) return 6;
								if (containerWidth >= 1400) return 5;
								if (containerWidth >= 1000) return 4;
								if (containerWidth >= 700) return 3;
								return 2;
							}}
							margin={2}
							onClick={openLightbox}
							renderImage={imageRenderer}
						/>
					</section>
				) : null,
			)}
			<PhotoLightbox
				photos={lightboxPhotos}
				currentIndex={currentImage}
				isOpen={viewerIsOpen && !!currentPhoto}
				onClose={closeLightbox}
				onPrevious={showPreviousImage}
				onNext={showNextImage}
				headerActions={
					currentPhoto ? (
						<PhotoAiActions
							sectionName={sectionName}
							folder={folder}
							photoPath={currentPhoto.path}
							isOpen={viewerIsOpen && !!currentPhoto}
							isVideo={isVideoPhoto(currentPhoto)}
							onDescriptionGenerated={(description) => {
								updatePhotoDescription(currentPhoto.key, description);
								void mutateCurrentMeta();
							}}
						/>
					) : null
				}
				faces={currentFaces}
				sidebar={
					currentPhoto
						? {
								buttonLabel: "Info",
								title: currentPhoto.caption
									? `${currentPhoto.caption} metadata`
									: "Stored metadata",
								content: (
									<div className="space-y-4">
										<FacesPanel
											faces={currentFaces}
											sectionName={sectionName}
											filePath={currentPhoto.path}
										/>
										<MetadataSidebar
											metadata={currentStoredMeta}
											meta={currentMeta}
											photo={currentPhoto}
											isLoading={Boolean(currentMetaUrl) && !currentMeta && !currentMetaError}
											error={currentMetaError}
											errorMessage={getErrorMessage(currentMetaError)}
											onRetry={currentMetaUrl ? () => mutateCurrentMeta() : undefined}
										/>
									</div>
								),
							}
						: null
				}
				footer={
					currentPhoto ? (
						<DescriptionEditor
							sectionName={sectionName}
							folder={folder}
							photo={currentPhoto}
							onSaved={(description) => {
								updatePhotoDescription(currentPhoto.key, description);
							}}
						/>
					) : null
				}
			/>
		</div>
	);
}

export function DirectPhotoLightbox({
	sectionName,
	folder,
	photoPath,
	onClose,
}: {
	sectionName: string;
	folder: string;
	photoPath: string;
	onClose: () => void;
}) {
	const [override, setOverride] = useState<Pick<GalleryPhoto, "description" | "phash">>({});
	const [dismissedPath, setDismissedPath] = useState<string | null>(null);
	const isOpen = dismissedPath !== photoPath;
	const basePhoto = useMemo(
		() => buildGalleryPhoto(sectionName, folder, { path: photoPath }),
		[folder, photoPath, sectionName],
	);
	const currentPhoto = useMemo<GalleryPhoto>(
		() => ({
			...basePhoto,
			...override,
		}),
		[basePhoto, override],
	);
	const currentMetaUrl = isOpen ? buildApiPath("/api/meta", sectionName, folder, photoPath) : null;
	const {
		data: currentMeta,
		error: currentMetaError,
		mutate: mutateCurrentMeta,
	} = useSWR<MetaResponse>(currentMetaUrl, fetcher, {
		revalidateOnFocus: false,
	});
	const currentMetaDescription =
		typeof currentMeta?.description === "string" ? currentMeta.description : undefined;
	const currentMetaPhash = typeof currentMeta?.phash === "string" ? currentMeta.phash : undefined;
	const currentStoredMeta =
		currentMeta?.storedMeta && typeof currentMeta.storedMeta === "object"
			? currentMeta.storedMeta
			: null;
	const currentFaces = Array.isArray(currentMeta?.faces)
		? currentMeta.faces
		: Array.isArray((currentStoredMeta as Record<string, unknown> | null)?.faces)
			? ((currentStoredMeta as Record<string, unknown>).faces as import("./ui-types").UIFaceMatch[])
			: [];

	useEffect(() => {
		setOverride({});
	}, [photoPath]);

	useEffect(() => {
		if (currentMetaDescription === undefined && currentMetaPhash === undefined) {
			return;
		}
		setOverride((current) => {
			if (
				current.description === currentMetaDescription &&
				current.phash === currentMetaPhash
			) {
				return current;
			}
			return {
				description: currentMetaDescription ?? current.description,
				phash: currentMetaPhash ?? current.phash,
			};
		});
	}, [currentMetaDescription, currentMetaPhash]);

	const handleClose = useCallback(() => {
		setDismissedPath(photoPath);
		onClose();
	}, [onClose, photoPath]);

	return (
		<PhotoLightbox
			photos={[currentPhoto]}
			currentIndex={0}
			isOpen={isOpen}
			onClose={handleClose}
			onPrevious={() => {}}
			onNext={() => {}}
			headerActions={
				<PhotoAiActions
					sectionName={sectionName}
					folder={folder}
					photoPath={photoPath}
					isOpen={isOpen}
					isVideo={isVideoPhoto(currentPhoto)}
					onDescriptionGenerated={(description) => {
						setOverride((current) => ({ ...current, description }));
						void mutateCurrentMeta();
					}}
				/>
			}
			faces={currentFaces}
			sidebar={{
				buttonLabel: "Info",
				title: currentPhoto.caption ? `${currentPhoto.caption} metadata` : "Stored metadata",
				content: (
					<div className="space-y-4">
						<FacesPanel
							faces={currentFaces}
							sectionName={sectionName}
							filePath={currentPhoto.path}
						/>
						<MetadataSidebar
							metadata={currentStoredMeta}
							meta={currentMeta}
							photo={currentPhoto}
							isLoading={Boolean(currentMetaUrl) && !currentMeta && !currentMetaError}
							error={currentMetaError}
							errorMessage={getErrorMessage(currentMetaError)}
							onRetry={currentMetaUrl ? () => mutateCurrentMeta() : undefined}
						/>
					</div>
				),
			}}
			footer={
				<DescriptionEditor
					sectionName={sectionName}
					folder={folder}
					photo={currentPhoto}
					onSaved={(description) => {
						setOverride((current) => ({ ...current, description }));
					}}
				/>
			}
		/>
	);
}

export function groupPhotosByFilename(
	photos: GalleryPhoto[],
	filenameGroups: FilenameGroup[],
	maxPhashDistance: number,
) {
	return filenameGroups.map((group) => ({
		anchorId: group.anchorId,
		label: group.label,
		photos: groupSimilarPhotosForDay(
			group.indices.map((index) => photos[index]),
			maxPhashDistance,
		).map((photo) => ({
			...photo,
			lightboxIndex: group.indices[photo.lightboxIndex],
			groupMemberIndices: photo.groupMemberIndices.map((index) => group.indices[index]),
		})),
	}));
}

export function groupSimilarPhotosForDay(
	photos: GalleryPhoto[],
	maxPhashDistance: number,
): GroupedGalleryPhoto[] {
	if (!photos.length) {
		return [];
	}

	const normalizedHashes = photos.map((photo) => normalizePhash(photo.phash));
	const parents = photos.map((_photo, index) => index);

	function find(index: number): number {
		if (parents[index] === index) {
			return index;
		}
		parents[index] = find(parents[index]);
		return parents[index];
	}

	function union(leftIndex: number, rightIndex: number) {
		const leftRoot = find(leftIndex);
		const rightRoot = find(rightIndex);
		if (leftRoot === rightRoot) {
			return;
		}
		parents[rightRoot] = leftRoot;
	}

	for (let leftIndex = 0; leftIndex < normalizedHashes.length; leftIndex += 1) {
		const leftHash = normalizedHashes[leftIndex];
		if (!leftHash) {
			continue;
		}

		for (let rightIndex = leftIndex + 1; rightIndex < normalizedHashes.length; rightIndex += 1) {
			const rightHash = normalizedHashes[rightIndex];
			if (!rightHash) {
				continue;
			}

			if (hammingDistance(leftHash, rightHash) <= maxPhashDistance) {
				union(leftIndex, rightIndex);
			}
		}
	}

	const groups = new Map<number, number[]>();
	photos.forEach((_photo, index) => {
		const rootIndex = normalizedHashes[index] ? find(index) : index;
		const memberIndices = groups.get(rootIndex) ?? [];
		memberIndices.push(index);
		groups.set(rootIndex, memberIndices);
	});

	return [...groups.values()]
		.sort((leftMembers, rightMembers) => leftMembers[0] - rightMembers[0])
		.map((memberIndices) => {
			const startIndex = memberIndices[0];
			const representative = photos[startIndex];
			return {
				...representative,
				lightboxIndex: startIndex,
				groupedPhotoCount: memberIndices.length,
				groupMemberIndices: memberIndices,
			};
		});
}

function normalizePhash(value?: string) {
	return typeof value === "string" && /^[0-9a-f]{16}$/i.test(value) ? value.toLowerCase() : null;
}

function hammingDistance(left: string, right: string) {
	let distance = 0;
	for (let index = 0; index < left.length; index += 1) {
		const leftDigit = Number.parseInt(left[index], 16);
		const rightDigit = Number.parseInt(right[index], 16);
		distance += bitCount(leftDigit ^ rightDigit);
	}
	return distance;
}

function bitCount(value: number) {
	let count = 0;
	let remaining = value;
	while (remaining > 0) {
		count += remaining & 1;
		remaining >>= 1;
	}
	return count;
}

interface DescriptionEditorProps {
	sectionName: string;
	folder: string;
	photo: GalleryPhoto;
	onSaved: (description?: string) => void;
}

function DescriptionEditor({ sectionName, folder, photo, onSaved }: DescriptionEditorProps) {
	const [draft, setDraft] = useState(photo.description ?? "");
	const [saveState, setSaveState] = useState<"idle" | "saving" | "saved" | "error">("idle");

	useEffect(() => {
		setDraft(photo.description ?? "");
		setSaveState("idle");
	}, [photo.key, photo.description]);

	const saveDescription = useCallback(async () => {
		setSaveState("saving");
		try {
			const response = await fetch(buildApiPath("/api/meta", sectionName, folder, photo.path), {
				method: "PATCH",
				headers: {
					"Content-Type": "application/json",
				},
				body: JSON.stringify({ description: draft }),
			});
			if (!response.ok) {
				throw new Error(`Failed to save description (${response.status})`);
			}
			const payload = (await response.json()) as { description?: string | null };
			const description =
				typeof payload.description === "string" ? payload.description : undefined;
			onSaved(description);
			setDraft(description ?? "");
			setSaveState("saved");
		} catch {
			setSaveState("error");
		}
	}, [draft, folder, onSaved, photo.path, sectionName]);

	return (
		<div className="space-y-2">
			<div className="flex items-center justify-between gap-3">
				<div className="text-xs font-semibold uppercase tracking-[0.2em] text-slate-400">
					Description
				</div>
				<div className="text-xs text-slate-500">
					{saveState === "saving"
						? "Saving..."
						: saveState === "saved"
							? "Saved"
							: saveState === "error"
								? "Save failed"
								: ""}
				</div>
			</div>
			<textarea
				value={draft}
				onChange={(event) => {
					setDraft(event.target.value);
					setSaveState("idle");
				}}
				placeholder="Add a searchable description for this image"
				rows={3}
				className="w-full rounded-2xl border border-white/10 bg-slate-900/90 px-4 py-3 text-sm text-white outline-none transition placeholder:text-slate-500 focus:border-sky-300/50"
			/>
			<div className="flex justify-end">
				<button
					type="button"
					onClick={() => void saveDescription()}
					disabled={saveState === "saving"}
					className="rounded-full border border-white/10 bg-white/[0.04] px-4 py-2 text-sm text-slate-200 transition hover:border-sky-300/30 hover:text-white disabled:cursor-not-allowed disabled:opacity-50"
				>
					Save description
				</button>
			</div>
		</div>
	);
}

interface SelectedImageProps {
	index: number;
	photo: GroupedGalleryPhoto;
	margin: string | number;
	left: number;
	top: number;
	selected?: boolean;
	onClick: (_event: MouseEvent<HTMLElement>, args: LightboxArgs) => void;
}

function SelectedImage({ index, photo, margin, left, top, selected, onClick }: SelectedImageProps) {
	const [isLoaded, setIsLoaded] = useState(false);
	const fileName = photo.path.split("/").at(-1) ?? photo.caption ?? "Photo";
	const dimensionLabel =
		photo.original?.width && photo.original?.height
			? `${photo.original.width.toFixed(0)} x ${photo.original.height.toFixed(0)}`
			: null;
	const containerStyle: CSSProperties = {
		backgroundColor: photo.dominantColor ?? "#0f172a",
		cursor: "pointer",
		height: photo.height,
		left,
		margin,
		overflow: "hidden",
		top,
		position: "absolute",
		width: photo.width,
	};

	return (
		<div
			style={containerStyle}
			className={[
				"group overflow-hidden rounded-3xl border border-white/10 bg-slate-950/80 shadow-lg shadow-black/20 transition duration-200 hover:-translate-y-0.5 hover:border-sky-300/40",
				selected ? "ring-2 ring-sky-300/60" : "",
			].join(" ")}
		>
			<Image
				src={photo.source.thumbnail}
				title={photo.title ?? photo.caption ?? ""}
				alt={photo.title ?? photo.caption ?? ""}
				onClick={(event) => onClick(event, { photo, index })}
				onLoad={() => setIsLoaded(true)}
				onError={() => setIsLoaded(true)}
				width={Math.max(1, Math.round(photo.width))}
				height={Math.max(1, Math.round(photo.height))}
				loading="lazy"
				unoptimized
				className={[
					"block h-full w-full object-cover transition duration-300 group-hover:scale-[1.02]",
					isLoaded ? "opacity-100" : "opacity-0",
				].join(" ")}
			/>
			{!isLoaded ? (
				<div
					className="pointer-events-none absolute inset-0 animate-pulse"
					style={{ backgroundColor: photo.dominantColor ?? "#0f172a", opacity: 0.9 }}
				/>
			) : null}
			{photo.groupedPhotoCount > 1 ? (
				<div className="pointer-events-none absolute left-3 top-3 rounded-full border border-white/15 bg-slate-950/85 px-2 py-1 text-[11px] font-medium text-white shadow-lg shadow-black/30">
					{photo.groupedPhotoCount} similar
				</div>
			) : null}
			<div className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-slate-950 via-slate-950/80 to-transparent px-3 pb-3 pt-10">
				<PhashBitmap value={photo.phash} className="absolute right-3 top-3" />
				<div className="truncate text-sm font-medium text-white">{fileName}</div>
				<div className="mt-1 text-xs uppercase tracking-[0.18em] text-slate-300/80">
					{dimensionLabel ?? "Photo"}
				</div>
			</div>
		</div>
	);
}
