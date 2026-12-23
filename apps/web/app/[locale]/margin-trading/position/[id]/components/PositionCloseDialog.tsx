import Alert from "@repo/ui/alert";
import clsx from "clsx";
import { useTranslations } from "next-intl";
import React, { useEffect, useMemo, useState } from "react";
import { formatEther, formatGwei, formatUnits, isAddress } from "viem";
import { useAccount, useSimulateContract } from "wagmi";

import { useOpenMarginSwapForPosition } from "@/app/[locale]/margin-swap/hooks/useOpenMarginSwapForPosition";
import MarginGasSettings from "@/app/[locale]/margin-trading/components/MarginGasSettings";
import MarginRevertReason from "@/app/[locale]/margin-trading/components/MarginRevertReason";
import { SimpleInfoBlock } from "@/app/[locale]/margin-trading/components/widgets/OrderInfoBlock";
import { getPositionClosePayout } from "@/app/[locale]/margin-trading/helpers/positionErc223";
import usePositionClose from "@/app/[locale]/margin-trading/position/[id]/hooks/usePositionClose";
import usePositionStatus from "@/app/[locale]/margin-trading/position/[id]/hooks/usePositionStatus";
import {
  PositionCloseStatus,
  usePositionCloseStatusStore,
  useSubmittedCloseStore,
} from "@/app/[locale]/margin-trading/position/[id]/stores/usePositionCloseStatusStore";
import { MarginPosition } from "@/app/[locale]/margin-trading/types";
import SwapDetailsRow from "@/app/[locale]/swap/components/SwapDetailsRow";
import DialogHeader from "@/components/atoms/DialogHeader";
import DrawerDialog from "@/components/atoms/DrawerDialog";
import EmptyStateIcon from "@/components/atoms/EmptyStateIcon";
import { InputSize } from "@/components/atoms/Input";
import Svg from "@/components/atoms/Svg";
import TextField, { InputLabel } from "@/components/atoms/TextField";
import Button, { ButtonColor, ButtonSize } from "@/components/buttons/Button";
import RadioButton from "@/components/buttons/RadioButton";
import Erc223ReceiveWarning from "@/components/common/Erc223ReceiveWarning";
import OperationStepRow, {
  OperationRows,
  operationStatusToStepStatus,
  OperationStepStatus,
} from "@/components/common/OperationStepRow";
import { MARGIN_MODULE_ABI } from "@/config/abis/marginModule";
import { isMarginDeployed } from "@/config/modules";
import { IconName } from "@/config/types/IconName";
import { formatFloat } from "@/functions/formatFloat";
import { getMarginRevertCode } from "@/functions/marginRevert";
import useCanReceiveERC223 from "@/hooks/useCanReceiveERC223";
import useCurrentChainId from "@/hooks/useCurrentChainId";
import { MARGIN_TRADING_ADDRESS } from "@/sdk_bi/addresses";
import { getTokenAddressForStandard } from "@/sdk_bi/standard";
import { useMarginRevertStore } from "@/stores/useMarginRevertStore";

type StepTextMap = {
  [key in OperationStepStatus]: string;
};

type OperationStepConfig = {
  iconName: IconName;
  textMap: StepTextMap;
  pending: PositionCloseStatus;
  loading: PositionCloseStatus;
  error: PositionCloseStatus;
};

const closePositionSteps: OperationStepConfig[] = [
  {
    iconName: "closed",
    pending: PositionCloseStatus.PENDING_CLOSE,
    loading: PositionCloseStatus.LOADING_CLOSE,
    error: PositionCloseStatus.ERROR_CLOSE,
    textMap: {
      [OperationStepStatus.IDLE]: "Close margin position",
      [OperationStepStatus.AWAITING_SIGNATURE]: "Close margin position",
      [OperationStepStatus.LOADING]: "Closing margin position",
      [OperationStepStatus.STEP_COMPLETED]: "Margin position closed successfully",
      [OperationStepStatus.STEP_FAILED]: "Failed to close margin position",
      [OperationStepStatus.OPERATION_COMPLETED]: "Withdrawn funds",
    },
  },
];

