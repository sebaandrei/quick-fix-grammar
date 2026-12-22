/**
 * Shows model and user text as literal, wrapping markdown. A code block would be literal too, but Raycast does not
 * wrap its lines, so long sentences get cut off.
 */
export function plainMarkdown(text: string): string {
  return text
    .split("\n")
    .map((line) => line.replace(/^[ \t]+/, "").replace(/[\\`*_{}[\]()<>#+\-.!|~=&]/g, "\\$&"))
    .join("  \n");
}
