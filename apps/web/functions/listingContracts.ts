import { toLatinSkeleton } from "./tokenTrust";

type NamedListing = { id: string; name: string };

function reduceListingName(name: string): string {
  return toLatinSkeleton(toLatinSkeleton(name).toLowerCase()).replace(/[^a-z0-9]/g, "");
}

/**
 * A listing contract name compared without case, spaces or punctuation ("Auto-listing" = "Autolisting").
 * NFKC first, so fullwidth letters ("Ｄｅｘ２２３") count as the letters they are drawn as instead of
 * being deleted, and letters of other scripts that are drawn like Latin ones (Cyrillic "о", Greek
 * "Ο") count as those Latin letters (bounty #168, #169).
 */
export function normalizeListingName(name: string): string {
  return reduceListingName(name.normalize("NFKC"));
}

/**
 * Every key a listing name is reserved under: with NFKC and without it. NFKC spells some symbols out
 * as letters ("™" becomes "TM"), so "Dex223 Core Autolisting™" reduces to "...autolistingtm" with
 * NFKC and to "...autolisting" without it. A name is an official one if either key matches.
 */
export function listingNameKeys(name: string): string[] {
  const keys = [normalizeListingName(name), reduceListingName(name)];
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
