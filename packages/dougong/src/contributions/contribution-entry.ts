// A contribution is identified by the Installation that added it and its key within that Installation.
export interface ContributionEntry {
  readonly installation: string;
  readonly key: string;
}

export interface CapturedContributionEntry {
  readonly entry: ContributionEntry;
  readonly id: string;
}

// Entries are data, so a copy or an entry from another realm names the same contribution.
export function captureContributionEntry(value: unknown): CapturedContributionEntry {
  const input = value as Partial<Record<keyof ContributionEntry, unknown>> | null;
  if (!input || typeof input !== "object")
    throw new TypeError("Contribution entry must be an object with installation and key");
  const { installation, key } = input;
  if (typeof installation !== "string" || typeof key !== "string")
    throw new TypeError("Contribution entry installation and key must be strings");
  return { entry: Object.freeze({ installation, key }), id: contributionId(installation, key) };
}

export function describeContribution({ installation, key }: ContributionEntry) {
  return `'${key}' from Installation '${installation}'`;
}

// Escaping prevents different Installation/key pairs from producing the same internal id.
function contributionId(installation: string, key: string) {
  return `${escapeIdPart(installation)}/${escapeIdPart(key)}`;
}

function escapeIdPart(value: string) {
  return value.replaceAll("%", "%25").replaceAll("/", "%2F");
}
