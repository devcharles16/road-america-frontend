import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App.tsx";
import "./index.css";
import { BrowserRouter } from "react-router-dom";
import { AuthProvider } from "./context/AuthContext";
import { HelmetProvider } from "react-helmet-async";
import ScrollToTop from "./components/ScrollToTop";
import { initMetaPixel } from "./lib/metaPixel";
import { captureAttribution } from "./lib/attribution";

// Meta Pixel base code, installed once per page load (no-op without VITE_META_PIXEL_ID).
initMetaPixel();
// First-touch traffic source for journey analytics (no personal data; never throws).
captureAttribution();

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <BrowserRouter>
      <AuthProvider>
        <HelmetProvider>
          <ScrollToTop />
          <App />
        </HelmetProvider>
      </AuthProvider>
    </BrowserRouter>
  </React.StrictMode>
);
