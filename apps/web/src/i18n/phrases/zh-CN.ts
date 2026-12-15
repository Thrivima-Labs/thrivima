/**
 * Text that arrives as English data, by its English: the feature catalogue
 * (catalog.ts) and the labels, tips and menu rows the app writes in English
 * (ui.ts). See ../GLOSSARY.md for the terms.
 */
import catalog from "./zh-CN/catalog";
import ui from "./zh-CN/ui";

// Kept apart: one English word can mean two things ("Close" the button, "Close" the fit class),
// so the feature dialogs look in the catalogue first and the rest of the app in ui first.
export default { ui, catalog } as { ui: Readonly<Record<string, string>>; catalog: Readonly<Record<string, string>> };
