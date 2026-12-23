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
 * What the close was sent with. The result view reads this, because the position reloads and the
 * wallet can change once the close is mined.
 */
export type SubmittedClose = {
  autoWithdraw: boolean;
  assets: { asset: Currency; balance: bigint }[];
};

export const useSubmittedCloseStore = create<{
  submitted?: SubmittedClose;
  setSubmitted: (submitted: SubmittedClose) => void;
}>((set) => ({
  submitted: undefined,
  setSubmitted: (submitted) => set({ submitted }),
}));
