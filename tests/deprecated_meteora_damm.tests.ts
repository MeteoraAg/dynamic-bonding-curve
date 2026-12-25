import { NATIVE_MINT } from "@solana/spl-token";
import { Keypair, LAMPORTS_PER_SOL, PublicKey } from "@solana/web3.js";
import { BN } from "bn.js";
import { expect } from "chai";
import {
  claimCreatorTradingFee,
  creatorWithdrawMigrationFee,
  creatorWithdrawSurplus,
  transferCreator,
} from "./instructions/creatorInstructions";
import { createLocker } from "./instructions/lockerInstructions";
import {
  createMeteoraMetadata,
  creatorClaimLpDamm,
  lockLpDamm,
  migrateToMeteoraDamm,
  partnerClaimLpDamm,
} from "./instructions/meteoraMigration";
import {
  BaseFee,
  claimTradingFee,
  ConfigParameters,
  createConfig,
  CreateConfigParams,
  partnerWithdrawMigrationFee,
  partnerWithdrawSurplus,
  withdrawLeftover,
} from "./instructions/partnerInstructions";
import {
  createPoolWithSplToken,
  swap,
  SwapMode,
  SwapParams,
} from "./instructions/userInstructions";
import { deriveDammPoolAddress, derivePoolAuthority } from "./utils/accounts";
import {
  createVirtualCurveProgram,
  expectThrowsAsync,
  getDbcProgramErrorCodeHexString,
} from "./utils/common";
import { MAX_SQRT_PRICE, MIN_SQRT_PRICE, U64_MAX } from "./utils/constants";
import { designCurve } from "./utils/create_curve";
import {
  METEORA_DAMM_MIGRATION_OPTION,
  setDeprecatedMeteoraDammConfig,
  setMeteoraDammConfig,
  setMeteoraDammLockEscrow,
  setMigratedMeteoraDammPool,
} from "./utils/deprecatedMeteoraDamm";
import { getConfig, getVirtualPool } from "./utils/fetcher";
import { LiteSVM } from "./utils/litesvmCompat";
import { generateAndFund, startSvm } from "./utils/svm";
import { createToken, getTokenBalance, mintSplTokenTo } from "./utils/token";
import { VirtualCurveProgram } from "./utils/types";

const DAMM_V2_MIGRATION_OPTION = 1;

const DEPRECATED_MIGRATION_OPTION = getDbcProgramErrorCodeHexString(
  "DeprecatedMigrationOption"
);
const DEPRECATED_ENDPOINT =
  getDbcProgramErrorCodeHexString("DeprecatedEndpoint");
const NOT_PERMIT_TO_DO_THIS_ACTION = getDbcProgramErrorCodeHexString(
  "NotPermitToDoThisAction"
);

const poolParams = {
  name: "test token",
  symbol: "TEST",
  uri: "abc.com",
};

