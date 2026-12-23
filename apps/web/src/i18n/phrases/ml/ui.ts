import lessons from "./ui-lessons";
import phonePages from "./ui-phone-pages";
import phoneSimple from "./ui-phone-simple";
import a from "./ui-a";
import b from "./ui-b";

const phrases: Record<string, string> = { ...phonePages, ...phoneSimple, ...lessons, ...a, ...b };
export default phrases;
