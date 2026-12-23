/**
 * Whose a request is. Its record can outlive its page (unfinished.ts), and by then somebody else may use this browser:
 * a guest who has signed in, the next person on a shared phone. Only the one who sent it can ask for its coins.
 *
 * Small, and free of the Assistant's code: the first load has it.
 */
import { isGuest } from "../../shell/guest";

let who: string | null = null;
/** Who the server says is here: an account's id, "guest" for nobody, null while it is being asked. */
export const noteOwner = (owner: string | null): void => void (who = owner);
/** Null where nobody has said: a server without accounts, or not known yet. */
export const ownerNow = (): string | null => (isGuest() ? "guest" : who);
