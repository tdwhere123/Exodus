// Compare only the GT-generated English catalog, not the text of arbitrary source files.
// Native language names, user's content, translated target catalogs and search keywords
// are not scanned. Rich GT entries contain nested values, including visible text.
type Catalog = Readonly<Record<string, unknown>>;

function containsHan(value: unknown): boolean {
  if (typeof value === "string") return /\p{Script=Han}/u.test(value);
  if (Array.isArray(value)) return value.some(containsHan);
  if (value !== null && typeof value === "object") return Object.values(value).some(containsHan);
  return false;
}

export function hanSourceKeys(catalog: Catalog): string[] {
  return Object.entries(catalog)
    .filter(([, value]) => containsHan(value))
    .map(([key]) => key)
    .sort();
}

export function compareHanSourceDebt(catalog: Catalog, approvedKeys: readonly string[]) {
  const actual = hanSourceKeys(catalog);
  const approved = new Set(approvedKeys);
  const observed = new Set(actual);
  return {
    count: actual.length,
    duplicatedApproval: approved.size !== approvedKeys.length,
    unexpected: actual.filter((key) => !approved.has(key)),
    retired: approvedKeys.filter((key) => !observed.has(key)),
  };
}

// Ratchet the reviewed allowance against its actual base, independently of
// whether the current allowance and catalog already agree.
export function addedHanSourceDebtKeys(
  previous: readonly string[],
  current: readonly string[],
): string[] {
  const approved = new Set(previous);
  return current.filter((key) => !approved.has(key));
}
