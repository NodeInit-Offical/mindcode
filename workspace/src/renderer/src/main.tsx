import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import CanvasSpike from "./canvas/CanvasSpike";
import "./styles.css";

const root = document.getElementById("root");

if (!root) {
    throw new Error("找不到 #root 挂载点");
}

// T0-05 性能 spike 用独立视图；生产默认仍进入 App 外壳。
const view = new URLSearchParams(window.location.search).get("view");
const isCanvasSpike = view === "canvas-spike";

ReactDOM.createRoot(root).render(<React.StrictMode>{isCanvasSpike ? <CanvasSpike /> : <App />}</React.StrictMode>);
