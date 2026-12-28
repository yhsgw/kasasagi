import "@xyflow/react/dist/style.css";
import "./styles.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { LANGUAGE } from "../i18n/languages.ts";
import { Root } from "./Root.tsx";
import { LanguageContext } from "./text.tsx";

createRoot(document.getElementById("root") as HTMLElement).render(
  <StrictMode>
    <LanguageContext value={LANGUAGE}>
      <Root />
    </LanguageContext>
  </StrictMode>,
);
