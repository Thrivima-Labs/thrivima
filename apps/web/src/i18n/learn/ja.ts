/**
 * Learn's lesson and guide text, by its English (see ../GLOSSARY.md). Fetched
 * only when Learn or a lesson is open (i18n.ts useLearnText).
 */
import a from "./ja/part-a";
import b from "./ja/part-b";
import c from "./ja/part-c";

export default { ...a, ...b, ...c } as Readonly<Record<string, string>>;
