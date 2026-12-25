import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  getAssociatedTokenAddressSync,
  TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import {
  ComputeBudgetProgram,
  Keypair,
  PublicKey,
  SystemProgram,
  SYSVAR_RENT_PUBKEY,
  Transaction,
  TransactionInstruction,
} from "@solana/web3.js";
import {
  deriveDammPoolAddress,
  deriveLockEscrowAddress,
  deriveLpMintAddress,
  deriveMetadataAccount,
  deriveMigrationMetadataAddress,
  derivePoolAuthority,
  deriveProtocolFeeAddress,
  deriveVaultLPAddress,
  getVaultPdas,
} from "../../utils/accounts";
import {
  getOrCreateAssociatedTokenAccount,
  getTokenAccount,
  sendTransactionMaybeThrow,
} from "../../utils/common";
import {
  DAMM_PROGRAM_ID,
  METAPLEX_PROGRAM_ID,
  VAULT_PROGRAM_ID,
} from "../../utils/constants";
import {
  getConfig,
  getMeteoraDammMigrationMetadata,
  getVirtualPool,
} from "../../utils/fetcher";
import { LiteSVM } from "../../utils/litesvmCompat";
import { VirtualCurveProgram } from "../../utils/types";
import { deriveEventAuthority, readIxData } from "../utils";

export type CreateMeteoraMetadata = {
  payer: Keypair;
  virtualPool: PublicKey;
  config: PublicKey;
};

export async function createMeteoraMetadata(
  svm: LiteSVM,
  program: VirtualCurveProgram,
  params: CreateMeteoraMetadata
): Promise<PublicKey> {
  const { payer, virtualPool, config } = params;
  const migrationMetadata = deriveMigrationMetadataAddress(virtualPool);
  const eventAuthority = deriveEventAuthority(program);

  const ix = new TransactionInstruction({
    programId: program.programId,
    keys: [
      { pubkey: virtualPool, isSigner: false, isWritable: false },
      { pubkey: config, isSigner: false, isWritable: false },
      { pubkey: migrationMetadata, isSigner: false, isWritable: true },
      { pubkey: payer.publicKey, isSigner: true, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: eventAuthority, isSigner: false, isWritable: false },
      { pubkey: program.programId, isSigner: false, isWritable: false },
    ],
    data: await readIxData("migrationMeteoraDammCreateMetadata"),
  });

  const tx = new Transaction().add(ix);
  sendTransactionMaybeThrow(svm, tx, [payer]);

  return migrationMetadata;
}

export type MigrateMeteoraParams = {
  payer: Keypair;
  virtualPool: PublicKey;
  dammConfig: PublicKey;
};

