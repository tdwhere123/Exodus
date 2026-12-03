// An agent may create a thread with neither a title nor a prompt; its name is then a placeholder
// that the first message should replace, unlike a title the caller chose.
export const placeholderThreadTitle = (parentTitle: string, index: number): string =>
  `${parentTitle} thread ${index + 1}`;

export const isPlaceholderThreadTitle = (title: string): boolean => / thread \d+$/u.test(title);

/** Surrogate-safe clip used when a prompt or title becomes a sibling thread's name. */
export const clipThreadTitle = (title: string, maxChars = 80): string => {
  if (title.length <= maxChars) return title;
  let end = maxChars - 3;
  const previous = title.charCodeAt(end - 1);
  const next = title.charCodeAt(end);
  if (previous >= 0xd800 && previous <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) {
    end -= 1;
  }
  return `${title.slice(0, end)}...`;
};
