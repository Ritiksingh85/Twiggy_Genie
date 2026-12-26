import type { Metadata } from "next";
import type { ReactNode } from "react";
import "./globals.css";
import { AppProvider } from "../components/AppProvider";
import { Navbar } from "../components/Navbar";
import { CartDrawer } from "../components/CartSidebar";
import { OrderPreviewModal } from "../components/OrderPreviewModal";

export const metadata: Metadata = {
  title: "Twiggy Genie — Order food from any AI assistant, over MCP",
  description:
    "AI-powered food ordering with verified MCP tools, strict dietary and allergen enforcement, and secure preview-to-order confirmations.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <AppProvider>
          <Navbar />
          {children}
          <CartDrawer />
          <OrderPreviewModal />
        </AppProvider>
      </body>
    </html>
  );
}