describe("Deprecated meteora damm migration", () => {
  let svm: LiteSVM;
  let partner: Keypair;
  let poolCreator: Keypair;
  let program: VirtualCurveProgram;
  let instructionParams: ConfigParameters;

  beforeEach(async () => {
    svm = startSvm();
    partner = generateAndFund(svm);
    poolCreator = generateAndFund(svm);
    program = createVirtualCurveProgram();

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

    const baseFee: BaseFee = {
      cliffFeeNumerator: new BN(2_500_000),
      firstFactor: 0,
      secondFactor: new BN(0),
      thirdFactor: new BN(0),
      baseFeeMode: 0,
    };

    instructionParams = {
      poolFees: {
        baseFee,
        dynamicFee: null,
      },
      activationType: 0,
      collectFeeMode: 0,
      migrationOption: DAMM_V2_MIGRATION_OPTION,
      tokenType: 0, // spl token
      tokenDecimal: 6,
      migrationQuoteThreshold: new BN(LAMPORTS_PER_SOL * 5),
      partnerLiquidityPercentage: 0,
      creatorLiquidityPercentage: 0,
      partnerPermanentLockedLiquidityPercentage: 95,
      creatorPermanentLockedLiquidityPercentage: 5,
      sqrtStartPrice: MIN_SQRT_PRICE.shln(32),
      lockedVesting: {
        amountPerPeriod: new BN(0),
        cliffDurationFromMigrationTime: new BN(0),
        frequency: new BN(0),
        numberOfPeriod: new BN(0),
        cliffUnlockAmount: new BN(0),
      },
      migrationFeeOption: 0,
      tokenSupply: null,
      creatorTradingFeePercentage: 0,
      tokenUpdateAuthority: 0,
      migrationFee: {
        feePercentage: 0,
        creatorFeePercentage: 0,
      },
      migratedPoolFee: {
        collectFeeMode: 0,
        dynamicFee: 0,
        poolFeeBps: 0,
      },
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
      poolCreationFee: new BN(0),
      migratedPoolBaseFeeMode: 0,
      migratedPoolMarketCapFeeSchedulerParams: null,
      enableFirstSwapWithMinFee: false,
      compoundingFeeBps: 0,
      curve: curves,
    };
  });

  it("Patches an existing config into meteora damm migration option", async () => {
    const config = await createConfig(svm, program, {
      payer: partner,
      leftoverReceiver: partner.publicKey,
      feeClaimer: partner.publicKey,
      quoteMint: NATIVE_MINT,
      instructionParams,
    });

    const beforePatch = getConfig(svm, program, config);
    expect(beforePatch.migrationOption).eq(DAMM_V2_MIGRATION_OPTION);

    setDeprecatedMeteoraDammConfig(svm, config);

    const afterPatch = getConfig(svm, program, config);
    expect(afterPatch.migrationOption).eq(METEORA_DAMM_MIGRATION_OPTION);
    expect(afterPatch.collectFeeMode).eq(beforePatch.collectFeeMode);
    expect(afterPatch.activationType).eq(beforePatch.activationType);
    expect(afterPatch.tokenType).eq(beforePatch.tokenType);
  });

  it("Fails to create config with meteora damm migration option", async () => {
    instructionParams.migrationOption = METEORA_DAMM_MIGRATION_OPTION;

    const params: CreateConfigParams<ConfigParameters> = {
      payer: partner,
      leftoverReceiver: partner.publicKey,
      feeClaimer: partner.publicKey,
      quoteMint: NATIVE_MINT,
      instructionParams,
    };

    await expectThrowsAsync(async () => {
      await createConfig(svm, program, params);
    }, DEPRECATED_MIGRATION_OPTION);
  });

  it("Fails to create spl token pool from a meteora damm config", async () => {
    const config = await createConfig(svm, program, {
      payer: partner,
      leftoverReceiver: partner.publicKey,
      feeClaimer: partner.publicKey,
      quoteMint: NATIVE_MINT,
      instructionParams,
    });
    setDeprecatedMeteoraDammConfig(svm, config);

    await expectThrowsAsync(async () => {
      await createPoolWithSplToken(svm, program, {
        poolCreator,
        payer: poolCreator,
        quoteMint: NATIVE_MINT,
        config,
        instructionParams: poolParams,
      });
    }, DEPRECATED_MIGRATION_OPTION);
  });
});

