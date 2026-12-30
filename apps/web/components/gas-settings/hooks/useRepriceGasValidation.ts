import { useMemo } from "react";
import { parseGwei } from "viem";

import { add10PercentsToBigInt } from "@/functions/addPercentsToBigInt";
import { useGlobalFees } from "@/shared/hooks/useGlobalFees";
import { GasFeeModel, IRecentTransaction } from "@/stores/useRecentTransactionsStore";

export function safeParseGwei(value: string): bigint | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const normalized = value.trim().replace(",", ".");
  if (!normalized || !/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(normalized)) {
    return undefined;
  }
  try {
    return parseGwei(normalized);
  } catch {
    return undefined;
  }
}

export default function useRepriceGasValidation({
  transaction,
  ...values
}: {
  transaction: IRecentTransaction | null;
  maxFeePerGas: string;
  maxPriorityFeePerGas: string;
  gasPrice: string;
}) {
  const { baseFee, priorityFee, gasPrice } = useGlobalFees();

  const maxFeePerGasError = useMemo(() => {
    if (transaction?.gas.model !== GasFeeModel.EIP1559 || !transaction.gas.maxFeePerGas) {
      return undefined;
    }
    const parsed = safeParseGwei(values.maxFeePerGas);
    return parsed === undefined || parsed < add10PercentsToBigInt(transaction.gas.maxFeePerGas)
      ? "You have to set at least +10% value to apply transaction speed up."
      : undefined;
  }, [transaction, values.maxFeePerGas]);

  const legacyGasPriceError = useMemo(() => {
    if (transaction?.gas.model !== GasFeeModel.LEGACY || !transaction.gas.gasPrice) {
      return undefined;
    }
    const parsed = safeParseGwei(values.gasPrice);
    return parsed === undefined || parsed < add10PercentsToBigInt(transaction.gas.gasPrice)
      ? "You have to set at least +10% value to apply transaction speed up."
      : undefined;
  }, [transaction, values.gasPrice]);

  const legacyGasPriceWarning = useMemo(() => {
    const parsed = safeParseGwei(values.gasPrice);
    return gasPrice && parsed !== undefined && parsed > gasPrice * BigInt(3)
      ? "Gas price is unnecessarily high for current network condition"
      : undefined;
  }, [gasPrice, values.gasPrice]);

  const maxFeePerGasWarning = useMemo(() => {
    const parsed = safeParseGwei(values.maxFeePerGas);
    return baseFee && parsed !== undefined && parsed > baseFee * BigInt(3)
      ? "Max fee per gas is unnecessarily high for current network condition"
      : undefined;
  }, [baseFee, values.maxFeePerGas]);

  const maxPriorityFeePerGasError = useMemo(() => {
    if (transaction?.gas.model !== GasFeeModel.EIP1559 || !transaction.gas.maxPriorityFeePerGas) {
      return undefined;
    }
    const parsed = safeParseGwei(values.maxPriorityFeePerGas);
    return parsed === undefined ||
      parsed < add10PercentsToBigInt(transaction.gas.maxPriorityFeePerGas)
      ? "You have to set at least +10% value to apply transaction speed up."
      : undefined;
  }, [transaction, values.maxPriorityFeePerGas]);

  const maxPriorityFeePerGasWarning = useMemo(() => {
    const parsed = safeParseGwei(values.maxPriorityFeePerGas);
    return priorityFee && parsed !== undefined && parsed > priorityFee * BigInt(3)
      ? "Max priority fee per gas is unnecessarily high for current network condition"
      : undefined;
  }, [priorityFee, values.maxPriorityFeePerGas]);

  return {
    maxFeePerGasError,
    maxFeePerGasWarning,
    maxPriorityFeePerGasError,
    maxPriorityFeePerGasWarning,
    legacyGasPriceError,
    legacyGasPriceWarning,
  };
}
