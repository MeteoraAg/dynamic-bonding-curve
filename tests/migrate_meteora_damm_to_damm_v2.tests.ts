import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { Keypair, PublicKey } from "@solana/web3.js";
import { BN } from "bn.js";
import { expect } from "chai";
import {
  createOperatorAccount,
  OperatorPermission,
} from "./instructions/adminInstructions";
import {
  claimCreatorTradingFee,
  creatorWithdrawMigrationFee,
  transferCreator,
} from "./instructions/creatorInstructions";
import {
  migrateMeteoraDammToDammV2,
  migrateToDammV2,
} from "./instructions/dammV2Migration";
import { createLocker } from "./instructions/lockerInstructions";
import { createMeteoraMetadata } from "./instructions/meteoraMigration";
import {
  claimTradingFee,
  createConfig,
  partnerWithdrawMigrationFee,
  withdrawLeftover,
} from "./instructions/partnerInstructions";
import {
  createPoolWithSplToken,
  swap,
  SwapMode,
} from "./instructions/userInstructions";
import { derivePoolAuthority } from "./utils/accounts";
import {
  createDammV2Config,
  createDammV2Operator,
  createDammV2Program,
  createVirtualCurveProgram,
  DammV2OperatorPermission,
  encodePermissions,
  expectThrowsAsync,
  getDbcProgramErrorCodeHexString,
  getTokenAccount,
} from "./utils/common";
import { U64_MAX } from "./utils/constants";
import { designCurve } from "./utils/create_curve";
import { setDeprecatedMeteoraDammConfig } from "./utils/deprecatedMeteoraDamm";
import { getConfig, getDammV2Pool, getVirtualPool } from "./utils/fetcher";
import { LiteSVM } from "./utils/litesvmCompat";
import { generateAndFund, startSvm } from "./utils/svm";
import { createToken, mintSplTokenTo } from "./utils/token";
import { VirtualCurveProgram } from "./utils/types";

const DAMM_V2_MIGRATION_OPTION = 1;
const LOCKED_VESTING_PROGRESS = 2;
const CREATED_POOL_PROGRESS = 3;

const INVALID_MIGRATION_OPTION = getDbcProgramErrorCodeHexString(
  "InvalidMigrationOption"
);