function PositionCloseActionButton({
  position,
  status,
  autoWithdraw,
  feeBlocked,
}: {
  position: MarginPosition;
  status: PositionCloseStatus;
  autoWithdraw: boolean;
  feeBlocked: boolean;
}) {
  const t = useTranslations("Margin");
  const tSwap = useTranslations("Swap");
  const { handlePositionClose } = usePositionClose({
    position,
    autoWithdraw,
  });
  const submitted = useSubmittedCloseStore((s) => s.submitted);

  const { positionCloseHash } = usePositionCloseStatusStore();

  if (status !== PositionCloseStatus.INITIAL) {
    return (
      <OperationRows>
        {closePositionSteps.map((step, index) => (
          <OperationStepRow
            key={index}
            iconName={step.iconName}
            hash={[positionCloseHash][index]}
            statusTextMap={
              submitted?.autoWithdraw === false
                ? {
                    ...step.textMap,
                    [OperationStepStatus.OPERATION_COMPLETED]:
                      step.textMap[OperationStepStatus.STEP_COMPLETED],
                  }
                : step.textMap
            }
            status={operationStatusToStepStatus({
              currentStatus: status,
              orderedSteps: closePositionSteps.flatMap((s) => [s.pending, s.loading, s.error]),
              stepIndex: index,
              pendingStep: step.pending,
              loadingStep: step.loading,
              errorStep: step.error,
              successStep: PositionCloseStatus.SUCCESS,
            })}
            isFirstStep={index === 0}
          />
        ))}
      </OperationRows>
    );
  }

  if (feeBlocked) {
    return (
      <>
        <Erc223ReceiveWarning className="mb-4" />
        <Button disabled fullWidth>
          {tSwap("wallet_cannot_receive_erc223")}
        </Button>
      </>
    );
  }

  return (
    <Button onClick={() => handlePositionClose()} fullWidth>
      {t("close_margin_position")}
    </Button>
  );
}

enum ActionWithAssets {
  RETURN_TO_CONTRACT,
  SEND_TO_ADDRESS,
}

