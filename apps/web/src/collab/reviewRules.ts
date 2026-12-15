/** What decides whether a review can be asked for, without loading the Reviews panel. */
import type { Branch } from "../api/types";

/** Why a review cannot be requested yet, or null: it needs a second branch to merge. */
export const requestBlocked = (branches: readonly Branch[]) =>
  branches.length < 2 ? "Create a branch first: a review proposes merging one branch into another." : null;
