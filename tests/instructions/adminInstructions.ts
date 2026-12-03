import { TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { AccountMeta, Keypair, PublicKey, Transaction } from "@solana/web3.js";
import { LiteSVM } from "../utils/litesvmCompat";
import {
  getConfig,
  getVirtualPool,
  sendTransactionMaybeThrow,
  TREASURY,
} from "../utils";
import {
  deriveOperatorAddress,
  derivePoolAuthority,
  deriveTokenBadgeAddress,
} from "../utils/accounts";
import { Pool, PoolConfig, VirtualCurveProgram } from "../utils/types";
import BN from "bn.js";
import { getRemainingAccountsForTransferHook } from "../utils/token";

export enum OperatorPermission {
  ClaimProtocolFee,
  ZapProtocolFee,
  CreateTokenBadge,
  CloseTokenBadge,
  RevokeTransferHook,
  CircuitBreaker,
}

export function encodePermissions(permissions: OperatorPermission[]): BN {
  return permissions.reduce((acc, perm) => {
    return acc.or(new BN(1).shln(perm));
  }, new BN(0));
}

export async function createOperatorAccount(
  svm: LiteSVM,
  program: VirtualCurveProgram,
  params: {
    admin: Keypair;
    whitelistedAddress: PublicKey;
    permissions: OperatorPermission[];
  }
) {
  const { admin, whitelistedAddress, permissions } = params;

  const transaction = await program.methods
    .createOperatorAccount(encodePermissions(permissions))
    .accountsPartial({
      signer: admin.publicKey,
      operator: deriveOperatorAddress(whitelistedAddress),
      whitelistedAddress,
      payer: admin.publicKey,
    })
    .transaction();

  sendTransactionMaybeThrow(svm, transaction, [admin]);
}

export async function createTokenBadge(
  svm: LiteSVM,
  program: VirtualCurveProgram,
  params: {
    operator: Keypair;
    payer: Keypair;
    tokenMint: PublicKey;
  }
) {
  const { operator, payer, tokenMint } = params;

  const transaction = await program.methods
    .createTokenBadge()
    .accountsPartial({
      tokenBadge: deriveTokenBadgeAddress(tokenMint),
      tokenMint,
      operator: deriveOperatorAddress(operator.publicKey),
      signer: operator.publicKey,
      payer: payer.publicKey,
    })
    .transaction();

  sendTransactionMaybeThrow(svm, transaction, [operator, payer]);
}

export async function closeTokenBadge(
  svm: LiteSVM,
  program: VirtualCurveProgram,
  params: {
    operator: Keypair;
    tokenMint: PublicKey;
    rentReceiver: PublicKey;
  }
) {
  const { operator, tokenMint, rentReceiver } = params;

  const transaction = await program.methods
    .closeTokenBadge()
    .accountsPartial({
      tokenBadge: deriveTokenBadgeAddress(tokenMint),
      operator: deriveOperatorAddress(operator.publicKey),
      signer: operator.publicKey,
      rentReceiver,
    })
    .transaction();

  sendTransactionMaybeThrow(svm, transaction, [operator]);
}

export async function revokeTransferHook(
  svm: LiteSVM,
  program: VirtualCurveProgram,
  params: {
    operator: Keypair;
    pool: PublicKey;
    baseMint?: PublicKey;
  }
) {
  const { operator, pool } = params;
  const baseMint =
    params.baseMint ?? getVirtualPool(svm, program, pool).baseMint;

  const transaction = await program.methods
    .revokeTransferHook()
    .accountsPartial({
      poolAuthority: derivePoolAuthority(),
      pool,
      baseMint,
      operator: deriveOperatorAddress(operator.publicKey),
      signer: operator.publicKey,
      tokenProgram: TOKEN_2022_PROGRAM_ID,
    })
    .transaction();

  sendTransactionMaybeThrow(svm, transaction, [operator]);
}

export type ClaimLegacyPoolCreationFeeParams = {
  operator: Keypair;
  pool: PublicKey;
};

export type ClaimProtocolPoolCreationFeeParams = {
  operator: Keypair;
  pool: PublicKey;
  claimFeeOperator: PublicKey;
};

export async function claimProtocolPoolCreationFee(
  svm: LiteSVM,
  program: VirtualCurveProgram,
  params: ClaimProtocolPoolCreationFeeParams
) {
  const { operator, pool, claimFeeOperator } = params;

  const poolState = getVirtualPool(svm, program, pool);

  const transaction = await program.methods
    .claimProtocolPoolCreationFee()
    .accountsPartial({
      pool,
      config: poolState.config,
      treasury: TREASURY,
      signer: operator.publicKey,
      operator: deriveOperatorAddress(operator.publicKey),
    })
    // Trick to bypass bankrun transaction has been processed if we wish to execute same tx again
    .remainingAccounts([
      {
        pubkey: PublicKey.unique(),
        isSigner: false,
        isWritable: false,
      },
    ])
    .transaction();
  sendTransactionMaybeThrow(svm, transaction, [operator]);
}

const PARTNER_AND_CREATOR_SURPLUS_SHARE = 80;

function getClaimableProtocolAmount(
  pool: Pool,
  config: PoolConfig,
  isTokenBase: boolean
): BN {
  if (isTokenBase) {
    return pool.protocolBaseFee.add(pool.protocolMigrationBaseFeeAmount);
  }

  let amount = pool.protocolQuoteFee.add(pool.protocolMigrationQuoteFeeAmount);

  const isCurveComplete = pool.quoteReserve.gte(config.migrationQuoteThreshold);
  if (pool.isProtocolWithdrawSurplus === 0 && isCurveComplete) {
    const totalSurplus = pool.quoteReserve.sub(config.migrationQuoteThreshold);
    const partnerAndCreatorSurplus = totalSurplus
      .muln(PARTNER_AND_CREATOR_SURPLUS_SHARE)
      .divn(100);
    const protocolSurplus = totalSurplus.sub(partnerAndCreatorSurplus);
    amount = amount.add(protocolSurplus);
  }

  return amount;
}

export type ClaimProtocolFee2Params = {
  signerKP: Keypair;
  pool: PublicKey;
  isTokenBase: boolean;
  receiverTokenAccount: PublicKey;
  maxAmount?: BN;
};

export type BuildClaimProtocolFee2Params = Omit<
  ClaimProtocolFee2Params,
  "signerKP"
> & {
  signer: PublicKey;
  // Passed before the transfer hook accounts, e.g. the event authority and the program
  leadingRemainingAccounts?: AccountMeta[];
};

export async function buildClaimProtocolFee2Transaction(
  svm: LiteSVM,
  program: VirtualCurveProgram,
  params: BuildClaimProtocolFee2Params
): Promise<Transaction> {
  const { signer, pool, isTokenBase, receiverTokenAccount } = params;
  const poolState = getVirtualPool(svm, program, pool);
  const configState = getConfig(svm, program, poolState.config);
  const poolAuthority = derivePoolAuthority();

  const tokenBaseProgram =
    configState.tokenType == 0 ? TOKEN_PROGRAM_ID : TOKEN_2022_PROGRAM_ID;
  const tokenQuoteProgram =
    configState.quoteTokenFlag == 0 ? TOKEN_PROGRAM_ID : TOKEN_2022_PROGRAM_ID;

  const maxAmount =
    params.maxAmount ??
    getClaimableProtocolAmount(poolState, configState, isTokenBase);

  const { info: transferHookAccountsInfo, accounts: transferHookAccounts } =
    await getRemainingAccountsForTransferHook(svm, program, pool);

  return program.methods
    .claimProtocolFee2(maxAmount, transferHookAccountsInfo)
    .accountsPartial({
      poolAuthority,
      config: poolState.config,
      pool,
      receiverTokenAccount,
      baseVault: poolState.baseVault,
      quoteVault: poolState.quoteVault,
      baseMint: poolState.baseMint,
      quoteMint: configState.quoteMint,
      signer,
      tokenBaseProgram,
      tokenQuoteProgram,
    })
    .remainingAccounts([
      ...(params.leadingRemainingAccounts ?? []),
      ...transferHookAccounts,
    ])
    .transaction();
}

export async function claimProtocolFee2(
  svm: LiteSVM,
  program: VirtualCurveProgram,
  params: ClaimProtocolFee2Params
) {
  const { signerKP, ...rest } = params;
  const transaction = await buildClaimProtocolFee2Transaction(svm, program, {
    ...rest,
    signer: signerKP.publicKey,
  });

  sendTransactionMaybeThrow(svm, transaction, [signerKP]);
}
