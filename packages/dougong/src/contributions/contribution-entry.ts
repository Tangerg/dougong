import { rejectInvalidResult } from '../primitives/async-result.js';

// The fields address a position. The frozen object issued by the store identifies one publication.
export interface ContributionEntry {
  readonly installation: string;
  readonly key: string;
}

export function assertContributionEntry(entry: ContributionEntry) {
  if (
    typeof entry !== 'object'
    || typeof entry?.installation !== 'string'
    || typeof entry.key !== 'string'
  )
    rejectInvalidResult(entry, 'Contribution entry installation and key must be strings');
}

// A caller may supply an address with getters. Read them once before checking the view's binding.
export function captureContributionAddress(input: ContributionEntry): ContributionEntry {
  if (!input || typeof input !== 'object')
    throw new TypeError('Contribution entry must be an object with installation and key');
  const address = { installation: input.installation, key: input.key };
  assertContributionEntry(address);
  return address;
}

export function describeContribution({ installation, key }: ContributionEntry) {
  return `'${key}' from Installation '${installation}'`;
}
