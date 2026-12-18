"use client";

import { usePathname, useSearchParams } from "next/navigation";
import useSWR from "swr";
import { fetcher } from "../../lib/api/http";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Image from "next/image";
import { PhotoAiActions } from "./photo-ai-actions";
import { FacesPanel } from "./faces-panel";
import { PhotoLightbox, isVideoPhoto } from "./photo-lightbox";
import type { GalleryPhoto, MetaResponse, UIFaceMatch } from "./ui-types";
import {
	PHOTO_QUERY_PARAM,
	PHOTO_SECTION_QUERY_PARAM,
	buildApiPath,
	buildPhotoUrl,
	normalizeSafeRelativePhotoPath,
} from "./url-paths";

interface SearchResultPreviewGridProps {
	sectionName: string;
	previewFiles: string[];
	matchingFiles?: string[];
}

export function SearchResultPreviewGrid({
	sectionName,
	previewFiles,
	matchingFiles,
}: SearchResultPreviewGridProps) {
	const pathname = usePathname();
	const searchParams = useSearchParams();
	const [currentIndex, setCurrentIndex] = useState(0);
	const [isOpen, setIsOpen] = useState(false);
	const [generatedDescriptions, setGeneratedDescriptions] = useState<Record<string, string>>({});

	const photos = useMemo<GalleryPhoto[]>(
		() =>
			(matchingFiles ?? previewFiles).map((previewFile) => {
				const fileName = previewFile.split("/").at(-1) ?? previewFile;
				const src = buildApiPath("/api/photo", sectionName, previewFile);
				return {
					key: `${sectionName}:${previewFile}`,
					path: previewFile,
					src,
					source: {
						regular: src,
						fullscreen: buildApiPath("/api/thumb", sectionName, previewFile, "w1600-jpeg"),
						thumbnail: buildApiPath("/api/thumb", sectionName, previewFile),
					},
					width: 4,
					height: 3,
					caption: fileName,
					title: fileName,
				};
			}),
		[matchingFiles, previewFiles, sectionName],
	);

	const updatePhotoUrl = useCallback(
		(photoPath: string | null, mode: "push" | "replace") => {
			if (typeof window === "undefined") {
				return;
			}
			const nextUrl = buildPhotoUrl(
				pathname,
				new URLSearchParams(window.location.search),
				photoPath ? { path: photoPath, section: sectionName } : null,
				window.location.hash,
			);
			const currentUrl = `${window.location.pathname}${window.location.search}${window.location.hash}`;
			if (nextUrl === currentUrl) {
				return;
			}
			if (mode === "push") {
				window.history.pushState(null, "", nextUrl);
			} else {
				window.history.replaceState(null, "", nextUrl);
			}
		},
		[pathname, sectionName],
	);

	const requestedPhoto = normalizeSafeRelativePhotoPath(searchParams.get(PHOTO_QUERY_PARAM));
	const requestedSection = searchParams.get(PHOTO_SECTION_QUERY_PARAM)?.trim() || null;
	const activePhotoPath =
		requestedPhoto && (!requestedSection || requestedSection === sectionName)
			? requestedPhoto
			: null;

	const currentPhoto = photos[currentIndex] ?? null;
	const currentMetaUrl =
		isOpen && currentPhoto
			? buildApiPath("/api/meta", sectionName, currentPhoto.path)
			: null;
	const { data: currentMeta } = useSWR<MetaResponse>(currentMetaUrl, fetcher, {
		revalidateOnFocus: false,
	});
	const currentFaces: UIFaceMatch[] = Array.isArray(currentMeta?.faces)
		? currentMeta.faces
		: [];
	const viewerStateRef = useRef({
		isOpen,
		photoPath: currentPhoto?.path ?? null,
	});

	useEffect(() => {
		viewerStateRef.current = {
			isOpen,
			photoPath: currentPhoto?.path ?? null,
		};
	}, [currentPhoto?.path, isOpen]);

	useEffect(() => {
		if (typeof window !== "undefined") {
			const windowParams = new URLSearchParams(window.location.search);
			const windowPhoto = normalizeSafeRelativePhotoPath(windowParams.get(PHOTO_QUERY_PARAM));
			const windowSection = windowParams.get(PHOTO_SECTION_QUERY_PARAM)?.trim() || null;
			const expectedForThisSection =
				windowPhoto && (!windowSection || windowSection === sectionName) ? windowPhoto : null;
			if (activePhotoPath !== expectedForThisSection) {
				return;
			}
		}

		if (activePhotoPath) {
			if (viewerStateRef.current.isOpen && viewerStateRef.current.photoPath === activePhotoPath) {
				return;
			}
			const matchedIndex = photos.findIndex((photo) => photo.path === activePhotoPath);
			if (matchedIndex >= 0) {
				setCurrentIndex(matchedIndex);
				setIsOpen(true);
				return;
			}
		}

		if (viewerStateRef.current.isOpen) {
			setIsOpen(false);
		}
	}, [activePhotoPath, photos, sectionName]);

	const handleOpen = useCallback(
		(index: number) => {
			setCurrentIndex(index);
			setIsOpen(true);
			const photo = photos[index];
			if (photo?.path) {
				updatePhotoUrl(photo.path, "push");
			}
		},
		[photos, updatePhotoUrl],
	);

	const handleClose = useCallback(() => {
		setIsOpen(false);
		updatePhotoUrl(null, "replace");
	}, [updatePhotoUrl]);

	const handlePrevious = useCallback(() => {
		if (currentIndex <= 0) {
			return;
		}
		const nextIndex = currentIndex - 1;
		setCurrentIndex(nextIndex);
		const nextPhoto = photos[nextIndex];
		if (nextPhoto?.path) {
			updatePhotoUrl(nextPhoto.path, "replace");
		}
	}, [currentIndex, photos, updatePhotoUrl]);

	const handleNext = useCallback(() => {
		if (currentIndex >= photos.length - 1) {
			return;
		}
		const nextIndex = currentIndex + 1;
		setCurrentIndex(nextIndex);
		const nextPhoto = photos[nextIndex];
		if (nextPhoto?.path) {
			updatePhotoUrl(nextPhoto.path, "replace");
		}
	}, [currentIndex, photos, updatePhotoUrl]);

	return (
		<>
			<div className="mt-4 grid grid-cols-2 gap-3 md:grid-cols-4">
				{photos.slice(0, previewFiles.length).map((photo, index) => (
					<button
						key={photo.key}
						type="button"
						onClick={() => handleOpen(index)}
						className="overflow-hidden rounded-2xl border border-white/10 bg-slate-950/60 transition hover:border-sky-300/30"
					>
						<Image
							src={photo.source.thumbnail}
							alt={photo.caption ?? "Photo"}
							className="aspect-[4/3] h-full w-full object-cover"
							loading="lazy"
							width={photo.width}
							height={photo.height}
							unoptimized
						/>
					</button>
				))}
			</div>
			<PhotoLightbox
				photos={photos}
				currentIndex={currentIndex}
				isOpen={isOpen}
				onClose={handleClose}
				onPrevious={handlePrevious}
				onNext={handleNext}
				faces={currentFaces}
				sidebar={
					currentPhoto
						? {
								buttonLabel: "Faces",
								title: "People in this photo",
								content: (
									<FacesPanel
										faces={currentFaces}
										sectionName={sectionName}
										filePath={currentPhoto.path}
									/>
								),
							}
						: null
				}
				headerActions={
					currentPhoto ? (
						<PhotoAiActions
							sectionName={sectionName}
							photoPath={currentPhoto.path}
							isOpen={isOpen}
							isVideo={isVideoPhoto(currentPhoto)}
							onDescriptionGenerated={(description) => {
								setGeneratedDescriptions((current) => ({
									...current,
									[currentPhoto.key]: description,
								}));
							}}
						/>
					) : null
				}
				footer={
					currentPhoto && generatedDescriptions[currentPhoto.key] ? (
						<p className="text-sm text-slate-200">{generatedDescriptions[currentPhoto.key]}</p>
					) : null
				}
			/>
		</>
	);
}
