import lessons from "./ui-lessons";
import a from "./ui-a";
import b from "./ui-b";

const phrases: Record<string, string> = { ...lessons, ...a, ...b };
export default phrases;
