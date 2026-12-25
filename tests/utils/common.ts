import { AnchorProvider, BN, Program, Wallet, web3 } from "@anchor-lang/core";
import {
  AccountLayout,
  createAssociatedTokenAccountInstruction,
  createCloseAccountInstruction,
  getAssociatedTokenAddressSync,
  MintLayout,
  NATIVE_MINT,
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import {
  type AccountMeta,
  AccountRole,
  type AccountSignerMeta,
  address,
  appendTransactionMessageInstructions,
  type Blockhash,
  createKeyPairSignerFromBytes,
  createTransactionMessage,
  pipe,
  setTransactionMessageConfig,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners,
} from "@solana/kit";
import { FailedTransactionMetadata, TransactionMetadata } from "litesvm";
import { LiteSVM } from "./litesvmCompat";
import VirtualCurveIDL from "../../target/idl/dynamic_bonding_curve.json";
import { DynamicBondingCurve as VirtualCurve } from "../../target/types/dynamic_bonding_curve";
import VaultIDL from "../../idls/dynamic_vault.json";
import { DynamicVault as Vault } from "./idl/dynamic_vault";
import AmmIDL from "../../idls/dynamic_amm.json";
import DammV2IDL from "../../idls/damm_v2.json";
import { Amm as Damm } from "./idl/dynamic_amm";
import { CpAmm as DammV2 } from "./idl/damm_v2";
import {
  BaseFee,
  ConfigParameters,
  createConfig,
  CreateConfigParams,
  createPoolWithSplToken,
  swap,
  SwapMode,
  createMeteoraDammV2Metadata,
  MigrateMeteoraDammV2Params,
  migrateToDammV2,
} from "../instructions";
import {
  clusterApiUrl,
  Connection,
  Keypair,
  PublicKey,
  Signer,
  SystemProgram,
  Transaction,
  TransactionInstruction,
  LAMPORTS_PER_SOL,
} from "@solana/web3.js";
import { derivePoolAuthority } from "./accounts";
import {
  DAMM_V2_PROGRAM_ID,
  MAX_SQRT_PRICE,
  MIN_SQRT_PRICE,
  U64_MAX,
} from "./constants";
import { BorshFeeTimeScheduler, VirtualCurveProgram } from "./types";
import { getVirtualPool } from "./fetcher";
import { TransferHookCounter } from "./idl/transfer_hook_counter";
import TransferHookCounterIDL from "../../idls/transfer_hook_counter.json";

export function createVirtualCurveProgram(): VirtualCurveProgram {
  const wallet = new Wallet(Keypair.generate());
  const provider = new AnchorProvider(
    new Connection(clusterApiUrl("devnet")),
    wallet,
    {}
  );

  const program = new Program<VirtualCurve>(
    VirtualCurveIDL as VirtualCurve,
    provider
  );
  return program;
}

export function createVaultProgram(): Program<Vault> {
  const wallet = new Wallet(Keypair.generate());
  const provider = new AnchorProvider(
    new Connection(clusterApiUrl("devnet")),
    wallet,
    {}
  );

  const program = new Program<Vault>(VaultIDL, provider);
  return program;
}

export function createDammProgram() {
  const wallet = new Wallet(Keypair.generate());
  const provider = new AnchorProvider(
    new Connection(clusterApiUrl("devnet")),
    wallet,
    {}
  );
  const program = new Program<Damm>(AmmIDL, provider);
  return program;
}

export function createDammV2Program() {
  const wallet = new Wallet(Keypair.generate());
  const provider = new AnchorProvider(
    new Connection(clusterApiUrl("devnet")),
    wallet,
    {}
  );
  const program = new Program<DammV2>(DammV2IDL, provider);
  return program;
}

export function createTransferHookCounterProgram() {
  const wallet = new Wallet(Keypair.generate());
  const provider = new AnchorProvider(
    new Connection(clusterApiUrl("devnet")),
    wallet,
    {}
  );
  const program = new Program<TransferHookCounter>(
    TransferHookCounterIDL,
    provider
  );
  return program;
}

export function sendTransactionMaybeThrow(
  svm: LiteSVM,
  transaction: Transaction,
  signers: Signer[],
  logs = false
) {
  transaction.recentBlockhash = svm.latestBlockhash();
  transaction.sign(...signers);
  const transactionMeta = svm.sendTransaction(transaction);
  svm.expireBlockhash();

  if (transactionMeta instanceof FailedTransactionMetadata) {
    throw Error(transactionMeta.meta().logs().toString());
  }

  if (logs) {
    console.log((transactionMeta as TransactionMetadata).logs());
  }
}

export async function sendV1Transaction(
  svm: LiteSVM,
  tx: Transaction,
  signers: Keypair[]
): Promise<TransactionMetadata> {
  const kitSigners = await Promise.all(
    signers.map((keypair) => createKeyPairSignerFromBytes(keypair.secretKey))
  );
  const signerByAddress = new Map(
    kitSigners.map((signer) => [signer.address as string, signer])
  );

  const instructions = tx.instructions.map((ix) => ({
    programAddress: address(ix.programId.toBase58()),
    accounts: ix.keys.map((key): AccountMeta | AccountSignerMeta => {
      const accountAddress = address(key.pubkey.toBase58());
      const signer = key.isSigner
        ? signerByAddress.get(accountAddress)
        : undefined;
      if (signer) {
        return {
          address: accountAddress,
          role: key.isWritable
            ? AccountRole.WRITABLE_SIGNER
            : AccountRole.READONLY_SIGNER,
          signer,
        };
      }
      return {
        address: accountAddress,
        role: key.isWritable ? AccountRole.WRITABLE : AccountRole.READONLY,
      };
    }),
    data: new Uint8Array(ix.data),
  }));

  const message = pipe(
    createTransactionMessage({ version: 1 }),
    (message) => setTransactionMessageFeePayerSigner(kitSigners[0], message),
    (message) =>
      setTransactionMessageLifetimeUsingBlockhash(
        {
          blockhash: svm.latestBlockhash() as Blockhash,
          lastValidBlockHeight: BigInt(0),
        },
        message
      ),
    (message) => appendTransactionMessageInstructions(instructions, message),
    (message) =>
      setTransactionMessageConfig(
        {
          computeUnitLimit: 1_400_000,
          loadedAccountsDataSizeLimit: 64 * 1024 * 1024,
        },
        message
      )
  );
  const signed = await signTransactionMessageWithSigners(message);

  const re = svm.sendKitTransaction(signed);
  svm.expireBlockhash();

  if (re instanceof FailedTransactionMetadata) {
    throw Error(re.meta().logs().toString());
  }
  return re;
}

export async function expectThrowsAsync(
  fn: () => Promise<unknown>,
  errorMessage: String
) {
  try {
    await fn();
  } catch (err) {
    if (!(err instanceof Error)) {
      throw err;
    } else {
      if (!err.message.toLowerCase().includes(errorMessage.toLowerCase())) {
        throw new Error(
          `Unexpected error: ${err.message}. Expected error: ${errorMessage}`
        );
      }
      return;
    }
  }
  throw new Error("Expected an error but didn't get one");
}

export function getDbcProgramErrorCodeHexString(errorMessage: String) {
  const error = VirtualCurveIDL.errors.find(
    (e) =>
      e.name.toLowerCase() === errorMessage.toLowerCase() ||
      e.msg.toLowerCase() === errorMessage.toLowerCase()
  );

  if (!error) {
    throw new Error(
      `Unknown stake for fee error message / name: ${errorMessage}`
    );
  }

  return "0x" + error.code.toString(16);
}

export const wrapSOLInstruction = (
  from: PublicKey,
  to: PublicKey,
  amount: bigint
): TransactionInstruction[] => {
  return [
    SystemProgram.transfer({
      fromPubkey: from,
      toPubkey: to,
      lamports: amount,
    }),
    new TransactionInstruction({
      keys: [
        {
          pubkey: to,
          isSigner: false,
          isWritable: true,
        },
      ],
      data: Buffer.from(new Uint8Array([17])),
      programId: TOKEN_PROGRAM_ID,
    }),
  ];
};

export const unwrapSOLInstruction = (
  owner: PublicKey,
  allowOwnerOffCurve = true
) => {
  const wSolATAAccount = getAssociatedTokenAddressSync(
    NATIVE_MINT,
    owner,
    allowOwnerOffCurve
  );
  if (wSolATAAccount) {
    const closedWrappedSolInstruction = createCloseAccountInstruction(
      wSolATAAccount,
      owner,
      owner,
      [],
      TOKEN_PROGRAM_ID
    );
    return closedWrappedSolInstruction;
  }
  return null;
};

export function getOrCreateAssociatedTokenAccount(
  svm: LiteSVM,
  payer: Keypair,
  mint: PublicKey,
  owner: PublicKey,
  program: PublicKey
): { ata: PublicKey; ix?: TransactionInstruction } {
  const ataKey = getAssociatedTokenAddressSync(mint, owner, true, program);

  const account = svm.getAccount(ataKey);
  if (account === null) {
    const createAtaIx = createAssociatedTokenAccountInstruction(
      payer.publicKey,
      ataKey,
      owner,
      mint,
      program
    );
    return { ata: ataKey, ix: createAtaIx };
  }

  return { ata: ataKey, ix: undefined };
}

export function getTokenAccount(svm: LiteSVM, key: PublicKey) {
  const account = svm.getAccount(key);
  if (!account) {
    return null;
  }
  const tokenAccountState = AccountLayout.decode(account.data);
  return tokenAccountState;
}

export function getBalance(svm: LiteSVM, wallet: PublicKey) {
  const account = svm.getAccount(wallet)!;
  return account.lamports;
}

export function getMint(svm: LiteSVM, mint: PublicKey) {
  const account = svm.getAccount(mint)!;
  const mintState = MintLayout.decode(account.data);
  return mintState;
}

export async function sleep(ms: number) {
  return new Promise((res) => setTimeout(res, ms));
}

export function getCurrentSlot(svm: LiteSVM): BN {
  const slot = svm.getClock().slot;
  return new BN(slot.toString());
}

export function warpSlotBy(svm: LiteSVM, slots: BN) {
  svm.warpToSlot(BigInt(slots.toString()));
}

export function warpEpochBy(svm: LiteSVM, epochs: number) {
  const clock = svm.getClock();
  clock.epoch = clock.epoch + BigInt(epochs);
  svm.setClock(clock);
}

export const SET_COMPUTE_UNIT_LIMIT_IX =
  web3.ComputeBudgetProgram.setComputeUnitLimit({
    units: 1_400_000,
  });

export enum DammV2OperatorPermission {
  CreateConfigKey, // 0
  RemoveConfigKey, // 1
  CreateTokenBadge, // 2
  CloseTokenBadge, // 3
  SetPoolStatus, // 4
  InitializeReward, // 5
  UpdateRewardDuration, // 6
  UpdateRewardFunder, // 7
  UpdatePoolFees, // 8
  ClaimProtocolFee, // 9
}

export function encodePermissions(permissions: DammV2OperatorPermission[]): BN {
  return permissions.reduce((acc, perm) => {
    return acc.or(new BN(1).shln(perm));
  }, new BN(0));
}

function deriveDammV2OperatorAddress(
  whitelistedAddress: PublicKey,
  programId: PublicKey
): PublicKey {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("operator"), whitelistedAddress.toBuffer()],
    programId
  )[0];
}

