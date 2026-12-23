/**
 * Amount shown on the ERC-223 deposit step: what is still missing, or, when enough is already
 * deposited, the amount this step needs. The ERC-20 approve step reads the same way.
 */
export function depositStepAmount(needed: bigint, deposited: bigint | undefined): bigint {
  const already = deposited ?? BigInt(0);
  return already >= needed ? needed : needed - already;
}
