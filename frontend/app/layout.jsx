import "./globals.css";

export const metadata = {
  title: "菜单翻译",
};

export default function RootLayout({ children }) {
  return (
    <html lang="zh-CN">
      <body>{children}</body>
    </html>
  );
}
