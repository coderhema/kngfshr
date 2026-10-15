/**
 * Turn common Markdown into WhatsApp formatting.
 * Bold is a single pair of asterisks. The function is safe to run twice.
 */
export function toWhatsAppMarkdown(input: string): string {
  const fences: string[] = [];
  let text = input.replace(/```[\s\S]*?```/g, (block) => {
    fences.push(block);
    return `\u0000${fences.length - 1}\u0000`;
  });
  text = text.replace(/^#{1,6}\s+(.+)$/gm, "*$1*");
  text = text.replace(/\*\*([^*\n]+)\*\*/g, "*$1*");
  text = text.replace(/__([^_\n]+)__/g, "*$1*");
  text = text.replace(/~~([^~\n]+)~~/g, "~$1~");
  text = text.replace(/(^|[^`])`([^`\n]+)`(?!`)/g, "$1```$2```");
  text = text.replace(/^[ \t]*[*•]\s+/gm, "- ");
  text = text.replace(/^(\d+)\)\s+/gm, "$1. ");
  return text.replace(/\u0000(\d+)\u0000/g, (_match, index: string) => fences[Number(index)] ?? "");
}
