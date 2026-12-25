import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  getAssociatedTokenAddressSync,
  TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import {
  ComputeBudgetProgram,
  Keypair,
  PublicKey,
  SYSVAR_RENT_PUBKEY,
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
} from "../utils/accounts";
import {
  getOrCreateAssociatedTokenAccount,
  getTokenAccount,
  sendTransactionMaybeThrow,
} from "../utils/common";
import {
  DAMM_PROGRAM_ID,
  METAPLEX_PROGRAM_ID,
  VAULT_PROGRAM_ID,
} from "../utils/constants";
import {
  getConfig,
  getMeteoraDammMigrationMetadata,
  getVirtualPool,
} from "../utils/fetcher";
import { LiteSVM } from "../utils/litesvmCompat";
import { VirtualCurveProgram } from "../utils/types";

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
  const transaction = await program.methods
    .migrationMeteoraDammCreateMetadata()
    .accountsPartial({
      virtualPool,
      config,
      payer: payer.publicKey,
    })
    .transaction();
  sendTransactionMaybeThrow(svm, transaction, [payer]);

  return deriveMigrationMetadataAddress(virtualPool);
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
  const quoteMintInfo = getTokenAccount(svm, virtualPoolState.quoteVault)!;
  const poolAuthority = derivePoolAuthority();
  const migrationMetadata = deriveMigrationMetadataAddress(virtualPool);

  const dammPool = deriveDammPoolAddress(
    dammConfig,
    virtualPoolState.baseMint,
    quoteMintInfo.mint
  );

  const lpMint = deriveLpMintAddress(dammPool);

  const mintMetadata = deriveMetadataAccount(lpMint);

  const [protocolTokenAFee, protocolTokenBFee] = [
    deriveProtocolFeeAddress(virtualPoolState.baseMint, dammPool),
    deriveProtocolFeeAddress(quoteMintInfo.mint, dammPool),
  ];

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

  const [aVaultLp, bVaultLp] = [
    deriveVaultLPAddress(aVault, dammPool),
    deriveVaultLPAddress(bVault, dammPool),
  ];

  const virtualPoolLp = getAssociatedTokenAddressSync(
    lpMint,
    poolAuthority,
    true,
    TOKEN_PROGRAM_ID,
    ASSOCIATED_TOKEN_PROGRAM_ID
  );

  const transaction = await program.methods
    .migrateMeteoraDamm()
    .accountsPartial({
      virtualPool,
      migrationMetadata,
      config: virtualPoolState.config,
      poolAuthority,
      pool: dammPool,
      dammConfig,
      lpMint,
      tokenAMint: virtualPoolState.baseMint,
      tokenBMint: quoteMintInfo.mint,
      aVault,
      bVault,
      aTokenVault,
      bTokenVault,
      aVaultLpMint,
      bVaultLpMint,
      aVaultLp,
      bVaultLp,
      baseVault: virtualPoolState.baseVault,
      quoteVault: virtualPoolState.quoteVault,
      virtualPoolLp,
      protocolTokenAFee,
      protocolTokenBFee,
      payer: payer.publicKey,
      rent: SYSVAR_RENT_PUBKEY,
      mintMetadata,
      metadataProgram: METAPLEX_PROGRAM_ID,
      ammProgram: DAMM_PROGRAM_ID,
      vaultProgram: VAULT_PROGRAM_ID,
      tokenProgram: TOKEN_PROGRAM_ID,
      associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
    })
    .transaction();
  transaction.add(
    ComputeBudgetProgram.setComputeUnitLimit({
      units: 400_000,
    })
  );
  sendTransactionMaybeThrow(svm, transaction, [payer]);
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

  const transaction = await program.methods
    .migrateMeteoraDammLockLpToken()
    .accountsPartial({
      virtualPool,
      migrationMetadata,
      poolAuthority,
      pool: dammPool,
      lpMint,
      lockEscrow,
      owner,
      sourceTokens,
      escrowVault,
      ammProgram: DAMM_PROGRAM_ID,
      aVault,
      bVault,
      aVaultLp,
      bVaultLp,
      aVaultLpMint,
      bVaultLpMint,
      tokenProgram: TOKEN_PROGRAM_ID,
    })
    .transaction();

  sendTransactionMaybeThrow(svm, transaction, [payer]);
}

export type ClaimLpDammParams = {
  payer: Keypair;
  virtualPool: PublicKey;
};

export async function partnerClaimLpDamm(
  svm: LiteSVM,
  program: VirtualCurveProgram,
  params: ClaimLpDammParams
) {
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
      configState.feeClaimer,
      TOKEN_PROGRAM_ID
    );

  createDestinationTokenIx && preInstructions.push(createDestinationTokenIx);

  const sourceToken = getAssociatedTokenAddressSync(
    lpMint,
    poolAuthority,
    true
  );
  const transaction = await program.methods
    .migrateMeteoraDammClaimLpToken()
    .accountsPartial({
      virtualPool,
      owner: configState.feeClaimer,
      migrationMetadata,
      poolAuthority,
      lpMint,
      sourceToken,
      destinationToken,
      sender: payer.publicKey,
      tokenProgram: TOKEN_PROGRAM_ID,
    })
    .preInstructions(preInstructions)
    .transaction();

  sendTransactionMaybeThrow(svm, transaction, [payer]);
}

export async function creatorClaimLpDamm(
  svm: LiteSVM,
  program: VirtualCurveProgram,
  params: ClaimLpDammParams
) {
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
      virtualPoolState.creator,
      TOKEN_PROGRAM_ID
    );

  createDestinationTokenIx && preInstructions.push(createDestinationTokenIx);

  const sourceToken = getAssociatedTokenAddressSync(
    lpMint,
    poolAuthority,
    true
  );
  const transaction = await program.methods
    .migrateMeteoraDammClaimLpToken()
    .accountsPartial({
      virtualPool,
      migrationMetadata,
      poolAuthority,
      owner: virtualPoolState.creator,
      lpMint,
      sourceToken,
      destinationToken,
      sender: payer.publicKey,
      tokenProgram: TOKEN_PROGRAM_ID,
    })
    .preInstructions(preInstructions)
    .transaction();

  sendTransactionMaybeThrow(svm, transaction, [payer]);
}
