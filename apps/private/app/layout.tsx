import {labelText,language} from '../lib/locale';
import type { Metadata } from 'next';
import './globals.css';
export const metadata: Metadata = { title: labelText('Codex 手账'), description: '用热力图与 AI 日记，记录和 Codex 一起度过的每一天。', icons: { icon: '/favicon.svg' } };
const THEME_INIT_SCRIPT = "(()=>{try{const t=localStorage.getItem('codex-journal:theme');if(t==='light'||t==='dark'){const d=document.documentElement;d.classList.toggle('dark',t==='dark');d.classList.toggle('light',t==='light');d.style.colorScheme=t;const m=document.querySelector('meta[name=\"color-scheme\"]');if(m)m.setAttribute('content',t);}}catch{}})()";
export default function RootLayout({children}: Readonly<{children: React.ReactNode}>) { return <html lang={language} className="dark" style={{colorScheme:'dark'}} suppressHydrationWarning><head><script dangerouslySetInnerHTML={{__html:THEME_INIT_SCRIPT}}/></head><body>{children}</body></html>; }
