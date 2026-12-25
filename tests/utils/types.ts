import { DynamicBondingCurve } from "../../target/types/dynamic_bonding_curve";
import { DynamicVault as Vault } from "./idl/dynamic_vault";
import { Amm as DynamicAmm } from "../utils/idl/dynamic_amm";
import { IdlAccounts, IdlTypes, Program } from "@anchor-lang/core";
import { CpAmm as DammV2 } from "./idl/damm_v2";
import { Amm as DammV1 } from "./idl/dynamic_amm";

export type VirtualCurveProgram = Program<DynamicBondingCurve>;

export type Pool = IdlAccounts<DynamicBondingCurve>["virtualPool"]["poolState"];
export type PoolConfig = IdlAccounts<DynamicBondingCurve>["poolConfig"];
export type PartnerMetadata =
  IdlAccounts<DynamicBondingCurve>["partnerMetadata"];
export type VirtualPoolMetadata =
  IdlAccounts<DynamicBondingCurve>["virtualPoolMetadata"];
export type ClaimFeeOperator =
  IdlAccounts<DynamicBondingCurve>["claimFeeOperator"];
export type MeteoraDammMigrationMetadata =
  IdlAccounts<DynamicBondingCurve>["meteoraDammMigrationMetadata"];
export type TransferHookAccountsInfo =
  IdlTypes<DynamicBondingCurve>["transferHookAccountsInfo"];
export type LockEscrow = IdlAccounts<DynamicAmm>["lockEscrow"];
export type DammV1Pool = IdlAccounts<DammV1>["pool"];
export type DammV1Config = IdlAccounts<DammV1>["config"];
export type DammV2Pool = IdlAccounts<DammV2>["pool"];
export type DynamicVault = IdlAccounts<Vault>["vault"];
export type BorshFeeTimeScheduler = IdlTypes<DammV2>["borshFeeTimeScheduler"];
export type PodAlignedFeeTimeScheduler =
  IdlTypes<DammV2>["podAlignedFeeTimeScheduler"];
export type PodAlignedFeeMarketCapScheduler =
  IdlTypes<DammV2>["podAlignedFeeMarketCapScheduler"];

export const AccountsType = {
  TransferHookBase: {
    transferHookBase: {},
  },
  TransferHookBaseReferral: {
    transferHookBaseReferral: {},
  },
};
