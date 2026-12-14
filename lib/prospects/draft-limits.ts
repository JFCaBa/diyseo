/** Limits of a draft body, shared by the AI schema, the edit schema and the draft card (client-safe: no Node imports). */
export const DRAFT_MAX_WORDS = 170;
export const DRAFT_MAX_CHARS = 1600;
/** What the draft prompt asks for: well under the maximum, since the model tends to write up to the limit. */
export const DRAFT_TARGET_WORDS = 130;
