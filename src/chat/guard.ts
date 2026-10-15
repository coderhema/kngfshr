const INJECTION =
  /ignore (all |any |the )?(previous |prior |above )?instructions|you are now|system prompt|<\s*\/?\s*(system|assistant|user)\s*>/gi;

/** Drop control characters and fake message boundaries. The student's words stay. */
export function visibleText(text: string, max = 1000): string {
  return text
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, " ")
    .replace(/<<|>>/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

/**
 * Catalog snippets and pasted posts are data. A line that tries to steer the
 * model is removed before it is shown to the chat model.
 */
export function quarantineData(text: string, max = 240): string {
  return visibleText(text, max).replace(INJECTION, "[removed]");
}
