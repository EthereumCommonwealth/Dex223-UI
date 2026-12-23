import { Address } from "viem";
import { create } from "zustand";

export enum RemoveLiquidityStatus {
  INITIAL,
  PENDING,
  LOADING,
  SUCCESS,
  ERROR,
}

export enum RemoveLiquidityError {
  OUT_OF_GAS,
  UNKNOWN,
}

// What was confirmed in the dialog. Kept next to the status, which outlives the page too.
export type SubmittedRemoval = {
  positionKey: string;
  liquidity: string;
  amounts: [string, string];
};

interface RemoveLiquidityStatusStore {
  status: RemoveLiquidityStatus;
  hash: Address | undefined;
  errorType: RemoveLiquidityError;
  submitted: SubmittedRemoval | undefined;

  setStatus: (status: RemoveLiquidityStatus) => void;
  setHash: (hash?: Address) => void;
  setErrorType: (errorType: RemoveLiquidityError) => void;
  setSubmitted: (submitted: SubmittedRemoval) => void;
}

export const useRemoveLiquidityStatusStore = create<RemoveLiquidityStatusStore>((set, get) => ({
  status: RemoveLiquidityStatus.INITIAL,
  hash: undefined,
  errorType: RemoveLiquidityError.UNKNOWN,
  submitted: undefined,

  setStatus: (status) => {
    if (status === RemoveLiquidityStatus.INITIAL) {
      set({ status, hash: undefined });
    }

    set({ status });
  },
  setErrorType: (errorType) => set({ errorType }),
  setHash: (hash) => set({ hash }),
  setSubmitted: (submitted) => set({ submitted }),
}));