// Pools created before the deprecation still use a config with MigrationOption::MeteoraDamm.
// They can no longer migrate to DAMM v1. A pool that already migrated must still be able to
// claim its LP, transfer its creator role, and withdraw its fees.
// The config is created as DAMM v2 and patched to DAMM v1 after the pool exists,
// because create_config and initialize_pool now reject DAMM v1.
describe("Existing meteora damm pool lifecycle", () => {
  let svm: LiteSVM;
  let admin: Keypair;
  let partner: Keypair;
  let poolCreator: Keypair;
  let newCreator: Keypair;
  let user: Keypair;
  let program: VirtualCurveProgram;
  let quoteMint: PublicKey;
  let config: PublicKey;
  let virtualPool: PublicKey;
  let dammConfig: PublicKey;

  const totalTokenSupply = 1_000_000_000; // 1 billion
  // 0.9% keeps designCurve fixed-supply math consistent with a migration fee
  const percentageSupplyOnMigration = 0.9;
  const migrationQuoteThreshold = 300; // 300 quote tokens
  const tokenBaseDecimal = 6;
  const tokenQuoteDecimal = 9;
  const creatorTradingFeePercentage = 50;
  const collectFeeMode = 0; // quote token
  const lockedVesting = {
    amountPerPeriod: new BN(123456),
    cliffDurationFromMigrationTime: new BN(0),
    frequency: new BN(1),
    numberOfPeriod: new BN(120),
    cliffUnlockAmount: new BN(123456),
  };
  const migrationFee = {
    feePercentage: 10,
    creatorFeePercentage: 50,
  };

  before(async () => {
    svm = startSvm();
    admin = generateAndFund(svm);
    partner = generateAndFund(svm);
    poolCreator = generateAndFund(svm);
    newCreator = generateAndFund(svm);
    user = generateAndFund(svm);
    program = createVirtualCurveProgram();
    quoteMint = createToken(svm, admin, admin.publicKey, tokenQuoteDecimal);
  });

  it("Partner creates a config with fixed supply, locked vesting and migration fee", async () => {
    const instructionParams = designCurve(
      totalTokenSupply,
      percentageSupplyOnMigration,
      migrationQuoteThreshold,
      DAMM_V2_MIGRATION_OPTION,
      tokenBaseDecimal,
      tokenQuoteDecimal,
      creatorTradingFeePercentage,
      collectFeeMode,
      lockedVesting,
      migrationFee
    );
    instructionParams.partnerLiquidityPercentage = 20;
    instructionParams.creatorLiquidityPercentage = 20;
    instructionParams.partnerPermanentLockedLiquidityPercentage = 55;
    instructionParams.creatorPermanentLockedLiquidityPercentage = 5;

    const params: CreateConfigParams<ConfigParameters> = {
      payer: partner,
      leftoverReceiver: partner.publicKey,
      feeClaimer: partner.publicKey,
      quoteMint,
      instructionParams,
    };
    config = await createConfig(svm, program, params);

    const configState = getConfig(svm, program, config);
    expect(configState.migrationOption).eq(DAMM_V2_MIGRATION_OPTION);
    expect(configState.fixedTokenSupplyFlag).eq(1);
    expect(configState.lockedVestingConfig.frequency.toNumber()).eq(1);
    expect(configState.migrationFeePercentage).eq(migrationFee.feePercentage);
  });

  it("Creates the pool, then the config becomes a meteora damm config", async () => {
    virtualPool = await createPoolWithSplToken(svm, program, {
      payer: poolCreator,
      poolCreator,
      quoteMint,
      config,
      instructionParams: poolParams,
    });
    setDeprecatedMeteoraDammConfig(svm, config);

    expect(getConfig(svm, program, config).migrationOption).eq(
      METEORA_DAMM_MIGRATION_OPTION
    );
  });

  it("Swaps over the curve", async () => {
    const configState = getConfig(svm, program, config);
    const virtualPoolState = getVirtualPool(svm, program, virtualPool);
    // 20% over the threshold so that the buy completes the curve after fees
    const amountIn = configState.migrationQuoteThreshold
      .mul(new BN(6))
      .div(new BN(5));
    mintSplTokenTo(
      svm,
      user,
      quoteMint,
      admin,
      user.publicKey,
      amountIn.toNumber()
    );

    const params: SwapParams = {
      config,
      payer: user,
      pool: virtualPool,
      inputTokenMint: quoteMint,
      outputTokenMint: virtualPoolState.baseMint,
      amountIn,
      minimumAmountOut: new BN(0),
      swapMode: SwapMode.PartialFill,
      referralTokenAccount: null,
    };
    await swap(svm, program, params);
  });

  it("Creates the locker for locked vesting", async () => {
    await createLocker(svm, program, {
      payer: admin,
      virtualPool,
    });
    expect(getVirtualPool(svm, program, virtualPool).migrationProgress).eq(2);
  });

  it("Creates meteora damm migration metadata", async () => {
    await createMeteoraMetadata(svm, program, {
      payer: admin,
      virtualPool,
      config,
    });
  });

  it("Rejects the migration to meteora damm", async () => {
    dammConfig = await setMeteoraDammConfig(svm, derivePoolAuthority());

    await expectThrowsAsync(
      () =>
        migrateToMeteoraDamm(svm, program, {
          payer: admin,
          virtualPool,
          dammConfig,
        }),
      DEPRECATED_ENDPOINT
    );
  });

  describe("Pool that already migrated to meteora damm", () => {
    // All amounts differ, so that a claim of the wrong share gives a wrong balance
    const lpAmounts = {
      partnerLockedLiquidity: new BN(55_000),
      partnerLiquidity: new BN(20_000),
      creatorLockedLiquidity: new BN(5_000),
      creatorLiquidity: new BN(10_000),
    };
    const lpLocked = { partnerLockedStatus: 1, creatorLockedStatus: 1 };
    const lpLockedAndClaimed = {
      ...lpLocked,
      partnerClaimStatus: 1,
      creatorClaimStatus: 1,
    };

    function transferToNewCreator() {
      return transferCreator(
        svm,
        program,
        virtualPool,
        poolCreator,
        newCreator.publicKey
      );
    }

    async function expectBalanceIncrease(
      mint: PublicKey,
      owner: PublicKey,
      withdraw: () => Promise<unknown>
    ) {
      const balanceBefore = getTokenBalance(svm, mint, owner);
      await withdraw();
      expect(getTokenBalance(svm, mint, owner) > balanceBefore).to.be.true;
    }

    it("Rejects locking LP into a lock escrow created before the deprecation", async () => {
      const lpMint = await setMigratedMeteoraDammPool(
        svm,
        program,
        admin,
        virtualPool,
        lpAmounts
      );
      const dammPool = deriveDammPoolAddress(
        dammConfig,
        getVirtualPool(svm, program, virtualPool).baseMint,
        quoteMint
      );
      await setMeteoraDammLockEscrow(svm, dammPool, lpMint, partner.publicKey);

      await expectThrowsAsync(
        () =>
          lockLpDamm(svm, program, {
            payer: admin,
            virtualPool,
            dammPool,
            owner: partner.publicKey,
          }),
        DEPRECATED_ENDPOINT
      );
    });

    const incompleteLpStates = [
      { missing: "partner LP is not locked", flag: "partnerLockedStatus" },
      { missing: "creator LP is not locked", flag: "creatorLockedStatus" },
      { missing: "partner LP is not claimed", flag: "partnerClaimStatus" },
      { missing: "creator LP is not claimed", flag: "creatorClaimStatus" },
    ];
    for (const { missing, flag } of incompleteLpStates) {
      it(`Rejects transfer pool creator when only the ${missing}`, async () => {
        await setMigratedMeteoraDammPool(svm, program, admin, virtualPool, {
          ...lpAmounts,
          ...lpLockedAndClaimed,
          [flag]: 0,
        });

        await expectThrowsAsync(
          transferToNewCreator,
          NOT_PERMIT_TO_DO_THIS_ACTION
        );
      });
    }

    it("Partner and creator claim LP", async () => {
      const lpMint = await setMigratedMeteoraDammPool(
        svm,
        program,
        admin,
        virtualPool,
        { ...lpAmounts, ...lpLocked }
      );

      await partnerClaimLpDamm(svm, program, { payer: partner, virtualPool });
      await creatorClaimLpDamm(svm, program, {
        payer: poolCreator,
        virtualPool,
      });

      expect(getTokenBalance(svm, lpMint, partner.publicKey)).eq(
        BigInt(20_000)
      );
      expect(getTokenBalance(svm, lpMint, poolCreator.publicKey)).eq(
        BigInt(10_000)
      );
    });

    it("Transfers pool creator after LP is locked and claimed", async () => {
      await transferToNewCreator();

      expect(getVirtualPool(svm, program, virtualPool).creator.toString()).eq(
        newCreator.publicKey.toString()
      );
    });

    it("Partner and new creator claim trading fees", async () => {
      await expectBalanceIncrease(quoteMint, partner.publicKey, () =>
        claimTradingFee(svm, program, {
          feeClaimer: partner,
          pool: virtualPool,
          maxBaseAmount: U64_MAX,
          maxQuoteAmount: U64_MAX,
        })
      );
      await expectBalanceIncrease(quoteMint, newCreator.publicKey, () =>
        claimCreatorTradingFee(svm, program, {
          creator: newCreator,
          pool: virtualPool,
          maxBaseAmount: U64_MAX,
          maxQuoteAmount: U64_MAX,
        })
      );
    });

    // The buy stops exactly at the migration threshold, so the surplus amount is 0
    it("Partner and new creator withdraw surplus", async () => {
      await partnerWithdrawSurplus(svm, program, {
        feeClaimer: partner,
        virtualPool,
      });
      await creatorWithdrawSurplus(svm, program, {
        creator: newCreator,
        virtualPool,
      });

      const virtualPoolState = getVirtualPool(svm, program, virtualPool);
      expect(virtualPoolState.isPartnerWithdrawSurplus).eq(1);
      expect(virtualPoolState.isCreatorWithdrawSurplus).eq(1);
    });

    it("Partner and new creator withdraw migration fee", async () => {
      await expectBalanceIncrease(quoteMint, partner.publicKey, () =>
        partnerWithdrawMigrationFee(svm, program, { partner, virtualPool })
      );
      await expectBalanceIncrease(quoteMint, newCreator.publicKey, () =>
        creatorWithdrawMigrationFee(svm, program, {
          creator: newCreator,
          virtualPool,
        })
      );
    });

    it("Withdraws leftover", async () => {
      const { baseMint } = getVirtualPool(svm, program, virtualPool);
      await expectBalanceIncrease(baseMint, partner.publicKey, () =>
        withdrawLeftover(svm, program, { payer: admin, virtualPool })
      );
    });
  });
});
