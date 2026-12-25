import { BorshAccountsCoder, Idl } from "@anchor-lang/core";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { Keypair, PublicKey } from "@solana/web3.js";
import BN from "bn.js";
import VirtualCurveIDL from "../../target/idl/dynamic_bonding_curve.json";
import { createMeteoraMetadata } from "../instructions/meteoraMigration";
import {
  deriveMigrationMetadataAddress,
  derivePoolAuthority,
} from "./accounts";
import { createDammProgram } from "./common";
import { DAMM_PROGRAM_ID } from "./constants";
import { getVirtualPool } from "./fetcher";
import { LiteSVM } from "./litesvmCompat";
import { createToken, mintSplTokenTo } from "./token";
import {
  DammV1Config,
  LockEscrow,
  MeteoraDammMigrationMetadata,
  VirtualCurveProgram,
} from "./types";

export const METEORA_DAMM_MIGRATION_OPTION = 0;

const CREATED_POOL_PROGRESS = 3;

// This coder keeps the field names of the IDL. The coder of the Anchor `Program` changes them to camelCase,
// so `padding_0` and `_padding_0` of MeteoraDammMigrationMetadata get the same name and it cannot encode that account.
const accountsCoder = new BorshAccountsCoder(VirtualCurveIDL as Idl);

type LpAmounts = Pick<
  MeteoraDammMigrationMetadata,
  | "partnerLockedLiquidity"
  | "partnerLiquidity"
  | "creatorLockedLiquidity"
  | "creatorLiquidity"
>;

type LpStatusFlags = Pick<
  MeteoraDammMigrationMetadata,
  | "partnerLockedStatus"
  | "creatorLockedStatus"
  | "partnerClaimStatus"
  | "creatorClaimStatus"
>;

// The LP split that a DAMM v1 migration wrote into the migration metadata.
// A status flag is 1 once that share was locked or claimed. Flags that are left out are 0.
export type MigratedMeteoraDammLp = LpAmounts & Partial<LpStatusFlags>;

// 8 bytes disc + 32 bytes quote_mint + 32 bytes fee_claimer + 32 bytes leftover_receiver
// + 80 bytes pool_fees + 16 bytes partner_liquidity_vesting_info
// + 16 bytes creator_liquidity_vesting_info + 14 bytes padding_0 + 2 bytes padding_1
// + 1 byte collect_fee_mode
const CONFIG_MIGRATION_OPTION_OFFSET =
  8 + 32 + 32 + 32 + 80 + 16 + 16 + 14 + 2 + 1;

// migration_option, activation_type and token_decimal are 1 byte each
const CONFIG_VERSION_OFFSET = CONFIG_MIGRATION_OPTION_OFFSET + 3;

// Overwrite a config's migration option with the deprecated DAMM v1 option.
// The version becomes 0 because every DAMM v1 config was created before the version field was added
export function setDeprecatedMeteoraDammConfig(
  svm: LiteSVM,
  config: PublicKey
) {
  const account = svm.getAccount(config);
  if (!account) {
    throw new Error(`Config ${config.toBase58()} does not exist`);
  }

  const data = Buffer.from(account.data);
  if (data.length <= CONFIG_VERSION_OFFSET) {
    throw new Error(
      `Config ${config.toBase58()} is too small to hold a migration option and a version`
    );
  }
  data.writeUInt8(
    METEORA_DAMM_MIGRATION_OPTION,
    CONFIG_MIGRATION_OPTION_OFFSET
  );
  data.writeUInt8(0, CONFIG_VERSION_OFFSET);

  svm.setAccount(config, {
    data: new Uint8Array(data),
    executable: account.executable,
    lamports: account.lamports,
    owner: account.owner,
  });
}

