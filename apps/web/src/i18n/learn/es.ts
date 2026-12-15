/**
 * Learn's lesson and guide text, by its English (see ../GLOSSARY.md). Fetched
 * only when Learn or a lesson is open (i18n.ts useLearnText).
 */
import a from "./es/part-a";
import b from "./es/part-b";
import c from "./es/part-c";

export default { ...a, ...b, ...c } as Readonly<Record<string, string>>;
