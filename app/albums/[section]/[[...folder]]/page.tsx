import { notFound } from "next/navigation";
import { getConfig } from "../../../../lib/config/config";
import { isSafePathSegments } from "../../../../lib/api/api-route";
import { PhotoAlbumShell } from "../../../_components/photo-album-shell";
import type { UISection } from "../../../_components/ui-types";

interface AlbumPageProps {
	params: Promise<{ section: string; folder?: string[] }>;
}

export const dynamic = "force-dynamic";

export default async function AlbumPage({ params }: AlbumPageProps) {
	const { section, folder = [] } = await params;
	const sections: UISection[] = getConfig().sections.map((item, index) => ({
		...item,
		id: index,
	}));
	if (!sections.some((item) => item.name === section) || !isSafePathSegments(folder)) {
		notFound();
	}

	return (
		<PhotoAlbumShell
			sections={sections}
			initialSectionQuery={section}
			initialFolder={folder.join("/")}
		/>
	);
}
