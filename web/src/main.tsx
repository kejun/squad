import React from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import "./styles.css";
import "./workspace-drafts.css";
import "./panels.css";
import "./room-inbox.css";
import "./task-debug.css";
import "./human-blockers.css";
import "./delivery-details.css";

createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
