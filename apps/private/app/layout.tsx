import {labelText,language} from '../lib/locale';
import type { Metadata } from 'next';
import './globals.css';
export const metadata: Metadata = { title: labelText('Codex 手账'), description: '用热力图与 AI 日记，记录和 Codex 一起度过的每一天。', icons: { icon: '/favicon.svg' } };
export default function RootLayout({children}: Readonly<{children: React.ReactNode}>) { return <html lang={language} className="dark" style={{colorScheme:'dark'}}><body>{children}</body></html>; }
