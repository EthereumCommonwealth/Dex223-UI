import { Hash } from "viem";
import { create } from "zustand";

import type { MarginRevert } from "@/functions/marginRevert";
import type { Currency } from "@/sdk_bi/entities/currency";

export enum PositionCloseStatus {
  INITIAL,

  PENDING_CLOSE,
  LOADING_CLOSE,
  ERROR_CLOSE,

  SUCCESS,
}

export type PositionCloseState = {
  status: PositionCloseStatus;
  hash?: Hash;
  /** The dialog is open and shows this close. */
  isShown?: boolean;
  /** Why the close failed. */
  revert?: MarginRevert;
  /** What the close was sent with: the wallet can change before it is mined. */
  autoWithdraw?: boolean;
  /**
   * What the chain reports after the close: sent to the wallet that closed, or left in the contract
   * without `autoWithdraw`. Undefined when that could not be read.
   */
  assets?: { asset: Currency; balance: bigint }[];
};

const NOT_CLOSING: PositionCloseState = { status: PositionCloseStatus.INITIAL };

export const getCloseKey = (chainId: number, positionId: number | string) =>
  `${chainId}-${positionId}`;

/** One record per position, so a close keeps its own state while another position is closed. */
export const usePositionCloseStore = create<{
  closes: Record<string, PositionCloseState>;
  /** Starts a new record. */
  startClose: (key: string, close: PositionCloseState) => void;
  updateClose: (key: string, changes: Partial<PositionCloseState>) => void;
}>((set) => ({
  closes: {},
  startClose: (key, close) => set((s) => ({ closes: { ...s.closes, [key]: close } })),
  updateClose: (key, changes) =>
    set((s) => ({
      closes: { ...s.closes, [key]: { ...(s.closes[key] ?? NOT_CLOSING), ...changes } },
    })),
}));

export const usePositionCloseState = (key: string) =>
  usePositionCloseStore((s) => s.closes[key] ?? NOT_CLOSING);