export async function migrateToMeteoraDamm(
  svm: LiteSVM,
  program: VirtualCurveProgram,
  params: MigrateMeteoraParams
): Promise<void> {
  const { payer, virtualPool, dammConfig } = params;
  const virtualPoolState = getVirtualPool(svm, program, virtualPool);
  const quoteMintInfo = getTokenAccount(svm, virtualPoolState.quoteVault);
  const poolAuthority = derivePoolAuthority();
  const migrationMetadata = deriveMigrationMetadataAddress(virtualPool);

  const dammPool = deriveDammPoolAddress(
    dammConfig,
    virtualPoolState.baseMint,
    quoteMintInfo.mint
  );
  const lpMint = deriveLpMintAddress(dammPool);
  const mintMetadata = deriveMetadataAccount(lpMint);
  const protocolTokenAFee = deriveProtocolFeeAddress(
    virtualPoolState.baseMint,
    dammPool
  );
  const protocolTokenBFee = deriveProtocolFeeAddress(
    quoteMintInfo.mint,
    dammPool
  );

  const {
    vaultPda: aVault,
    tokenVaultPda: aTokenVault,
    lpMintPda: aVaultLpMint,
  } = getVaultPdas(virtualPoolState.baseMint);
  const {
    vaultPda: bVault,
    tokenVaultPda: bTokenVault,
    lpMintPda: bVaultLpMint,
  } = getVaultPdas(quoteMintInfo.mint);

  const aVaultLp = deriveVaultLPAddress(aVault, dammPool);
  const bVaultLp = deriveVaultLPAddress(bVault, dammPool);
  const virtualPoolLp = getAssociatedTokenAddressSync(
    lpMint,
    poolAuthority,
    true,
    TOKEN_PROGRAM_ID,
    ASSOCIATED_TOKEN_PROGRAM_ID
  );

  const eventAuthority = deriveEventAuthority(program);

  const ix = new TransactionInstruction({
    programId: program.programId,
    keys: [
      { pubkey: virtualPool, isSigner: false, isWritable: true },
      { pubkey: migrationMetadata, isSigner: false, isWritable: true },
      { pubkey: virtualPoolState.config, isSigner: false, isWritable: false },
      { pubkey: poolAuthority, isSigner: false, isWritable: true },
      { pubkey: dammPool, isSigner: false, isWritable: true },
      { pubkey: dammConfig, isSigner: false, isWritable: false },
      { pubkey: lpMint, isSigner: false, isWritable: true },
      { pubkey: virtualPoolState.baseMint, isSigner: false, isWritable: true },
      { pubkey: quoteMintInfo.mint, isSigner: false, isWritable: false },
      { pubkey: aVault, isSigner: false, isWritable: true },
      { pubkey: bVault, isSigner: false, isWritable: true },
      { pubkey: aTokenVault, isSigner: false, isWritable: true },
      { pubkey: bTokenVault, isSigner: false, isWritable: true },
      { pubkey: aVaultLpMint, isSigner: false, isWritable: true },
      { pubkey: bVaultLpMint, isSigner: false, isWritable: true },
      { pubkey: aVaultLp, isSigner: false, isWritable: true },
      { pubkey: bVaultLp, isSigner: false, isWritable: true },
      { pubkey: virtualPoolState.baseVault, isSigner: false, isWritable: true },
      {
        pubkey: virtualPoolState.quoteVault,
        isSigner: false,
        isWritable: true,
      },
      { pubkey: virtualPoolLp, isSigner: false, isWritable: true },
      { pubkey: protocolTokenAFee, isSigner: false, isWritable: true },
      { pubkey: protocolTokenBFee, isSigner: false, isWritable: true },
      { pubkey: payer.publicKey, isSigner: true, isWritable: true },
      { pubkey: SYSVAR_RENT_PUBKEY, isSigner: false, isWritable: false },
      { pubkey: mintMetadata, isSigner: false, isWritable: true },
      { pubkey: METAPLEX_PROGRAM_ID, isSigner: false, isWritable: false },
      { pubkey: DAMM_PROGRAM_ID, isSigner: false, isWritable: false },
      { pubkey: VAULT_PROGRAM_ID, isSigner: false, isWritable: false },
      { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
      {
        pubkey: ASSOCIATED_TOKEN_PROGRAM_ID,
        isSigner: false,
        isWritable: false,
      },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: await readIxData("migrateMeteoraDamm"),
  });

  const tx = new Transaction()
    .add(
      ComputeBudgetProgram.setComputeUnitLimit({
        units: 400_000,
      })
    )
    .add(ix);
  sendTransactionMaybeThrow(svm, tx, [payer]);
}

export type LockLpDammParams = {
  payer: Keypair;
  virtualPool: PublicKey;
  dammPool: PublicKey;
  owner: PublicKey;
};

export async function lockLpDamm(
  svm: LiteSVM,
  program: VirtualCurveProgram,
  params: LockLpDammParams
): Promise<void> {
  const { payer, virtualPool, dammPool, owner } = params;
  const virtualPoolState = getVirtualPool(svm, program, virtualPool);
  const { quoteMint } = getConfig(svm, program, virtualPoolState.config);
  const poolAuthority = derivePoolAuthority();
  const migrationMetadata = deriveMigrationMetadataAddress(virtualPool);
  const { lpMint } = getMeteoraDammMigrationMetadata(
    svm,
    program,
    migrationMetadata
  );

  const { vaultPda: aVault, lpMintPda: aVaultLpMint } = getVaultPdas(
    virtualPoolState.baseMint
  );
  const { vaultPda: bVault, lpMintPda: bVaultLpMint } = getVaultPdas(quoteMint);
  const aVaultLp = deriveVaultLPAddress(aVault, dammPool);
  const bVaultLp = deriveVaultLPAddress(bVault, dammPool);

  const lockEscrow = deriveLockEscrowAddress(dammPool, owner);
  const escrowVault = getAssociatedTokenAddressSync(lpMint, lockEscrow, true);
  const sourceTokens = getAssociatedTokenAddressSync(
    lpMint,
    poolAuthority,
    true
  );

  const eventAuthority = deriveEventAuthority(program);

  const ix = new TransactionInstruction({
    programId: program.programId,
    keys: [
      { pubkey: virtualPool, isSigner: false, isWritable: true },
      { pubkey: migrationMetadata, isSigner: false, isWritable: true },
      { pubkey: poolAuthority, isSigner: false, isWritable: true },
      { pubkey: dammPool, isSigner: false, isWritable: true },
      { pubkey: lpMint, isSigner: false, isWritable: false },
      { pubkey: lockEscrow, isSigner: false, isWritable: true },
      { pubkey: owner, isSigner: false, isWritable: false },
      { pubkey: sourceTokens, isSigner: false, isWritable: true },
      { pubkey: escrowVault, isSigner: false, isWritable: true },
      { pubkey: DAMM_PROGRAM_ID, isSigner: false, isWritable: false },
      { pubkey: aVault, isSigner: false, isWritable: false },
      { pubkey: bVault, isSigner: false, isWritable: false },
      { pubkey: aVaultLp, isSigner: false, isWritable: false },
      { pubkey: bVaultLp, isSigner: false, isWritable: false },
      { pubkey: aVaultLpMint, isSigner: false, isWritable: false },
      { pubkey: bVaultLpMint, isSigner: false, isWritable: false },
      { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
      { pubkey: eventAuthority, isSigner: false, isWritable: false },
      { pubkey: program.programId, isSigner: false, isWritable: false },
    ],
    data: await readIxData("migrateMeteoraDammLockLpToken"),
  });

  const tx = new Transaction().add(ix);
  sendTransactionMaybeThrow(svm, tx, [payer]);
}

export type ClaimLpDammParams = {
  payer: Keypair;
  virtualPool: PublicKey;
};

export async function partnerClaimLpDamm(
  svm: LiteSVM,
  program: VirtualCurveProgram,
  params: ClaimLpDammParams
): Promise<void> {
  const { payer, virtualPool } = params;
  const virtualPoolState = getVirtualPool(svm, program, virtualPool);
  const configState = getConfig(svm, program, virtualPoolState.config);
  const poolAuthority = derivePoolAuthority();
  const migrationMetadata = deriveMigrationMetadataAddress(virtualPool);
  const { lpMint } = getMeteoraDammMigrationMetadata(
    svm,
    program,
    migrationMetadata
  );

  const preInstructions: TransactionInstruction[] = [];
  const { ata: destinationToken, ix: createDestinationTokenIx } =
    getOrCreateAssociatedTokenAccount(
      svm,
      payer,
      lpMint,
      payer.publicKey,
      TOKEN_PROGRAM_ID
    );
  if (createDestinationTokenIx) preInstructions.push(createDestinationTokenIx);

  const sourceToken = getAssociatedTokenAddressSync(
    lpMint,
    poolAuthority,
    true,
    TOKEN_PROGRAM_ID,
    ASSOCIATED_TOKEN_PROGRAM_ID
  );

  const eventAuthority = deriveEventAuthority(program);

  const ix = new TransactionInstruction({
    programId: program.programId,
    keys: [
      { pubkey: virtualPool, isSigner: false, isWritable: false },
      { pubkey: migrationMetadata, isSigner: false, isWritable: true },
      { pubkey: poolAuthority, isSigner: false, isWritable: true },
      { pubkey: lpMint, isSigner: false, isWritable: false },
      { pubkey: sourceToken, isSigner: false, isWritable: true },
      { pubkey: destinationToken, isSigner: false, isWritable: true },
      { pubkey: configState.feeClaimer, isSigner: false, isWritable: false },
      { pubkey: payer.publicKey, isSigner: true, isWritable: false },
      { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
      { pubkey: eventAuthority, isSigner: false, isWritable: false },
      { pubkey: program.programId, isSigner: false, isWritable: false },
    ],
    data: await readIxData("migrateMeteoraDammClaimLpToken"),
  });

  const tx = new Transaction().add(...preInstructions, ix);
  sendTransactionMaybeThrow(svm, tx, [payer]);
}

export async function creatorClaimLpDamm(
  svm: LiteSVM,
  program: VirtualCurveProgram,
  params: ClaimLpDammParams
): Promise<void> {
  const { payer, virtualPool } = params;
  const virtualPoolState = getVirtualPool(svm, program, virtualPool);
  const poolAuthority = derivePoolAuthority();
  const migrationMetadata = deriveMigrationMetadataAddress(virtualPool);
  const { lpMint } = getMeteoraDammMigrationMetadata(
    svm,
    program,
    migrationMetadata
  );

  const preInstructions: TransactionInstruction[] = [];
  const { ata: destinationToken, ix: createDestinationTokenIx } =
    getOrCreateAssociatedTokenAccount(
      svm,
      payer,
      lpMint,
      payer.publicKey,
      TOKEN_PROGRAM_ID
    );
  if (createDestinationTokenIx) preInstructions.push(createDestinationTokenIx);

  const sourceToken = getAssociatedTokenAddressSync(
    lpMint,
    poolAuthority,
    true,
    TOKEN_PROGRAM_ID,
    ASSOCIATED_TOKEN_PROGRAM_ID
  );

  const eventAuthority = deriveEventAuthority(program);

  const ix = new TransactionInstruction({
    programId: program.programId,
    keys: [
      { pubkey: virtualPool, isSigner: false, isWritable: false },
      { pubkey: migrationMetadata, isSigner: false, isWritable: true },
      { pubkey: poolAuthority, isSigner: false, isWritable: true },
      { pubkey: lpMint, isSigner: false, isWritable: false },
      { pubkey: sourceToken, isSigner: false, isWritable: true },
      { pubkey: destinationToken, isSigner: false, isWritable: true },
      { pubkey: virtualPoolState.creator, isSigner: false, isWritable: false },
      { pubkey: payer.publicKey, isSigner: true, isWritable: false },
      { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
      { pubkey: eventAuthority, isSigner: false, isWritable: false },
      { pubkey: program.programId, isSigner: false, isWritable: false },
    ],
    data: await readIxData("migrateMeteoraDammClaimLpToken"),
  });

  const tx = new Transaction().add(...preInstructions, ix);
  sendTransactionMaybeThrow(svm, tx, [payer]);
}