export type CreateOperatorParams = {
  admin: Keypair;
  whitelistAddress: PublicKey;
  permission: BN;
};

export async function createDammV2Operator(
  svm: LiteSVM,
  params: CreateOperatorParams
) {
  const program = createDammV2Program();
  const { admin, permission, whitelistAddress } = params;

  const operator = deriveDammV2OperatorAddress(
    whitelistAddress,
    program.programId
  );

  const transaction = await program.methods
    .createOperatorAccount(permission)
    .accountsPartial({
      operator,
      whitelistedAddress: whitelistAddress,
      signer: admin.publicKey,
      payer: admin.publicKey,
      systemProgram: SystemProgram.programId,
    })
    .transaction();
  transaction.recentBlockhash = svm.latestBlockhash();
  transaction.sign(admin);

  svm.sendTransaction(transaction);
}

export enum DammV2ConfigPermission {
  CreatePoolWithoutMintValidation, // 0
}

export function encodeConfigPermissions(
  permissions: DammV2ConfigPermission[]
): BN {
  return permissions.reduce((acc, perm) => {
    return acc.or(new BN(1).shln(perm));
  }, new BN(0));
}

export async function createDammV2Config(
  svm: LiteSVM,
  operator: Keypair,
  poolCreatorAuthority: PublicKey,
  activationType: number = 0,
  permission: BN = new BN(0)
): Promise<PublicKey> {
  const program = createDammV2Program();

  const feeTimeScheduler: BorshFeeTimeScheduler = {
    cliffFeeNumerator: new BN(2_500_000),
    numberOfPeriod: 0,
    reductionFactor: new BN(0),
    periodFrequency: new BN(0),
    baseFeeMode: 0,
  };

  const baseFeeData = program.coder.types.encode(
    "borshFeeTimeScheduler",
    feeTimeScheduler
  );

  const params = {
    index: new BN(0),
    poolFees: {
      baseFee: {
        data: Array.from(baseFeeData),
      },
      compoundingFeeBps: 0,
      padding: 0,
      dynamicFee: null,
    },
    sqrtMinPrice: new BN(MIN_SQRT_PRICE),
    sqrtMaxPrice: new BN(MAX_SQRT_PRICE),
    vaultConfigKey: PublicKey.default,
    poolCreatorAuthority,
    activationType,
    collectFeeMode: 0,
    permission,
  };
  const [config] = PublicKey.findProgramAddressSync(
    [Buffer.from("config"), params.index.toBuffer("le", 8)],
    DAMM_V2_PROGRAM_ID
  );

  const operatorPda = deriveDammV2OperatorAddress(
    operator.publicKey,
    program.programId
  );

  const transaction = await program.methods
    .createConfig(new BN(0), params)
    .accountsPartial({
      config,
      operator: operatorPda,
      payer: operator.publicKey,
      signer: operator.publicKey,
    })
    .transaction();

  transaction.recentBlockhash = svm.latestBlockhash();
  transaction.sign(operator);
  svm.sendTransaction(transaction);

  return config;
}

