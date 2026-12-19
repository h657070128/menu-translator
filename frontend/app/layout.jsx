import { Fraunces, Outfit } from "next/font/google";
import "./globals.css";

const display = Fraunces({
  subsets: ["latin"],
  variable: "--font-display",
});

const sans = Outfit({
  subsets: ["latin"],
  variable: "--font-sans",
});

export const metadata = {
  title: "菜单翻译",
};

export default function RootLayout({ children }) {
  return (
    <html lang="zh-CN">
      <body className={`${display.variable} ${sans.variable}`}>{children}</body>
    </html>
  );
}
