// The fields address a position. The frozen object issued by the store identifies one publication.
export interface ContributionEntry {
  readonly installation: string;
  readonly key: string;
}

// Borrow by address even when the caller supplies a copy or a previous publication.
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
