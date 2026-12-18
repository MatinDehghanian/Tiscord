import "@fontsource-variable/inter";
import "@fontsource-variable/vazirmatn";
import "./styles.css";

import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import App from "./App";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { initPwa } from "./lib/pwa";

initPwa();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ErrorBoundary
      title="Tiscord ran into an unexpected error"
      description="A rendering error interrupted the interface. Try recovering the view or reloading the app."
      showReload
    >
      <App />
    </ErrorBoundary>
  </StrictMode>,
);