export async function createDammV2DynamicConfig(
  svm: LiteSVM,
  operator: Keypair,
  poolCreatorAuthority: PublicKey,
  permission: BN = new BN(0)
): Promise<PublicKey> {
  const program = createDammV2Program();

  const [config] = PublicKey.findProgramAddressSync(
    [Buffer.from("config"), new BN(0).toBuffer("le", 8)],
    DAMM_V2_PROGRAM_ID
  );

  const operatorPda = deriveDammV2OperatorAddress(
    operator.publicKey,
    program.programId
  );

  const transaction = await program.methods
    .createDynamicConfig(new BN(0), { poolCreatorAuthority, permission })
    .accountsPartial({
      config,
      operator: operatorPda,
      signer: operator.publicKey,
      payer: operator.publicKey,
    })
    .transaction();

  transaction.recentBlockhash = svm.latestBlockhash();
  transaction.sign(operator);
  svm.sendTransaction(transaction);

  return config;
}

export function getOrCreateAta(
  svm: LiteSVM,
  payer: Keypair,
  mint: PublicKey,
  owner: PublicKey
) {
  const ataKey = getAssociatedTokenAddressSync(mint, owner, true);

  const account = svm.getAccount(ataKey);
  if (account === null) {
    const createAtaIx = createAssociatedTokenAccountInstruction(
      payer.publicKey,
      ataKey,
      owner,
      mint
    );
    let transaction = new Transaction();
    transaction.recentBlockhash = svm.latestBlockhash();
    transaction.add(createAtaIx);
    transaction.sign(payer);
    svm.sendTransaction(transaction);
  }

  return ataKey;
}

