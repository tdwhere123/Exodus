const MENTION_PATTERN =
  /[\p{Sc}@]|(?<=^|\s)\/(?=[^\s/]+(?:\s|$))|(?:t3|exodus)-context(?=:)|exodus_context/giu;

/** Plain text from an untrusted calendar field. Tags and mention triggers do not survive. */
export function sanitizeCalendarText(input: string, maxLength: number): string {
  let text = input.slice(0, 8_000).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "");
  text = text.replace(/<[^>]{0,400}>/g, " ");
  text = text.replace(/\s+/g, " ").trim();
  text = text.replace(MENTION_PATTERN, "$&\u2060");
  if (text.length <= maxLength) return text;
  return text.slice(0, maxLength).trimEnd();
}

export function clip(value: string, maxLength: number): string {
  return value.length <= maxLength ? value : value.slice(0, maxLength);
}
