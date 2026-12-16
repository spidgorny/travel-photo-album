import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getConfig } from "../../../../lib/config/config";
import { getMaxPhashDistance } from "../../../../lib/config/phash-distance";
import {
	decodePathSegments,
	isSafePathSegments,
} from "../../../../lib/api/api-route";
import { PhotoAlbumShell } from "../../../_components/photo-album-shell";
import type { UISection } from "../../../_components/ui-types";

interface AlbumPageProps {
	params: Promise<{ section: string; folder?: string[] }>;
}

export const dynamic = "force-dynamic";

async function getAlbumContext(params: AlbumPageProps["params"]) {
	const { section, folder = [] } = await params;
	const decoded = decodePathSegments([section, ...folder]);
	if (!decoded || !isSafePathSegments(decoded)) {
		notFound();
	}
	const [sectionName, ...folderSegments] = decoded;
	const sections: UISection[] = getConfig().sections.map((item, index) => ({
		...item,
		id: index,
	}));
	if (!sections.some((item) => item.name === sectionName)) {
		notFound();
	}

	return { sections, sectionName, folderSegments };
}

export async function generateMetadata({ params }: AlbumPageProps): Promise<Metadata> {
	const { sectionName, folderSegments } = await getAlbumContext(params);
	const path = [sectionName, ...folderSegments].join("/");
	return {
		title: path,
		description: `Browse photos and videos in ${path}.`,
	};
}

export default async function AlbumPage({ params }: AlbumPageProps) {
	const { sections, sectionName, folderSegments } = await getAlbumContext(params);

	return (
		<PhotoAlbumShell
			sections={sections}
			maxPhashDistance={getMaxPhashDistance()}
			initialSectionQuery={sectionName}
			initialFolder={folderSegments.join("/")}
		/>
	);
}