export function getTokenProgram(flag: number): PublicKey {
  return flag == 0 ? TOKEN_PROGRAM_ID : TOKEN_2022_PROGRAM_ID;
}

export async function createDbcConfig(
  svm: LiteSVM,
  program: VirtualCurveProgram,
  migrationOption: number,
  migrationFeeOption: number,
  migratedPoolFee: {
    poolFeeBps: number;
    collectFeeMode: number;
    dynamicFee: number;
  },
  partner: Keypair,
  compoundingFeeBps: number = 0
): Promise<PublicKey> {
  const baseFee: BaseFee = {
    cliffFeeNumerator: new BN(2_500_000),
    firstFactor: 0,
    secondFactor: new BN(0),
    thirdFactor: new BN(0),
    baseFeeMode: 0,
  };

  const curves = [];

  for (let i = 1; i <= 16; i++) {
    if (i == 16) {
      curves.push({
        sqrtPrice: MAX_SQRT_PRICE,
        liquidity: U64_MAX.shln(30 + i),
      });
    } else {
      curves.push({
        sqrtPrice: MAX_SQRT_PRICE.muln(i * 5).divn(100),
        liquidity: U64_MAX.shln(30 + i),
      });
    }
  }

  const instructionParams: ConfigParameters = {
    poolFees: {
      baseFee,
      dynamicFee: null,
    },
    activationType: 0,
    collectFeeMode: 1, // BothToken
    migrationOption,
    tokenType: 0, // spl_token
    tokenDecimal: 6,
    migrationQuoteThreshold: new BN(LAMPORTS_PER_SOL * 5),
    partnerLiquidityPercentage: 20,
    creatorLiquidityPercentage: 20,
    partnerPermanentLockedLiquidityPercentage: 55,
    creatorPermanentLockedLiquidityPercentage: 5,
    sqrtStartPrice: MIN_SQRT_PRICE.shln(32),
    lockedVesting: {
      amountPerPeriod: new BN(0),
      cliffDurationFromMigrationTime: new BN(0),
      frequency: new BN(0),
      numberOfPeriod: new BN(0),
      cliffUnlockAmount: new BN(0),
    },
    migrationFeeOption,
    tokenSupply: null,
    creatorTradingFeePercentage: 0,
    tokenUpdateAuthority: 0,
    migrationFee: {
      feePercentage: 0,
      creatorFeePercentage: 0,
    },
    poolCreationFee: new BN(0),
    migratedPoolFee,
    curve: curves,
    creatorLiquidityVestingInfo: {
      vestingPercentage: 0,
      cliffDurationFromMigrationTime: 0,
      bpsPerPeriod: 0,
      numberOfPeriods: 0,
      frequency: 0,
    },
    partnerLiquidityVestingInfo: {
      vestingPercentage: 0,
      cliffDurationFromMigrationTime: 0,
      bpsPerPeriod: 0,
      numberOfPeriods: 0,
      frequency: 0,
    },
    migratedPoolBaseFeeMode: 0,
    migratedPoolMarketCapFeeSchedulerParams: null,
    enableFirstSwapWithMinFee: false,
    compoundingFeeBps,
  };
  const params: CreateConfigParams<ConfigParameters> = {
    payer: partner,
    leftoverReceiver: partner.publicKey,
    feeClaimer: partner.publicKey,
    quoteMint: NATIVE_MINT,
    instructionParams,
  };
  const config = await createConfig(svm, program, params);

  return config;
}

