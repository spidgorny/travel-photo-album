import type { Metadata } from "next";
import type { ReactNode } from "react";

export const metadata: Metadata = {
	title: "Metadata test",
	description: "Inspect metadata returned for a test photo.",
};

export default function MetadataTestLayout({
	children,
}: {
	children: ReactNode;
}) {
	return children;
}
