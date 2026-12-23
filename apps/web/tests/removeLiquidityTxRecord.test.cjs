const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");

const root = path.join(__dirname, "..");
const src = fs.readFileSync(
  path.join(root, "app/[locale]/remove/[tokenId]/hooks/useRemoveLiquidity.ts"),
  "utf8",
);

test("useRemoveLiquidity records decreaseLiquidity ABI instead of ERC20 approve ABI", () => {
  assert.doesNotMatch(src, /getAbiItem\(\{\s*name:\s*"approve",\s*abi:\s*ERC20_ABI\s*\}\)/);
  assert.match(
    src,
    /getAbiItem\(\{\s*name:\s*"decreaseLiquidity",\s*abi:\s*NONFUNGIBLE_POSITION_MANAGER_ABI,?\s*\}\)/,
  );
});

test("useRemoveLiquidity aligns minimumAmounts.amount0/amount1 with pool token0/token1 decimals", () => {
  assert.match(src, /tokenA\.wrapped\.equals\(position\.pool\.token0\.wrapped\)/);
  assert.match(src, /formatUnits\(BigInt\(minimumAmounts\.amount0\.toString\(\)\),\s*currency0\.decimals\)/);
  assert.match(src, /formatUnits\(BigInt\(minimumAmounts\.amount1\.toString\(\)\),\s*currency1\.decimals\)/);
});
