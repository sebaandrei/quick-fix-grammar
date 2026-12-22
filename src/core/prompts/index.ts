import type { BuiltPrompt, PromptOptions } from "../modes";
import { composeSystem, inputTagFor, wrapInput, type NonceGenerator } from "./shared";

export { SHARED_RULES, sharedRules, inputTagFor, wrapInput, composeSystem, randomNonce } from "./shared";
export type { NonceGenerator } from "./shared";

export const FIX_ONLY_TASK =
  "Fix spelling, grammar, punctuation, and capitalization errors with the MINIMAL possible edits. Do not rephrase, reorder, change word choice, tone, or style, and do not improve clarity. Only change what is clearly wrong.";

export const FIX_IMPROVE_TASK =
  "Edit the text like a careful writing assistant. Fix every spelling, grammar, punctuation, and capitalization error. Then improve it where it helps the reader: repair awkward or unclear sentence structure and word order, replace vague, wrong, or unnatural words and phrasings with precise, idiomatic ones, and cut needless repetition and wordiness. You may restructure a sentence so it makes better sense. Keep the author's meaning, facts, tone, level of formality, and approximate length. Do not add ideas, make the text fancier, or change sentences that already read well.";

export const SHORTEN_TASK =
  "Make the text more concise while keeping its full meaning, key details, and tone. Remove filler and redundancy. Fix obvious errors along the way. Never add content.";

export type Tone = "professional" | "friendly" | "casual" | "confident" | "direct";

export const TONE_TASKS: Record<Tone, string> = {
  professional:
    "Rewrite the text in a professional tone: polished, courteous, and clear, suitable for workplace communication. Keep the meaning and facts unchanged.",
  friendly:
    "Rewrite the text in a friendly tone: warm, approachable, and positive. Keep the meaning and facts unchanged.",
  casual:
    "Rewrite the text in a casual tone: relaxed and conversational, like talking to a colleague or friend. Keep the meaning and facts unchanged.",
  confident:
    "Rewrite the text in a confident tone: assured and decisive, removing hedging and apologetic phrasing. Keep the meaning and facts unchanged.",
  direct:
    "Rewrite the text in a direct tone: straightforward and to the point, with no fluff or softening. Keep the meaning and facts unchanged.",
};

export function translateTask(opts: PromptOptions): string {
  const target = opts.targetLanguage?.trim();
  if (target) {
    return `Translate the text into ${target}. Keep the meaning, tone, and formatting. If it is already in ${target}, return it unchanged.`;
  }
  return "Translate the text between English and Romanian. Detect the language of the input: if it is Romanian, translate it to English; if it is English, translate it to Romanian (with correct diacritics ă, â, î, ș, ț); if it is any other language, translate it to English. Keep the meaning, tone, and formatting. This task overrides the 'keep the input language' rule.";
}

export function buildPrompt(task: string, text: string, opts: PromptOptions, nonce?: NonceGenerator): BuiltPrompt {
  const tag = inputTagFor(text, nonce);
  return { system: composeSystem(task, opts, tag), user: wrapInput(text, tag) };
}
