import { foldConfusables } from "./tokenTrust";

type NamedListing = { id: string; name: string };

/**
 * A listing contract name compared without case, spaces, punctuation or accents ("Auto-listing" =
 * "Autolisting"), with every character a font draws like a Latin letter folded to that letter, the
 * same way token names are compared (foldConfusables: Cyrillic "о", Greek "Ο", Cherokee, Coptic,
 * "rn" for "m"). Compatibility forms count as the letters they are drawn as, so fullwidth
 * "Ｄｅｘ２２３" is "dex223" (bounty #168, #169).
 */
export function normalizeListingName(name: string): string {
  return foldConfusables(name).replace(/[^a-z0-9]/g, "");
}

/**
 * Every key a listing name is reserved under: with compatibility folding and without it. Folding
 * spells some symbols out as letters ("™" becomes "TM"), so "Dex223 Core Autolisting™" reduces to
 * "...autolistingtm" with it and to "...autolisting" without. A name is an official one if either
 * key matches.
 */
export function listingNameKeys(name: string): string[] {
  const keys = [
    normalizeListingName(name),
    foldConfusables(name, { compatibility: false }).replace(/[^a-z0-9]/g, ""),
  ];
  return keys.filter((key, i) => key && keys.indexOf(key) === i);
}

/**
 * Listing contracts in the order the token-listing pages show them.
 *
 * Any contract can register in the AutoListingsRegistry under any name, and the subgraph returns
 * contracts ordered by address. So the official lists (the ones the swap page reads) always come
 * first, whatever their address, and a contract that is not official but uses an official list's
 * name is left out: it can only be there to take a listing fee meant for Dex223's list.
 * `reservedNames` keeps the official names reserved even while the official lists themselves have
 * not loaded.
 */
export function orderListingContracts<T extends NamedListing>(
  officialIds: readonly string[],
  official: readonly T[],
  others: readonly T[],
  reservedNames: readonly string[] = [],
): T[] {
  const ids = officialIds.map((id) => id.toLowerCase());
  const officialSorted = ids
    .map((id) => official.find((listing) => listing.id.toLowerCase() === id))
    .filter((listing): listing is T => Boolean(listing));
  const officialNames = new Set(
    [...reservedNames, ...officialSorted.map((listing) => listing.name)].flatMap(listingNameKeys),
  );

  const rest = others.filter(
    (listing) =>
      !ids.includes(listing.id.toLowerCase()) &&
      !listingNameKeys(listing.name).some((key) => officialNames.has(key)),
  );
  return [...officialSorted, ...rest];
}
