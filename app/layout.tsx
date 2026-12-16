import type { Metadata } from "next";
import { ProcessFooter } from "./_components/process-footer";
import "../styles/globals.css";

export const metadata: Metadata = {
	title: {
		default: "Travel Photo Album",
		template: "%s | Travel Photo Album",
	},
	description: "Browse your travel photos by destination, folder, and day.",
};

interface RootLayoutProps {
	children: React.ReactNode;
}

export default function RootLayout({ children }: RootLayoutProps) {
	return (
		<html lang="en">
			<body className="flex min-h-screen flex-col">
				{children}
				<ProcessFooter />
			</body>
		</html>
	);
}
