import { getConfig } from "../lib/config/config";
import { getMaxPhashDistance } from "../lib/config/phash-distance";
import { PhotoAlbumShell } from "./_components/photo-album-shell";
import type { UISection } from "./_components/ui-types";

export const dynamic = "force-dynamic";

export default function HomePage() {
	const sections: UISection[] = getConfig().sections.map((section, index) => ({
		...section,
		id: index,
	}));
	return <PhotoAlbumShell sections={sections} maxPhashDistance={getMaxPhashDistance()} />;
}
