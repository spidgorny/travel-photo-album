import { notFound } from "next/navigation";
import { getConfig } from "../../../../lib/config/config";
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

export default async function AlbumPage({ params }: AlbumPageProps) {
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

	return (
		<PhotoAlbumShell
			sections={sections}
			initialSectionQuery={sectionName}
			initialFolder={folderSegments.join("/")}
		/>
	);
}
