import "@fontsource-variable/inter";
import "@fontsource-variable/jetbrains-mono";
import "@fontsource-variable/jetbrains-mono/wght-italic.css";
import "@excalidraw/excalidraw/index.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { registerBoardConverterListener } from "./board/converter";
import "./index.css";

registerBoardConverterListener();

const isBoardConverterOnly =
  new URLSearchParams(window.location.search).get("mode") === "board-converter";

if (!isBoardConverterOnly) {
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}
