import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  getAssociatedTokenAddressSync,
  TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import {
  Keypair,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
} from "@solana/web3.js";
import {
  deriveMigrationMetadataAddress,
  derivePoolAuthority,
} from "../../utils/accounts";
import {
  getOrCreateAssociatedTokenAccount,
  sendTransactionMaybeThrow,
} from "../../utils/common";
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