// Puts a pool into the state that `migrate_meteora_damm` left behind before it was deprecated.
// The pool must have completed its curve, on a config changed by setDeprecatedMeteoraDammConfig.
// The pool's base and quote vaults are not changed, so they still hold the tokens that a real migration moved out.
// Returns the mint that stands in for the DAMM v1 LP mint. Every call creates a new one.
export async function setMigratedMeteoraDammPool(
  svm: LiteSVM,
  program: VirtualCurveProgram,
  payer: Keypair,
  virtualPool: PublicKey,
  lp: MigratedMeteoraDammLp
): Promise<PublicKey> {
  const migrationMetadata = deriveMigrationMetadataAddress(virtualPool);
  if (!svm.getAccount(migrationMetadata)) {
    await createMeteoraMetadata(svm, program, {
      payer,
      virtualPool,
      config: getVirtualPool(svm, program, virtualPool).config,
    });
  }

  const lpMint = createToken(svm, payer, payer.publicKey);
  const totalLp = lp.partnerLockedLiquidity
    .add(lp.partnerLiquidity)
    .add(lp.creatorLockedLiquidity)
    .add(lp.creatorLiquidity);
  mintSplTokenTo(
    svm,
    payer,
    lpMint,
    payer,
    derivePoolAuthority(),
    BigInt(totalLp.toString())
  );

  await updateDbcAccount(
    svm,
    migrationMetadata,
    "MeteoraDammMigrationMetadata",
    {
      lp_mint: lpMint,
      partner_locked_liquidity: lp.partnerLockedLiquidity,
      partner_liquidity: lp.partnerLiquidity,
      creator_locked_liquidity: lp.creatorLockedLiquidity,
      creator_liquidity: lp.creatorLiquidity,
      partner_locked_status: lp.partnerLockedStatus ?? 0,
      creator_locked_status: lp.creatorLockedStatus ?? 0,
      partner_claim_status: lp.partnerClaimStatus ?? 0,
      creator_claim_status: lp.creatorClaimStatus ?? 0,
    }
  );
  await updateDbcAccount(svm, virtualPool, "VirtualPool", {
    pool_state: {
      ...decodeDbcAccount(svm, virtualPool, "VirtualPool").pool_state,
      migration_progress: CREATED_POOL_PROGRESS,
      is_migrated: 1,
    },
  });

  return lpMint;
}

// Writes a DAMM v1 config that only the given authority can create pools with, and returns its address.
// DAMM v1 no longer creates configs, so the account is written directly.
export async function setMeteoraDammConfig(
  svm: LiteSVM,
  poolCreatorAuthority: PublicKey
): Promise<PublicKey> {
  const configState: DammV1Config = {
    poolFees: {
      tradeFeeNumerator: new BN(250),
      tradeFeeDenominator: new BN(100_000),
      protocolTradeFeeNumerator: new BN(10),
      protocolTradeFeeDenominator: new BN(100_000),
    },
    activationDuration: new BN(0),
    vaultConfigKey: PublicKey.default,
    poolCreatorAuthority,
    activationType: 0,
    partnerFeeNumerator: new BN(0),
    padding: Array(219).fill(0),
  };
  const data = await createDammProgram().coder.accounts.encode(
    "config",
    configState
  );
  const [config] = PublicKey.findProgramAddressSync(
    [Buffer.from("config"), new BN(1).toBuffer("le", 8)],
    DAMM_PROGRAM_ID
  );

  svm.setAccount(config, {
    data: new Uint8Array(data),
    executable: false,
    lamports: Number(svm.getRent().minimumBalance(BigInt(data.length))),
    owner: DAMM_PROGRAM_ID,
  });

  return config;
}

// Writes the DAMM v1 lock escrow of an owner who created it before DAMM v1 deprecated `create_lock_escrow`.
// The account holds what `create_lock_escrow` wrote, with nothing locked yet.
// DAMM v1 no longer creates lock escrows, so the account is written directly.
export async function setMeteoraDammLockEscrow(
  svm: LiteSVM,
  pool: PublicKey,
  lpMint: PublicKey,
  owner: PublicKey
) {
  const [lockEscrow, bump] = PublicKey.findProgramAddressSync(
    [Buffer.from("lock_escrow"), pool.toBuffer(), owner.toBuffer()],
    DAMM_PROGRAM_ID
  );
  const lockEscrowState: LockEscrow = {
    pool,
    owner,
    escrowVault: getAssociatedTokenAddressSync(lpMint, lockEscrow, true),
    bump,
    totalLockedAmount: new BN(0),
    lpPerToken: new BN(0),
    unclaimedFeePending: new BN(0),
    aFee: new BN(0),
    bFee: new BN(0),
  };
  const data = await createDammProgram().coder.accounts.encode(
    "lockEscrow",
    lockEscrowState
  );

  svm.setAccount(lockEscrow, {
    data: new Uint8Array(data),
    executable: false,
    lamports: Number(svm.getRent().minimumBalance(BigInt(data.length))),
    owner: DAMM_PROGRAM_ID,
  });
}

function decodeDbcAccount(
  svm: LiteSVM,
  address: PublicKey,
  accountName: string
) {
  return accountsCoder.decode(
    accountName,
    Buffer.from(svm.getAccount(address).data)
  );
}

async function updateDbcAccount(
  svm: LiteSVM,
  address: PublicKey,
  accountName: string,
  changes: object
) {
  const data = await accountsCoder.encode(accountName, {
    ...decodeDbcAccount(svm, address, accountName),
    ...changes,
  });
  svm.setAccount(address, {
    ...svm.getAccount(address),
    data: new Uint8Array(data),
  });
}
