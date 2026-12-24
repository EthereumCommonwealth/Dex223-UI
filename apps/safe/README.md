# DEX223 Protocol Safe

The app the four owners use to propose, check, sign and execute transactions of the protocol Safe
(Safe 1.4.1, 3 of 4). Design: page "33 Protocol Safe" in the DEX223 Figma file.

It is a set of static files. There is no server, account, database, analytics or third-party script.
A proposal and its signatures travel in the part of a link after `#`, which browsers do not send to
the host.

## What it guarantees

- **Nothing in a link is believed.** Titles, impact and descriptions are worked out from the call
  data. A function that is not in `src/config/contracts.ts` cannot be signed. Neither can
  delegatecall, gas refunds, extra bytes, or Safe modules, guards and handlers.
- **At least two nodes have to agree.** Every answer comes from separate companies' nodes and has to
  be identical. A missing or different answer turns signing off.
- **Only the published Safe counts.** Its code, owners, threshold, modules, guard and handler are
  compared with `PINS` in `src/config/network.ts` before each signature.
- **Nothing can be hidden in the Safe's setup.** Its address has to follow from the original owners
  (`created` in `PINS`). A Safe whose setup ran other code, which could enable a module that the
  Safe's own lists leave out, has a different address and is refused.
- **Signatures are checked** by recovering the signer, including the user's own.
- **The browser is locked down** by the policy in `vercel.json`: own scripts only, and connections
  only to the listed nodes.

It cannot protect an owner from a compromised computer or a changed copy of this app. That is why it
shows the hashes to compare on a hardware wallet, and why every owner should do that.

## First use

1. Open **Create the Safe**, enter the four owner addresses, and create it.
2. Add the text it shows to `PINS` by pull request. Before it is merged, every owner enters the four
   addresses on the **Create the Safe** page and checks that it shows the same Safe address.
3. Every owner signs a **Test signing** proposal, and one is executed.
4. Only then hand contracts over (`scripts/handover-factory-to-safe.ts` in the contracts repository).

After replacing an owner or changing the threshold, signing stays off until `owners` and
`threshold` in `PINS` are updated. `created` never changes.

## Commands

| Command                | What it does                                                        |
| ---------------------- | ------------------------------------------------------------------- |
| `yarn dev`             | Builds and serves the app on this computer                          |
| `yarn build`           | Builds `dist/` and prints a checksum of every file                  |
| `yarn test`            | Unit tests                                                          |
| `node test.mjs --fork` | Life of a Safe on a local copy of Sepolia. Needs Foundry's `anvil`. |

To try the interface with test wallets: run `anvil --fork-url <Sepolia node> --port 18545`, create
the Safe, and serve with `SAFE_TEST_NETWORK=tests/network.fork.ts node build.mjs --serve`.

To check a deployed copy, build the same commit and compare `checksums.txt` with the files it serves.