export default function PositionCloseDialog({
  isOpen,
  setIsOpen,
  position,
}: {
  isOpen: boolean;
  setIsOpen: (isOpen: boolean) => void;
  position: MarginPosition;
}) {
  const t = useTranslations("Margin");
  const { address } = useAccount();
  const openMarginSwap = useOpenMarginSwapForPosition();
  const { status: lastStatus } = usePositionCloseStatusStore();
  const submitted = useSubmittedCloseStore((s) => s.submitted);
  // The store holds the last submitted close, which can be another position's.
  const status = submitted?.positionId === position.id ? lastStatus : PositionCloseStatus.INITIAL;

  // A finished close is cleared when the dialog closes, so the next one starts fresh and a failed
  // close can be tried again.
  useEffect(() => {
    if (!isOpen) return;
    return () => {
      setTimeout(() => {
        const store = usePositionCloseStatusStore.getState();
        if (
          store.status === PositionCloseStatus.SUCCESS ||
          store.status === PositionCloseStatus.ERROR_CLOSE
        ) {
          store.setStatus(PositionCloseStatus.INITIAL);
        }
      }, 400);
    };
  }, [isOpen]);

  const isInitialStatus = useMemo(() => status === PositionCloseStatus.INITIAL, [status]);
  const isFinalStatus = useMemo(
    () => status === PositionCloseStatus.SUCCESS || status === PositionCloseStatus.ERROR_CLOSE,
    [status],
  );
  const isLoadingStatus = useMemo(
    () => !isInitialStatus && !isFinalStatus,
    [isFinalStatus, isInitialStatus],
  );

  const [addressForAssets, setAddressForAssets] = useState<string>(position.owner);
  const { expectedBalance, actualBalance } = usePositionStatus(position);

  const { autoWithdraw, feeBlocked } = getPositionClosePayout(position, {
    ownerCanReceive: useCanReceiveERC223(position.owner),
    closerCanReceive: useCanReceiveERC223(address),
  });
  const actionWithAssets = autoWithdraw
    ? ActionWithAssets.SEND_TO_ADDRESS
    : ActionWithAssets.RETURN_TO_CONTRACT;

  const positionOwnerReceive = useMemo(() => {
    const result: typeof position.assetsWithBalances = [];

    if (!expectedBalance) {
      return;
    }

    for (const item of position.assetsWithBalances) {
      const isLenderToken = item.asset.equals(position.order.baseAsset);
      const isFeeToken = item.asset.equals(position.order.liquidationRewardAsset);

      let balance = BigInt(item?.balance ?? 0n);

      if (isLenderToken) {
        balance -= expectedBalance;
        // When the base asset alone doesn't cover the debt, the contract sells other holdings
        // first; this estimate doesn't model that sale, so never show a negative amount.
        if (balance < BigInt(0)) balance = BigInt(0);
      }

      // The fee is paid to the wallet, never kept in the contract with the other assets.
      if (isFeeToken && autoWithdraw) {
        balance += position.order.liquidationRewardAmount.value;
      }

      result.push({ asset: item.asset, balance });
    }

    const hasFeeToken = result.some((item) =>
      item.asset.equals(position.order.liquidationRewardAsset),
    );

    if (!hasFeeToken && autoWithdraw && position.order.liquidationRewardAsset) {
      result.push({
        asset: position.order.liquidationRewardAsset,
        balance: position.order.liquidationRewardAmount.value,
      });
    }

    return autoWithdraw ? result : result.filter(({ balance }) => balance);
  }, [position, expectedBalance, autoWithdraw]);

  // positionClose sells the position's other holdings until the debt is covered
  // (Dex223MarginModule.positionClose -> _settle), for the borrower and for the lender after
  // maturity. So the dialog asks the contract instead of comparing only the base asset balance with
  // the debt, and shows "not enough to close" only when the close would revert MM31. The borrower
  // used to be sent to Margin swap even when the sale would have covered the debt.
  const chainId = useCurrentChainId();
  const isOwner = address?.toLowerCase() === position.owner.toLowerCase();
  const closeRevert = useMarginRevertStore((s) => s.reverts.close);
  const { error: closeSimulationError, isSuccess: closeSimulates } = useSimulateContract({
    abi: MARGIN_MODULE_ABI,
    address: MARGIN_TRADING_ADDRESS[chainId],
    functionName: "positionClose",
    args: [BigInt(position.id), autoWithdraw],
    account: address,
    query: { enabled: isOpen && !!address && isMarginDeployed(chainId) },
  });
  const holdingsFallShort = getMarginRevertCode(closeSimulationError) === "MM31";
  // While the simulation loads, the borrower's view keeps the old base-asset comparison; the lender's
  // view shows the close (it simulates again before sending). Any other revert also shows the close
  // view, which explains the reason when the user tries.
  const contractCanClose =
    !holdingsFallShort && (closeSimulates || !isOwner || Boolean(closeSimulationError));

  const baseAssetAmount = useMemo(() => {
    if (position.assetAddresses?.length) {
      const baseAssetAddress = getTokenAddressForStandard(
        position.order.baseAsset,
        position.order.baseAssetStandard,
      ).toLowerCase();
      return (
        position.assetAddresses.find((asset) => asset.address.toLowerCase() === baseAssetAddress)
          ?.balance ?? 0n
      );
    }

    const assetWithBalance = position.assetsWithBalances.find((asset) =>
      asset.asset.equals(position.order.baseAsset),
    );
    return assetWithBalance?.balance;
  }, [
    position.assetAddresses,
    position.assetsWithBalances,
    position.order.baseAsset,
    position.order.baseAssetStandard,
  ]);

  return (
    <DrawerDialog isOpen={isOpen} setIsOpen={setIsOpen}>
      <DialogHeader onClose={() => setIsOpen(false)} title={t("close_margin_position")} />
      <div className={clsx(" card-spacing-x card-spacing-b w-full md:w-[600px]")}>
        {contractCanClose ||
        (baseAssetAmount != null &&
          expectedBalance != null &&
          baseAssetAmount >= expectedBalance) ? (
          <>
            <div>
              {isFinalStatus && (
                <>
                  <div className="pb-1">
                    <div className="mx-auto w-[80px] h-[80px] flex items-center justify-center relative mb-5">
                      {status === PositionCloseStatus.ERROR_CLOSE && (
                        <EmptyStateIcon iconName="warning" />
                      )}

                      {status === PositionCloseStatus.SUCCESS && (
                        <>
                          <div className="w-[54px] h-[54px] rounded-full border-[7px] blur-[8px] opacity-80 border-green" />
                          <Svg
                            className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 text-green"
                            iconName={"success"}
                            size={65}
                          />
                        </>
                      )}
                    </div>

                    {status === PositionCloseStatus.SUCCESS && (
                      <div>
                        <h2 className="text-center mb-1 font-bold text-20 ">
                          {t("close_success")}
                        </h2>
                        <p className="text-center mb-1">
                          {position.loanAsset.symbol}{" "}
                          <span className="text-secondary-text">(ID: {position.id})</span>
                        </p>
                      </div>
                    )}

                    {status === PositionCloseStatus.ERROR_CLOSE && (
                      <div>
                        <h2 className="text-center mb-1 font-bold text-20 text-red-light">
                          {t("close_failed")}
                        </h2>
                        <p className="text-center mb-1">
                          {position.loanAsset.symbol}{" "}
                          <span className="text-secondary-text">(ID: {position.id})</span>
                        </p>
                      </div>
                    )}
                    <div className="my-4 border-b border-secondary-border w-full" />
                    {status === PositionCloseStatus.ERROR_CLOSE && (
                      <MarginRevertReason revert={closeRevert} />
                    )}
                  </div>
                </>
              )}
              {!isFinalStatus && (
                <>
                  <div className="flex flex-col">
                    <div className="pt-4 px-5 pb-5 bg-tertiary-bg rounded-3">
                      <InputLabel
                        label={autoWithdraw ? t("you_will_receive") : t("will_stay_in_contract")}
                        inputSize={InputSize.LARGE}
                        tooltipText={
                          autoWithdraw
                            ? t("you_will_receive_tooltip")
                            : t("will_stay_in_contract_tooltip")
                        }
                      />
                      <div className="flex flex-wrap gap-2 bg-quaternary-bg rounded-3 p-2">
                        {positionOwnerReceive?.map(({ asset, balance }, index) => (
                          <div
                            key={asset.wrapped.address0}
                            className="border border-primary-border py-1 px-2 rounded-2"
                          >
                            <span className="text-primary-text">
                              {balance
                                ? formatFloat(formatUnits(balance, asset.decimals))
                                : t("loading")}
                            </span>{" "}
                            {asset.symbol}
                          </div>
                        ))}
                      </div>
                    </div>

                    {isInitialStatus && (
                      <div className="px-5 py-4 bg-tertiary-bg rounded-3 flex-grow mt-5">
                        <InputLabel inputSize={InputSize.LARGE} label={t("action_with_assets")} />
                        <div className="grid grid-cols-2 gap-3">
                          {[
                            ActionWithAssets.RETURN_TO_CONTRACT,
                            ActionWithAssets.SEND_TO_ADDRESS,
                          ].map((action) => {
                            return (
                              <RadioButton
                                key={action}
                                className="w-full h-10 py-2 min-h-10"
                                isActive={actionWithAssets === action}
                                disabled={actionWithAssets !== action}
                              >
                                {
                                  {
                                    [ActionWithAssets.RETURN_TO_CONTRACT]: t("return_to_contract"),
                                    [ActionWithAssets.SEND_TO_ADDRESS]: t("send_to_address"),
                                  }[action]
                                }
                              </RadioButton>
                            );
                          })}
                        </div>
                        {actionWithAssets === ActionWithAssets.SEND_TO_ADDRESS && (
                          <div className="mt-4">
                            <TextField
                              disabled
                              value={addressForAssets}
                              onChange={(e) => {
                                setAddressForAssets(e.target.value);
                              }}
                              inputSize={InputSize.LARGE}
                              label={t("address_to_send_assets")}
                              tooltipText={t("address_to_send_tooltip")}
                              placeholder="0x..."
                              error={isAddress(addressForAssets) ? undefined : t("invalid_address")}
                            />
                          </div>
                        )}
                      </div>
                    )}
                  </div>

                  {isInitialStatus && !autoWithdraw && !feeBlocked && (
                    <div className="mt-4">
                      <Alert
                        type="warning"
                        text={isOwner ? t("close_keep_warning") : t("close_keep_warning_lender")}
                      />
                    </div>
                  )}

                  <div className="my-4">
                    {!autoWithdraw && (
                      <SwapDetailsRow
                        tooltipText={t("liquidation_fee_to_wallet_tooltip")}
                        title={t("liquidation_fee_to_wallet")}
                        value={`${formatFloat(position.order.liquidationRewardAmount.formatted)} ${position.order.liquidationRewardAsset.symbol}`}
                      />
                    )}
                    <SwapDetailsRow
                      tooltipText={t("paid_back_to_lender_tooltip")}
                      title={t("paid_back_to_lender")}
                      value={`${formatFloat(formatUnits(expectedBalance || BigInt(0), position.order.baseAsset.decimals))} ${position.loanAsset.symbol}`}
                    />
                  </div>
                  {isInitialStatus && <MarginGasSettings operation="closePosition" />}
                </>
              )}

              {!isInitialStatus && !isFinalStatus && (
                <div className="my-4 h-px bg-secondary-border w-full" />
              )}
              <PositionCloseActionButton
                position={position}
                status={status}
                autoWithdraw={autoWithdraw}
                feeBlocked={feeBlocked}
              />
            </div>
            {isFinalStatus && status === PositionCloseStatus.SUCCESS && (
              <>
                {!submitted?.autoWithdraw && (
                  <div className="mt-4">
                    <Alert
                      type="info"
                      text={isOwner ? t("close_kept_info") : t("close_kept_info_lender")}
                    />
                  </div>
                )}
                {!!submitted?.assets?.length && (
                  <div className="pt-4 px-5 pb-5 bg-tertiary-bg rounded-3 mt-4">
                    <InputLabel
                      label={
                        submitted.autoWithdraw ? t("you_received") : t("remaining_in_contract")
                      }
                      inputSize={InputSize.LARGE}
                      tooltipText={
                        submitted.autoWithdraw
                          ? t("you_received_tooltip")
                          : t("will_stay_in_contract_tooltip")
                      }
                    />
                    <div className="flex flex-wrap gap-2 bg-quaternary-bg rounded-3 p-2">
                      {submitted.assets.map(({ asset, balance }) => (
                        <div
                          key={asset.wrapped.address0}
                          className="border border-primary-border py-1 px-2 rounded-2"
                        >
                          <span className="text-primary-text">
                            {formatFloat(formatUnits(balance, asset.decimals))}
                          </span>{" "}
                          {asset.symbol}
                        </div>
                      ))}
                    </div>
                  </div>
                )}
                <div className="mt-4">
                  <SwapDetailsRow
                    tooltipText={t("paid_back_to_lender_tooltip")}
                    title={t("paid_back_to_lender_done")}
                    value={`${formatFloat(formatUnits(expectedBalance || BigInt(0), position.order.baseAsset.decimals))} ${position.loanAsset.symbol}`}
                  />
                </div>
              </>
            )}
          </>
        ) : (
          <div className="flex flex-col gap-4 text-secondary-text">
            {t("not_enough_to_close")}
            <div className="grid grid-cols-2 gap-3 mb-1">
              <SimpleInfoBlock
                title={t("expected_balance")}
                tooltipText={t("expected_balance_tooltip")}
                value={`${formatFloat(
                  formatUnits(expectedBalance || BigInt(0), position.order.baseAsset.decimals),
                )} ${position.loanAsset.symbol}`}
              />
              <SimpleInfoBlock
                title={t("loaned_currency_balance")}
                tooltipText={t("loaned_currency_balance_tooltip")}
                value={`${formatFloat(
                  formatUnits(baseAssetAmount || BigInt(0), position.order.baseAsset.decimals),
                )} ${position.loanAsset.symbol}`}
              />
            </div>
            <Alert
              type={"info"}
              text={t("go_to_margin_swap_hint", {
                amount: formatFloat(
                  formatUnits(
                    BigInt(expectedBalance || 0) - BigInt(baseAssetAmount || 0),
                    position.order.baseAsset.decimals,
                  ),
                ),
                symbol: position.loanAsset.symbol,
              })}
            />
            <div className="mt-1">
              <Button
                fullWidth
                disabled={address?.toLowerCase() !== position.owner.toLowerCase()}
                onClick={() => {
                  setIsOpen(false);
                  openMarginSwap(position);
                }}
              >
                {t("go_to_margin_swap")}
              </Button>
            </div>
          </div>
        )}
      </div>
    </DrawerDialog>
  );
}
