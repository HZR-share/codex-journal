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

const THEME_INIT_SCRIPT = "(()=>{try{const t=localStorage.getItem('codex-journal:theme');if(t==='light'||t==='dark'){const d=document.documentElement;d.classList.toggle('dark',t==='dark');d.classList.toggle('light',t==='light');d.style.colorScheme=t;const m=document.querySelector('meta[name=\"color-scheme\"]');if(m)m.setAttribute('content',t);}}catch{}})()";

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang={language} className="dark" style={{colorScheme:'dark'}} suppressHydrationWarning>
      <head>
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
      </head>
      <body className="antialiased">{children}</body>
    </html>
  );
}
