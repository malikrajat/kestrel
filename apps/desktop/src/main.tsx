import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { installActivityMonitor } from "./lib/activity";
import { installGlobalErrorReporting } from "./lib/errorReporting";
import { installRuntimeMemoryGuards } from "./lib/runtimeCleanup";
import "./styles/global.css";

installGlobalErrorReporting();
installActivityMonitor();
installRuntimeMemoryGuards();

const container = document.getElementById("root");
if (!container) throw new Error("Root element #root was not found.");

createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