export async function createPoolAndSwapForMigration(
  svm: LiteSVM,
  program: VirtualCurveProgram,
  config: PublicKey,
  poolCreator: Keypair
) {
  const virtualPool = await createPoolWithSplToken(svm, program, {
    poolCreator,
    payer: poolCreator,
    quoteMint: NATIVE_MINT,
    config,
    instructionParams: {
      name: "test token spl",
      symbol: "TEST",
      uri: "abc.com",
    },
  });
  const virtualPoolState = getVirtualPool(svm, program, virtualPool);

  await swap(svm, program, {
    config,
    payer: poolCreator,
    pool: virtualPool,
    inputTokenMint: NATIVE_MINT,
    outputTokenMint: virtualPoolState.baseMint,
    amountIn: new BN(LAMPORTS_PER_SOL * 5.5),
    minimumAmountOut: new BN(0),
    swapMode: SwapMode.PartialFill,
    referralTokenAccount: null,
  });

  return virtualPool;
}

export async function dammV2Migration(
  svm: LiteSVM,
  program: VirtualCurveProgram,
  poolCreator: Keypair,
  admin: Keypair,
  virtualPoolAddress: PublicKey,
  config: PublicKey
) {
  await createMeteoraDammV2Metadata(svm, program, {
    payer: poolCreator,
    virtualPool: virtualPoolAddress,
    config,
  });

  const poolAuthority = derivePoolAuthority();
  const dammConfig = await createDammV2DynamicConfig(svm, admin, poolAuthority);
  const migrationParams: MigrateMeteoraDammV2Params = {
    payer: admin,
    virtualPool: virtualPoolAddress,
    dammConfig,
  };

  await migrateToDammV2(svm, program, migrationParams);
}
