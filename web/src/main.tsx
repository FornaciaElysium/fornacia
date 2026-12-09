import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { startReveal } from "./lib/motion";
import App from "./App";
import "./index.css";

const queryClient = new QueryClient({ defaultOptions: { queries: { refetchOnWindowFocus: false } } });

(window as unknown as { __fx?: boolean }).__fx = true; // public/boot.js: the app started
// the app came up: a later missing chunk may reload once again (components/Layout PageBoundary)
setTimeout(() => {
  try {
    sessionStorage.removeItem("fx.reloaded");
  } catch {
    /* storage blocked */
  }
}, 10_000);
document.documentElement.classList.remove("no-js");
startReveal();

// Wallet providers (wagmi, RainbowKit) are mounted by the /app route only: see components/WalletRoot.
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <App />
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
);
