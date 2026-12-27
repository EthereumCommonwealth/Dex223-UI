import { Address } from "viem";
import { create } from "zustand";

// TODO: move to global and rename
export enum SwapStatus {
  INITIAL,
  PENDING_APPROVE,
  LOADING_APPROVE,
  PENDING,
  LOADING,
  SUCCESS,
  ERROR,
  APPROVE_ERROR,
}

export enum SwapError {
  OUT_OF_GAS,
  UNKNOWN,
}

interface SwapStatusStore {
  status: SwapStatus;
  approveHash: Address | undefined;
  swapHash: Address | undefined;
  errorType: SwapError;
  isReceiptUnavailable: boolean;
  // What the confirmed swap paid out. The live quote moves on once the swap settles.
  receivedAmount: string | undefined;

  setReceivedAmount: (amount: string | undefined) => void;
  setIsReceiptUnavailable: (unavailable: boolean) => void;
  setStatus: (status: SwapStatus) => void;
  setErrorType: (errorType: SwapError) => void;
  setApproveHash: (hash: Address) => void;
  setSwapHash: (hash: Address) => void;
}

export const useSwapStatusStore = create<SwapStatusStore>((set, get) => ({
  status: SwapStatus.INITIAL,
  approveHash: undefined,
  swapHash: undefined,
  errorType: SwapError.UNKNOWN,
  isReceiptUnavailable: false,
  receivedAmount: undefined,

  setReceivedAmount: (receivedAmount) => set({ receivedAmount }),
  setIsReceiptUnavailable: (isReceiptUnavailable) => set({ isReceiptUnavailable }),

  setStatus: (status) => {
    if (status === SwapStatus.INITIAL) {
      set({
        status,
        swapHash: undefined,
        approveHash: undefined,
        isReceiptUnavailable: false,
        receivedAmount: undefined,
      });
    }

    set({ status });
  },
  setErrorType: (errorType) => set({ errorType }),
  setSwapHash: (hash) => set({ swapHash: hash }),
  setApproveHash: (hash) => set({ approveHash: hash }),
}));
