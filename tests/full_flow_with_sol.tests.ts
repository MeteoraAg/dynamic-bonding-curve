import { NATIVE_MINT } from "@solana/spl-token";
import { Keypair, LAMPORTS_PER_SOL, PublicKey } from "@solana/web3.js";
import { BN } from "bn.js";
import { expect } from "chai";
import {
  createOperatorAccount,
  OperatorPermission,
} from "./instructions/adminInstructions";
import { migrateMeteoraDammToDammV2 } from "./instructions/dammV2Migration";
import { createMeteoraMetadata } from "./instructions/meteoraMigration";
import {
  BaseFee,
  ClaimTradeFeeParams,
  claimTradingFee,
  ConfigParameters,
  createConfig,
  CreateConfigParams,
  partnerWithdrawSurplus,
} from "./instructions/partnerInstructions";
import {
  createPoolWithSplToken,
  swap,
  SwapMode,
  SwapParams,
} from "./instructions/userInstructions";
import { derivePoolAuthority } from "./utils/accounts";
import {
  createDammV2Config,
  createDammV2Operator,
  createVirtualCurveProgram,
  DammV2OperatorPermission,
  encodePermissions,
  expectThrowsAsync,
  getDbcProgramErrorCodeHexString,
  getMint,
} from "./utils/common";
import {
  FLASH_RENT_FUND,
  MAX_SQRT_PRICE,
  MIN_SQRT_PRICE,
  U64_MAX,
} from "./utils/constants";
import { setDeprecatedMeteoraDammConfig } from "./utils/deprecatedMeteoraDamm";
import { getVirtualPool } from "./utils/fetcher";
import { LiteSVM } from "./utils/litesvmCompat";
import { generateAndFund, startSvm } from "./utils/svm";
import { Pool, VirtualCurveProgram } from "./utils/types";

describe("Full flow with spl-token", () => {
  let svm: LiteSVM;
  let admin: Keypair;
  let operator: Keypair;
  let partner: Keypair;
  let user: Keypair;
  let poolCreator: Keypair;
  let program: VirtualCurveProgram;
  let config: PublicKey;
  let virtualPool: PublicKey;
  let virtualPoolState: Pool;

  before(async () => {
    svm = startSvm();
    admin = generateAndFund(svm);
    operator = generateAndFund(svm);
    partner = generateAndFund(svm);
    user = generateAndFund(svm);
    poolCreator = generateAndFund(svm);
    program = createVirtualCurveProgram();
  });

  it("Admin create operator with claim protocol fee and migration permissions", async () => {
    await createOperatorAccount(svm, program, {
      admin,
      whitelistedAddress: operator.publicKey,
      permissions: [
        OperatorPermission.ClaimProtocolFee,
        OperatorPermission.MigrateMeteoraDammToDammV2,
      ],
    });
  });

  it("Partner create config", async () => {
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
      collectFeeMode: 0,
      migrationOption: 1,
      tokenType: 0, // spl_token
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
      poolCreationFee: new BN(0),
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
      enableFirstSwapWithMinFee: false,
      compoundingFeeBps: 0,
      migratedPoolBaseFeeMode: 0,
      migratedPoolMarketCapFeeSchedulerParams: null,
      curve: curves,
    };
    const params: CreateConfigParams<ConfigParameters> = {
      payer: partner,
      leftoverReceiver: partner.publicKey,
      feeClaimer: partner.publicKey,
      quoteMint: NATIVE_MINT,
      instructionParams,
    };
    config = await createConfig(svm, program, params);
  });

  it("Create spl pool from config", async () => {
    virtualPool = await createPoolWithSplToken(svm, program, {
      poolCreator,
      payer: operator,
      quoteMint: NATIVE_MINT,
      config,
      instructionParams: {
        name: "test token spl",
        symbol: "TEST",
        uri: "abc.com",
      },
    });
    setDeprecatedMeteoraDammConfig(svm, config);
    virtualPoolState = getVirtualPool(svm, program, virtualPool);

    // validate freeze authority
    const baseMintData = getMint(svm, virtualPoolState.baseMint);
    expect(baseMintData.freezeAuthority.toString()).eq(
      PublicKey.default.toString()
    );
    expect(baseMintData.mintAuthorityOption).eq(0);
  });

  it("Swap", async () => {
    const params: SwapParams = {
      config,
      payer: user,
      pool: virtualPool,
      inputTokenMint: NATIVE_MINT,
      outputTokenMint: virtualPoolState.baseMint,
      amountIn: new BN(LAMPORTS_PER_SOL * 5.5),
      minimumAmountOut: new BN(0),
      swapMode: SwapMode.PartialFill,
      referralTokenAccount: null,
    };
    await swap(svm, program, params);
  });

  it("Create meteora metadata", async () => {
    await createMeteoraMetadata(svm, program, {
      payer: admin,
      virtualPool,
      config,
    });
  });

  it("Operator migrates to Damm v2 Pool", async () => {
    const poolAuthority = derivePoolAuthority();
    await createDammV2Operator(svm, {
      whitelistAddress: admin.publicKey,
      admin,
      permission: encodePermissions([DammV2OperatorPermission.CreateConfigKey]),
    });
    const dammConfig = await createDammV2Config(
      svm,
      admin,
      poolAuthority,
      1 // Timestamp
    );

    const beforePoolAuthorityLamport = svm.getBalance(poolAuthority);

    expect(beforePoolAuthorityLamport.toString()).eq(
      FLASH_RENT_FUND.toString()
    );

    await migrateMeteoraDammToDammV2(svm, program, {
      operator,
      payer: admin,
      virtualPool,
      dammConfig,
    });

    const afterPoolAuthorityLamport = svm.getBalance(poolAuthority);

    expect(afterPoolAuthorityLamport.toString()).eq(FLASH_RENT_FUND.toString());
    expect(getVirtualPool(svm, program, virtualPool).isMigrated).eq(1);

    // validate mint authority
    const baseMintData = getMint(svm, virtualPoolState.baseMint);
    expect(baseMintData.mintAuthorityOption).eq(0);
  });

  it("Partner withdraw surplus", async () => {
    // partner withdraw surplus
    await partnerWithdrawSurplus(svm, program, {
      feeClaimer: partner,
      virtualPool,
    });
  });

  it("Partner can not withdraw again", async () => {
    await expectThrowsAsync(
      () =>
        partnerWithdrawSurplus(svm, program, {
          feeClaimer: partner,
          virtualPool,
        }),
      getDbcProgramErrorCodeHexString("SurplusHasBeenWithdraw")
    );
  });

  it("Partner claim trading fee", async () => {
    const claimTradingFeeParams: ClaimTradeFeeParams = {
      feeClaimer: partner,
      pool: virtualPool,
      maxBaseAmount: new BN(U64_MAX),
      maxQuoteAmount: new BN(U64_MAX),
    };
    await claimTradingFee(svm, program, claimTradingFeeParams);
  });
});