describe("Operator migrates a meteora damm pool to damm v2", () => {
  let svm: LiteSVM;
  let admin: Keypair;
  let operator: Keypair;
  let partner: Keypair;
  let poolCreator: Keypair;
  let user: Keypair;
  let program: VirtualCurveProgram;
  let quoteMint: PublicKey;
  let dammConfig: PublicKey;
  let virtualPool: PublicKey;

  const migrationQuoteThreshold = 300; // 300 quote tokens
  const migrationFeePercentage = 10;

  // Creates a pool, buys until the curve completes, and creates the vesting locker,
  // so the pool is ready for migration
  async function createPoolReadyForMigration(): Promise<PublicKey> {
    const instructionParams = designCurve(
      1_000_000_000, // 1 billion tokens
      0.9, // percentage of the supply that is migrated
      migrationQuoteThreshold,
      DAMM_V2_MIGRATION_OPTION,
      6, // base decimals
      9, // quote decimals
      50, // creator trading fee percentage
      0, // collect fee mode: quote token
      {
        amountPerPeriod: new BN(123456),
        cliffDurationFromMigrationTime: new BN(0),
        frequency: new BN(1),
        numberOfPeriod: new BN(120),
        cliffUnlockAmount: new BN(123456),
      },
      {
        feePercentage: migrationFeePercentage,
        creatorFeePercentage: 50,
      }
    );
    instructionParams.partnerLiquidityPercentage = 20;
    instructionParams.partnerPermanentLockedLiquidityPercentage = 55;
    instructionParams.creatorLiquidityPercentage = 20;
    instructionParams.creatorPermanentLockedLiquidityPercentage = 5;

    const config = await createConfig(svm, program, {
      payer: partner,
      leftoverReceiver: partner.publicKey,
      feeClaimer: partner.publicKey,
      quoteMint,
      instructionParams,
    });
    const pool = await createPoolWithSplToken(svm, program, {
      payer: poolCreator,
      poolCreator,
      quoteMint,
      config,
      instructionParams: { name: "test token", symbol: "TEST", uri: "abc.com" },
    });

    // 20% over the threshold, so that the buy completes the curve after fees
    const amountIn = getConfig(svm, program, config)
      .migrationQuoteThreshold.muln(6)
      .divn(5);
    mintSplTokenTo(
      svm,
      user,
      quoteMint,
      admin,
      user.publicKey,
      amountIn.toNumber()
    );
    await swap(svm, program, {
      config,
      payer: user,
      pool,
      inputTokenMint: quoteMint,
      outputTokenMint: getVirtualPool(svm, program, pool).baseMint,
      amountIn,
      minimumAmountOut: new BN(0),
      swapMode: SwapMode.PartialFill,
      referralTokenAccount: null,
    });
    await createLocker(svm, program, { payer: admin, virtualPool: pool });

    return pool;
  }

  function getTokenBalance(mint: PublicKey, owner: PublicKey): bigint {
    const tokenAccount = getAssociatedTokenAddressSync(mint, owner);
    return getTokenAccount(svm, tokenAccount)?.amount ?? BigInt(0);
  }

  function getDammV2Position(position: PublicKey) {
    return createDammV2Program().coder.accounts.decode(
      "position",
      Buffer.from(svm.getAccount(position).data)
    );
  }

  before(async () => {
    svm = startSvm();
    admin = generateAndFund(svm);
    operator = generateAndFund(svm);
    partner = generateAndFund(svm);
    poolCreator = generateAndFund(svm);
    user = generateAndFund(svm);
    program = createVirtualCurveProgram();
    quoteMint = createToken(svm, admin, admin.publicKey, 9);

    await createOperatorAccount(svm, program, {
      admin,
      whitelistedAddress: operator.publicKey,
      permissions: [OperatorPermission.MigrateMeteoraDammToDammV2],
    });
    await createDammV2Operator(svm, {
      whitelistAddress: admin.publicKey,
      admin,
      permission: encodePermissions([DammV2OperatorPermission.CreateConfigKey]),
    });
    dammConfig = await createDammV2Config(
      svm,
      admin,
      derivePoolAuthority(),
      1 // Timestamp
    );

    virtualPool = await createPoolReadyForMigration();
    setDeprecatedMeteoraDammConfig(
      svm,
      getVirtualPool(svm, program, virtualPool).config
    );
  });

  it("Rejects the permissionless damm v2 migration", async () => {
    await expectThrowsAsync(
      () =>
        migrateToDammV2(svm, program, {
          payer: admin,
          virtualPool,
          dammConfig,
        }),
      INVALID_MIGRATION_OPTION
    );
  });

  it("Rejects an operator without the permission", async () => {
    const otherOperator = generateAndFund(svm);
    await createOperatorAccount(svm, program, {
      admin,
      whitelistedAddress: otherOperator.publicKey,
      permissions: [
        OperatorPermission.ClaimProtocolFee,
        OperatorPermission.ZapProtocolFee,
        OperatorPermission.CreateTokenBadge,
        OperatorPermission.CloseTokenBadge,
        OperatorPermission.RevokeTransferHook,
      ],
    });

    await expectThrowsAsync(
      () =>
        migrateMeteoraDammToDammV2(svm, program, {
          operator: otherOperator,
          payer: admin,
          virtualPool,
          dammConfig,
        }),
      getDbcProgramErrorCodeHexString("InvalidPermission")
    );
  });

  it("Rejects a pool whose config already targets damm v2", async () => {
    const dammV2TargetPool = await createPoolReadyForMigration();

    await expectThrowsAsync(
      () =>
        migrateMeteoraDammToDammV2(svm, program, {
          operator,
          payer: admin,
          virtualPool: dammV2TargetPool,
          dammConfig,
        }),
      INVALID_MIGRATION_OPTION
    );
  });

  it("Migrates the pool and gives each party its share of the liquidity", async () => {
    const poolBefore = getVirtualPool(svm, program, virtualPool);
    expect(poolBefore.migrationProgress).eq(LOCKED_VESTING_PROGRESS);
    const quoteVaultBefore = getTokenAccount(svm, poolBefore.quoteVault).amount;

    const migration = await migrateMeteoraDammToDammV2(svm, program, {
      operator,
      payer: admin,
      virtualPool,
      dammConfig,
    });

    const poolAfter = getVirtualPool(svm, program, virtualPool);
    expect(poolAfter.migrationProgress).eq(CREATED_POOL_PROGRESS);
    expect(poolAfter.isMigrated).eq(1);

    const dammPool = getDammV2Pool(svm, migration.pool);
    expect(dammPool.tokenAMint.toString()).eq(poolBefore.baseMint.toString());
    expect(dammPool.tokenBMint.toString()).eq(quoteMint.toString());

    const depositedBase = getTokenAccount(svm, migration.tokenAVault).amount;
    const depositedQuote = getTokenAccount(svm, migration.tokenBVault).amount;
    const quoteVaultAfter = getTokenAccount(svm, poolBefore.quoteVault).amount;
    expect(depositedBase > BigInt(0)).to.be.true;
    expect(quoteVaultBefore - quoteVaultAfter).eq(depositedQuote);

    // Everything except the migration fee and the protocol fee goes to the new pool.
    // Rounding can leave a few of the smallest units behind.
    const quoteToMigrate =
      (BigInt(migrationQuoteThreshold) *
        BigInt(10 ** 9) *
        BigInt(100 - migrationFeePercentage)) /
        BigInt(100) -
      BigInt(poolAfter.protocolMigrationQuoteFeeAmount.toString());
    expect(Number(quoteToMigrate - depositedQuote)).within(0, 10);

    // The partner has the larger share, so the partner owns the first position
    expect(
      getTokenAccount(svm, migration.firstPositionNftAccount).owner.toString()
    ).eq(partner.publicKey.toString());
    expect(
      getTokenAccount(svm, migration.secondPositionNftAccount).owner.toString()
    ).eq(poolCreator.publicKey.toString());

    const percentageOfPool = (liquidity: InstanceType<typeof BN>) =>
      liquidity.muln(10_000).div(dammPool.liquidity).toNumber() / 100;
    const partnerPosition = getDammV2Position(migration.firstPosition);
    const creatorPosition = getDammV2Position(migration.secondPosition);
    expect(percentageOfPool(partnerPosition.unlockedLiquidity)).closeTo(
      20,
      0.01
    );
    expect(percentageOfPool(partnerPosition.permanentLockedLiquidity)).closeTo(
      55,
      0.01
    );
    expect(percentageOfPool(creatorPosition.unlockedLiquidity)).closeTo(
      20,
      0.01
    );
    expect(percentageOfPool(creatorPosition.permanentLockedLiquidity)).closeTo(
      5,
      0.01
    );
  });

  it("Rejects a second migration of the same pool", async () => {
    await expectThrowsAsync(
      () =>
        migrateMeteoraDammToDammV2(svm, program, {
          operator,
          payer: admin,
          virtualPool,
          dammConfig,
        }),
      getDbcProgramErrorCodeHexString("NotPermitToDoThisAction")
    );
  });

  it("Partner and creator withdraw the migration fee and trading fee", async () => {
    const withdrawals = [
      {
        owner: partner,
        withdraw: () =>
          partnerWithdrawMigrationFee(svm, program, { partner, virtualPool }),
      },
      {
        owner: poolCreator,
        withdraw: () =>
          creatorWithdrawMigrationFee(svm, program, {
            creator: poolCreator,
            virtualPool,
          }),
      },
      {
        owner: partner,
        withdraw: () =>
          claimTradingFee(svm, program, {
            feeClaimer: partner,
            pool: virtualPool,
            maxBaseAmount: U64_MAX,
            maxQuoteAmount: U64_MAX,
          }),
      },
      {
        owner: poolCreator,
        withdraw: () =>
          claimCreatorTradingFee(svm, program, {
            creator: poolCreator,
            pool: virtualPool,
            maxBaseAmount: U64_MAX,
            maxQuoteAmount: U64_MAX,
          }),
      },
    ];

    for (const { owner, withdraw } of withdrawals) {
      const balanceBefore = getTokenBalance(quoteMint, owner.publicKey);
      await withdraw();
      const balanceAfter = getTokenBalance(quoteMint, owner.publicKey);
      expect(balanceAfter > balanceBefore).to.be.true;
    }
  });

  it("Leftover receiver gets the leftover base token", async () => {
    const { baseMint } = getVirtualPool(svm, program, virtualPool);
    const balanceBefore = getTokenBalance(baseMint, partner.publicKey);

    await withdrawLeftover(svm, program, { payer: admin, virtualPool });

    expect(getTokenBalance(baseMint, partner.publicKey) > balanceBefore).to.be
      .true;
  });

  // transfer_pool_creator reads the meteora damm metadata account for every pool on a meteora damm config
  it("Creator transfers the pool creator role once the meteora damm metadata exists", async () => {
    const newCreator = Keypair.generate().publicKey;
    await createMeteoraMetadata(svm, program, {
      payer: poolCreator,
      virtualPool,
      config: getVirtualPool(svm, program, virtualPool).config,
    });

    await transferCreator(svm, program, virtualPool, poolCreator, newCreator);

    expect(getVirtualPool(svm, program, virtualPool).creator.toString()).eq(
      newCreator.toString()
    );
  });
});
