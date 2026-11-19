import { createRoot } from "react-dom/client";
import { App } from "./app/app";
import { WorkbenchProvider } from "./app/state";
import "./styles.css";
const root = document.getElementById("app");
if (!root) throw new Error("缺少应用容器");
createRoot(root).render(
  <WorkbenchProvider>
    <App />
  </WorkbenchProvider>,
);
