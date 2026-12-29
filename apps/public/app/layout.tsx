import {language} from '../lib/locale';
import type { Metadata } from "next";
import "./globals.css";
import "./public.css";

export const metadata: Metadata = {
  title: "Codex 手账",
  description: "一些探索，一些体会。",
  icons: {
    icon: "/favicon.svg",
    shortcut: "/favicon.svg",
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang={language} className="dark" style={{colorScheme:'dark'}}>
      <head><meta name="viewport" content="width=device-width, initial-scale=1" /></head>
      <body className="antialiased">{children}</body>
    </html>
  );
}
