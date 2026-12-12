// A contribution is identified by the Installation that added it and its key within that Installation.
export interface ContributionEntry {
  readonly installation: string;
  readonly key: string;
}

// Entries are data, so a copy or an entry from another realm names the same contribution.
export function captureContributionEntry(input: ContributionEntry): ContributionEntry {
  if (!input || typeof input !== "object")
    throw new TypeError("Contribution entry must be an object with installation and key");
  const { installation, key } = input;
  if (typeof installation !== "string" || typeof key !== "string")
    throw new TypeError("Contribution entry installation and key must be strings");
  return Object.freeze({ installation, key });
}

export function describeContribution({ installation, key }: ContributionEntry) {
  return `'${key}' from Installation '${installation}'`;
}
