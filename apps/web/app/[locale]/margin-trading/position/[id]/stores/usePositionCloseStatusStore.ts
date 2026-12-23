import { create } from "zustand";

import { Currency } from "@/sdk_bi/entities/currency";
import { createOperationStatusStore } from "@/stores/factories/createOperationStatusStore";

export enum PositionCloseStatus {
  INITIAL,

  PENDING_CLOSE,
  LOADING_CLOSE,
  ERROR_CLOSE,

  SUCCESS,
}

export enum SwapError {
  OUT_OF_GAS,
  UNKNOWN,
}

export const usePositionCloseStatusStore = createOperationStatusStore({
  initialStatus: PositionCloseStatus.INITIAL,
  operations: ["positionClose"],
  errorType: SwapError.UNKNOWN,
});

/**
 * The close the status above belongs to. The result view reads this, because the position reloads
 * and the wallet can change once the close is mined. `assets` is what the chain reports after it:
 * sent to the wallet that closed, or left in the contract without `autoWithdraw`. Undefined when
 * that could not be read.
 */
export type SubmittedClose = {
  positionId: number;
  autoWithdraw: boolean;
  assets?: { asset: Currency; balance: bigint }[];
};

export const useSubmittedCloseStore = create<{
  submitted?: SubmittedClose;
  setSubmitted: (submitted: SubmittedClose) => void;
}>((set) => ({
  submitted: undefined,
  setSubmitted: (submitted) => set({ submitted }),
}));
