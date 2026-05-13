import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Pearson Specter Litt — Document Drafting Workbench",
  description:
    "Ingest messy legal documents, retrieve grounded evidence, draft outputs, and improve from operator edits.",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
