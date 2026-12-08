import { BN } from "@anchor-lang/core";
import { NATIVE_MINT } from "@solana/spl-token";
import {
  AccountMeta,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  Transaction,
} from "@solana/web3.js";
import { expect } from "chai";
import { FailedTransactionMetadata } from "litesvm";
import {
  claimProtocolPoolCreationFee,
  buildClaimProtocolFee2Transaction,
  createOperatorAccount,
  OperatorPermission,
} from "./instructions/adminInstructions";
import {
  ActionGroup,
  actionGroupMask,
  ALL_ACTIONS_DISABLED,
  allActionsDisabledExcept,
  closeCircuitBreaker,
  eventCpiAccountMetas,
  getCircuitBreaker,
  initializeCircuitBreaker,
  setDisabledActions,
} from "./instructions/circuitBreaker";
import {
  claimCreatorTradingFee,
  claimCreatorTradingFee2,
  creatorWithdrawMigrationFee,
  creatorWithdrawSurplus,
  transferCreator,
} from "./instructions/creatorInstructions";
import {
  createMeteoraDammV2Metadata,
  migrateToDammV2,
} from "./instructions/dammV2Migration";
import { createLocker } from "./instructions/lockerInstructions";
import {
  createMeteoraMetadata,
  creatorClaimLpDamm,
  lockLpForCreatorDamm,
  lockLpForPartnerDamm,
  migrateToMeteoraDamm,
  partnerClaimLpDamm,
} from "./instructions/meteoraMigration";
import {
  BaseFee,
  claimPartnerPoolCreationFee,
  claimTradingFee,
  claimTradingFee2,
  ConfigParameters,
  createConfig,
  createConfig2,
  createConfig2WithTransferHook,
  createConfigWithTransferHook,
  createPartnerMetadata,
  partnerWithdrawMigrationFee,
  partnerWithdrawSurplus,
  withdrawLeftover,
} from "./instructions/partnerInstructions";
import {
  createPoolWithSplToken,
  createPoolWithToken2022,
  createPoolWithToken2022TransferHook,
  createVirtualPoolMetadata,
  swap,
  swap2,
  SwapMode,
  swapWithTransferHook,
} from "./instructions/userInstructions";
import {
  deriveEventAuthority,
  derivePoolAuthority,
  deriveProtocolFeeAuthority,
} from "./utils/accounts";
import {
  createDammConfig,
  createDammV2Config,
  createDammV2Operator,
  createVirtualCurveProgram,
  DammV2OperatorPermission,
  encodePermissions,
  expectThrowsAsync,
  getOrCreateAta,
  getTokenAccount,
} from "./utils/common";
import {
  MAX_SQRT_PRICE,
  MIN_SQRT_PRICE,
  TRANSFER_HOOK_COUNTER_PROGRAM_ID,
  U64_MAX,
} from "./utils/constants";
import { setDeprecatedMeteoraDammConfig } from "./utils/deprecatedMeteoraDamm";
import { getVirtualPool } from "./utils/fetcher";
import { generateAndFund, startSvm } from "./utils/svm";
import { initializeExtraAccountMetaList } from "./utils/transferHookCounter";
import { LiteSVM } from "./utils/litesvmCompat";
import { VirtualCurveProgram } from "./utils/types";

const ACTION_DISABLED = "ActionDisabled";

function configParameters(
  overrides: Partial<ConfigParameters> = {}
): ConfigParameters {
  const baseFee: BaseFee = {
    cliffFeeNumerator: new BN(2_500_000),
    firstFactor: 0,
    secondFactor: new BN(0),
    thirdFactor: new BN(0),
    baseFeeMode: 0,
  };

  const curve = [];
  for (let i = 1; i <= 16; i++) {
    curve.push({
      sqrtPrice:
        i == 16 ? MAX_SQRT_PRICE : MAX_SQRT_PRICE.muln(i * 5).divn(100),
      liquidity: U64_MAX.shln(30 + i),
    });
  }

  const noVesting = {
    vestingPercentage: 0,
    cliffDurationFromMigrationTime: 0,
    bpsPerPeriod: 0,
    numberOfPeriods: 0,
    frequency: 0,
  };

  return {
    poolFees: {
      baseFee,
      dynamicFee: null,
    },
    activationType: 0,
    collectFeeMode: 0,
    migrationOption: 1,
    tokenType: 0,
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
    migrationFeeOption: 0,
    tokenSupply: null,
    creatorTradingFeePercentage: 50,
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
    creatorLiquidityVestingInfo: noVesting,
    partnerLiquidityVestingInfo: noVesting,
    poolCreationFee: new BN(0),
    curve,
    enableFirstSwapWithMinFee: false,
    compoundingFeeBps: 0,
    migratedPoolBaseFeeMode: 0,
    migratedPoolMarketCapFeeSchedulerParams: null,
    ...overrides,
  };
}

const LOCKED_VESTING = {
  amountPerPeriod: new BN(1_000_000),
  cliffDurationFromMigrationTime: new BN(0),
  frequency: new BN(1),
  numberOfPeriod: new BN(10),
  cliffUnlockAmount: new BN(1_000_000_000),
};

const POOL_INSTRUCTION_PARAMS = {
  name: "test token",
  symbol: "TEST",
  uri: "abc.com",
};

type Context = {
  svm: LiteSVM;
  program: VirtualCurveProgram;
  admin: Keypair;
  operator: Keypair;
  partner: Keypair;
  poolCreator: Keypair;
  user: Keypair;
};

async function setup(): Promise<Context> {
  const svm = startSvm();
  const program = createVirtualCurveProgram();
  const [admin, operator, partner, poolCreator, user] = Array.from(
    { length: 5 },
    () => generateAndFund(svm)
  );

  await createOperatorAccount(svm, program, {
    admin,
    whitelistedAddress: operator.publicKey,
    permissions: [OperatorPermission.CircuitBreaker],
  });
  await createDammV2Operator(svm, {
    whitelistAddress: admin.publicKey,
    admin,
    permission: encodePermissions([DammV2OperatorPermission.CreateConfigKey]),
  });

  return { svm, program, admin, operator, partner, poolCreator, user };
}

function setDisabled(ctx: Context, disabledActions: BN) {
  return setDisabledActions(ctx.svm, ctx.program, {
    operator: ctx.operator,
    disabledActions,
  });
}

function closeBreaker(ctx: Context) {
  return closeCircuitBreaker(ctx.svm, ctx.program, {
    operator: ctx.operator,
    rentReceiver: ctx.operator.publicKey,
  });
}

// The call fails with `ActionDisabled` when only `group` is disabled, and succeeds when every
// other group is disabled. Returns the result of the successful call. The circuit breaker is
// closed afterwards
async function expectGatedBy<T>(
  ctx: Context,
  group: ActionGroup,
  call: () => Promise<T>
): Promise<T> {
  await setDisabled(ctx, actionGroupMask(group));
  await expectThrowsAsync(call, ACTION_DISABLED);

  await setDisabled(ctx, allActionsDisabledExcept(group));
  const result = await call();

  await closeBreaker(ctx);
  return result;
}

// Completes the curve of a pool so it can migrate
async function completeCurve(ctx: Context, pool: PublicKey) {
  const poolState = getVirtualPool(ctx.svm, ctx.program, pool);
  await swap(ctx.svm, ctx.program, {
    config: poolState.config,
    payer: ctx.user,
    pool,
    inputTokenMint: NATIVE_MINT,
    outputTokenMint: poolState.baseMint,
    amountIn: new BN(LAMPORTS_PER_SOL * 5.5),
    minimumAmountOut: new BN(0),
    swapMode: SwapMode.PartialFill,
    referralTokenAccount: null,
  });
}

function sendWithoutSigverify(svm: LiteSVM, tx: Transaction, payer: Keypair) {
  tx.recentBlockhash = svm.latestBlockhash();
  tx.feePayer = payer.publicKey;
  tx.partialSign(payer);
  const result = svm.sendTransactionWithoutSigverify(tx);
  svm.expireBlockhash();
  if (result instanceof FailedTransactionMetadata) {
    throw Error(result.meta().logs().toString());
  }
}

describe("Circuit breaker", () => {
  describe("Operator endpoints", () => {
    let ctx: Context;

    beforeEach(async () => {
      ctx = await setup();
    });

    it("Requires the CircuitBreaker permission", async () => {
      const { svm, program, admin, operator } = ctx;
      const otherOperator = generateAndFund(svm);
      await createOperatorAccount(svm, program, {
        admin,
        whitelistedAddress: otherOperator.publicKey,
        permissions: Object.values(OperatorPermission)
          .filter((v): v is OperatorPermission => typeof v === "number")
          .filter((v) => v !== OperatorPermission.CircuitBreaker),
      });

      await expectThrowsAsync(
        () =>
          initializeCircuitBreaker(svm, program, {
            operator: otherOperator,
            disabledActions: ALL_ACTIONS_DISABLED,
          }),
        "InvalidPermission"
      );

      await initializeCircuitBreaker(svm, program, {
        operator,
        disabledActions: ALL_ACTIONS_DISABLED,
      });

      await expectThrowsAsync(
        () =>
          closeCircuitBreaker(svm, program, {
            operator: otherOperator,
            rentReceiver: otherOperator.publicKey,
          }),
        "InvalidPermission"
      );

      await closeBreaker(ctx);
      expect(getCircuitBreaker(svm, program)).to.be.null;
    });

    it("Rejects zero and unknown action groups", async () => {
      const { svm, program, operator } = ctx;
      for (const disabledActions of [
        new BN(0),
        ALL_ACTIONS_DISABLED.addn(1),
        new BN(1).shln(63),
      ]) {
        await expectThrowsAsync(
          () =>
            initializeCircuitBreaker(svm, program, {
              operator,
              disabledActions,
            }),
          "InvalidInput"
        );
      }

      await initializeCircuitBreaker(svm, program, {
        operator,
        disabledActions: ALL_ACTIONS_DISABLED,
      });
      expect(
        getCircuitBreaker(svm, program).disabledActions.toString()
      ).to.equal(ALL_ACTIONS_DISABLED.toString());
    });

    it("Initializes on an event authority that already holds lamports, and close returns them", async () => {
      const { svm, program, operator } = ctx;
      const eventAuthority = deriveEventAuthority();
      const prefund = 1_000_056;
      svm.setAccount(eventAuthority, {
        lamports: prefund,
        data: new Uint8Array(),
        owner: SystemProgram.programId,
        executable: false,
      });

      await initializeCircuitBreaker(svm, program, {
        operator,
        disabledActions: actionGroupMask(ActionGroup.Swap),
      });
      const account = svm.getAccount(eventAuthority);
      expect(account.lamports).to.be.greaterThan(prefund);
      expect(
        getCircuitBreaker(svm, program).disabledActions.toNumber()
      ).to.equal(1 << ActionGroup.Swap);

      const rentReceiver = Keypair.generate().publicKey;
      await closeCircuitBreaker(svm, program, { operator, rentReceiver });
      expect(Number(svm.getBalance(rentReceiver))).to.equal(account.lamports);
      expect(getCircuitBreaker(svm, program)).to.be.null;
    });
  });

  describe("Action groups on DAMM v2 pools", () => {
    let ctx: Context;
    let lockedVestingConfig: PublicKey;
    let fixedSupplyConfig: PublicKey;
    let token2022Config: PublicKey;
    let transferHookConfig: PublicKey;
    let pool: PublicKey;
    let transferHookPool: PublicKey;
    let dammConfig: PublicKey;

    before(async () => {
      ctx = await setup();
      dammConfig = await createDammV2Config(
        ctx.svm,
        ctx.admin,
        derivePoolAuthority(),
        1 // Timestamp
      );
    });

    it("PartnerAndCreatorManagement disables create_partner_metadata", async () => {
      const { svm, program, partner } = ctx;
      await expectGatedBy(ctx, ActionGroup.PartnerAndCreatorManagement, () =>
        createPartnerMetadata(svm, program, {
          name: "partner",
          website: "partner.com",
          logo: "partner.com/logo.png",
          feeClaimer: partner,
          payer: partner,
        })
      );
    });

    it("CreateConfig disables the config endpoints", async () => {
      const { svm, program, partner } = ctx;
      const base = {
        payer: partner,
        leftoverReceiver: partner.publicKey,
        feeClaimer: partner.publicKey,
        quoteMint: NATIVE_MINT,
      };

      lockedVestingConfig = await expectGatedBy(
        ctx,
        ActionGroup.CreateConfig,
        () =>
          createConfig(svm, program, {
            ...base,
            instructionParams: configParameters({
              lockedVesting: LOCKED_VESTING,
              poolCreationFee: new BN(LAMPORTS_PER_SOL),
            }),
          })
      );

      token2022Config = await expectGatedBy(ctx, ActionGroup.CreateConfig, () =>
        createConfig2(svm, program, {
          ...base,
          instructionParams: configParameters({ tokenType: 1 }),
          transferFee: null,
        })
      );

      transferHookConfig = await expectGatedBy(
        ctx,
        ActionGroup.CreateConfig,
        () =>
          createConfigWithTransferHook(svm, program, {
            ...base,
            instructionParams: configParameters({ tokenType: 1 }),
            transferHookProgram: TRANSFER_HOOK_COUNTER_PROGRAM_ID,
          })
      );

      await expectGatedBy(ctx, ActionGroup.CreateConfig, () =>
        createConfig2WithTransferHook(svm, program, {
          ...base,
          instructionParams: configParameters({ tokenType: 1 }),
          transferHookProgram: TRANSFER_HOOK_COUNTER_PROGRAM_ID,
          transferFee: null,
        })
      );

      fixedSupplyConfig = await createConfig(svm, program, {
        ...base,
        instructionParams: configParameters({
          tokenSupply: {
            preMigrationTokenSupply: new BN(2_500_000_000),
            postMigrationTokenSupply: new BN(2_200_000_000),
          },
        }),
      });
    });

    it("CreatePool disables the pool creation endpoints", async () => {
      const { svm, program, poolCreator } = ctx;
      const base = {
        poolCreator,
        payer: poolCreator,
        quoteMint: NATIVE_MINT,
        instructionParams: POOL_INSTRUCTION_PARAMS,
      };

      pool = await expectGatedBy(ctx, ActionGroup.CreatePool, () =>
        createPoolWithSplToken(svm, program, {
          ...base,
          config: lockedVestingConfig,
        })
      );

      await expectGatedBy(ctx, ActionGroup.CreatePool, () =>
        createPoolWithToken2022(svm, program, {
          ...base,
          config: token2022Config,
        })
      );

      transferHookPool = await expectGatedBy(ctx, ActionGroup.CreatePool, () =>
        createPoolWithToken2022TransferHook(svm, program, {
          ...base,
          config: transferHookConfig,
          transferHookProgram: TRANSFER_HOOK_COUNTER_PROGRAM_ID,
        })
      );
      await initializeExtraAccountMetaList(
        svm,
        poolCreator,
        getVirtualPool(svm, program, transferHookPool).baseMint
      );
    });

    it("PartnerAndCreatorManagement disables create_virtual_pool_metadata", async () => {
      const { svm, program, poolCreator } = ctx;
      await expectGatedBy(ctx, ActionGroup.PartnerAndCreatorManagement, () =>
        createVirtualPoolMetadata(svm, program, {
          virtualPool: pool,
          name: "pool",
          website: "pool.com",
          logo: "pool.com/logo.png",
          creator: poolCreator,
          payer: poolCreator,
        })
      );
    });

    it("Swap disables the swap endpoints", async () => {
      const { svm, program, user } = ctx;
      const poolState = getVirtualPool(svm, program, pool);
      const buy = {
        payer: user,
        inputTokenMint: NATIVE_MINT,
        minimumAmountOut: new BN(0),
        swapMode: SwapMode.PartialFill,
        referralTokenAccount: null,
        amountIn: new BN(LAMPORTS_PER_SOL / 10),
      };

      await expectGatedBy(ctx, ActionGroup.Swap, () =>
        swap(svm, program, {
          ...buy,
          config: lockedVestingConfig,
          pool,
          outputTokenMint: poolState.baseMint,
        })
      );

      await expectGatedBy(ctx, ActionGroup.Swap, () =>
        swap2(svm, program, {
          config: lockedVestingConfig,
          payer: user,
          pool,
          inputTokenMint: NATIVE_MINT,
          outputTokenMint: poolState.baseMint,
          amount0: new BN(LAMPORTS_PER_SOL / 10),
          amount1: new BN(0),
          swapMode: SwapMode.PartialFill,
          referralTokenAccount: null,
        })
      );

      await expectGatedBy(ctx, ActionGroup.Swap, () =>
        swapWithTransferHook(svm, program, {
          ...buy,
          config: transferHookConfig,
          pool: transferHookPool,
          outputTokenMint: getVirtualPool(svm, program, transferHookPool)
            .baseMint,
        })
      );
    });

    it("ClaimFee disables the partner and creator fee claims", async () => {
      const { svm, program, partner, poolCreator } = ctx;
      const amounts = { maxBaseAmount: U64_MAX, maxQuoteAmount: U64_MAX };

      await expectGatedBy(ctx, ActionGroup.ClaimFee, () =>
        claimTradingFee(svm, program, { feeClaimer: partner, pool, ...amounts })
      );
      await expectGatedBy(ctx, ActionGroup.ClaimFee, () =>
        claimTradingFee2(svm, program, {
          feeClaimer: partner,
          pool,
          ...amounts,
        })
      );
      await expectGatedBy(ctx, ActionGroup.ClaimFee, () =>
        claimCreatorTradingFee(svm, program, {
          creator: poolCreator,
          pool,
          ...amounts,
        })
      );
      await expectGatedBy(ctx, ActionGroup.ClaimFee, () =>
        claimCreatorTradingFee2(svm, program, {
          creator: poolCreator,
          pool,
          ...amounts,
        })
      );
      await expectGatedBy(ctx, ActionGroup.ClaimFee, () =>
        claimPartnerPoolCreationFee(
          svm,
          partner,
          lockedVestingConfig,
          pool,
          partner.publicKey
        )
      );
    });

    it("ClaimFee disables claim_protocol_fee2 only when the event authority and program lead the remaining accounts", async () => {
      const { svm, program, user } = ctx;
      const receiverTokenAccount = getOrCreateAta(
        svm,
        user,
        NATIVE_MINT,
        Keypair.generate().publicKey
      );
      const claim = async (leadingRemainingAccounts: AccountMeta[]) =>
        sendWithoutSigverify(
          svm,
          await buildClaimProtocolFee2Transaction(svm, program, {
            signer: deriveProtocolFeeAuthority(),
            pool,
            isTokenBase: false,
            receiverTokenAccount,
            leadingRemainingAccounts,
          }),
          user
        );

      await setDisabled(ctx, actionGroupMask(ActionGroup.ClaimFee));
      await expectThrowsAsync(
        () => claim(eventCpiAccountMetas()),
        ACTION_DISABLED
      );
      await expectThrowsAsync(
        () => claim(eventCpiAccountMetas().slice(0, 1)),
        "ConstraintAddress"
      );

      // A client built before the circuit breaker skips the check
      await claim([]);
      expect(
        Number(getTokenAccount(svm, receiverTokenAccount).amount)
      ).to.be.greaterThan(0);

      const claimedWithoutCheck = Number(
        getTokenAccount(svm, receiverTokenAccount).amount
      );
      await swap(svm, program, {
        config: lockedVestingConfig,
        payer: user,
        pool,
        inputTokenMint: NATIVE_MINT,
        outputTokenMint: getVirtualPool(svm, program, pool).baseMint,
        amountIn: new BN(LAMPORTS_PER_SOL / 10),
        minimumAmountOut: new BN(0),
        swapMode: SwapMode.PartialFill,
        referralTokenAccount: null,
      });

      await setDisabled(ctx, allActionsDisabledExcept(ActionGroup.ClaimFee));
      await claim(eventCpiAccountMetas());
      expect(
        Number(getTokenAccount(svm, receiverTokenAccount).amount)
      ).to.be.greaterThan(claimedWithoutCheck);
      await closeBreaker(ctx);
    });

    it("Admin and operator endpoints work while every action is disabled", async () => {
      const { svm, program, admin } = ctx;
      await setDisabled(ctx, ALL_ACTIONS_DISABLED);

      const claimOperator = generateAndFund(svm);
      await createOperatorAccount(svm, program, {
        admin,
        whitelistedAddress: claimOperator.publicKey,
        permissions: [OperatorPermission.ClaimProtocolFee],
      });
      await claimProtocolPoolCreationFee(svm, program, {
        operator: claimOperator,
        pool,
        claimFeeOperator: claimOperator.publicKey,
      });

      // close and initialize again in one transaction
      await setDisabled(ctx, ALL_ACTIONS_DISABLED);
      await closeBreaker(ctx);
    });

    it("Withdraw disables the surplus withdrawals", async () => {
      const { svm, program, partner, poolCreator } = ctx;
      await completeCurve(ctx, pool);

      await expectGatedBy(ctx, ActionGroup.Withdraw, () =>
        partnerWithdrawSurplus(svm, program, {
          feeClaimer: partner,
          virtualPool: pool,
        })
      );
      await expectGatedBy(ctx, ActionGroup.Withdraw, () =>
        creatorWithdrawSurplus(svm, program, {
          creator: poolCreator,
          virtualPool: pool,
        })
      );
    });

    it("Migration disables create_locker and migration_damm_v2", async () => {
      const { svm, program, admin } = ctx;

      await expectGatedBy(ctx, ActionGroup.Migration, () =>
        createLocker(svm, program, { payer: admin, virtualPool: pool })
      );
      await expectGatedBy(ctx, ActionGroup.Migration, () =>
        migrateToDammV2(svm, program, {
          payer: admin,
          virtualPool: pool,
          dammConfig,
          leadingRemainingAccounts: eventCpiAccountMetas(),
        })
      );
    });

    it("Withdraw disables withdraw_migration_fee", async () => {
      const { svm, program, partner, poolCreator } = ctx;
      await expectGatedBy(ctx, ActionGroup.Withdraw, () =>
        partnerWithdrawMigrationFee(svm, program, {
          partner,
          virtualPool: pool,
        })
      );
      await expectGatedBy(ctx, ActionGroup.Withdraw, () =>
        creatorWithdrawMigrationFee(svm, program, {
          creator: poolCreator,
          virtualPool: pool,
        })
      );
    });

    it("PartnerAndCreatorManagement disables transfer_pool_creator", async () => {
      const { svm, program, poolCreator } = ctx;
      await expectGatedBy(ctx, ActionGroup.PartnerAndCreatorManagement, () =>
        transferCreator(
          svm,
          program,
          pool,
          poolCreator,
          Keypair.generate().publicKey
        )
      );
    });

    it("create_locker skips the check without the optional accounts", async () => {
      const { svm, program, admin, poolCreator } = ctx;
      const legacyPool = await createPoolWithSplToken(svm, program, {
        poolCreator,
        payer: poolCreator,
        quoteMint: NATIVE_MINT,
        config: lockedVestingConfig,
        instructionParams: POOL_INSTRUCTION_PARAMS,
      });
      await completeCurve(ctx, legacyPool);

      await setDisabled(ctx, actionGroupMask(ActionGroup.Migration));
      await expectThrowsAsync(
        () =>
          createLocker(svm, program, { payer: admin, virtualPool: legacyPool }),
        ACTION_DISABLED
      );
      await createLocker(svm, program, {
        payer: admin,
        virtualPool: legacyPool,
        eventCpiAccounts: false,
      });
      await closeBreaker(ctx);
    });

    it("migration_damm_v2 checks only when the event authority and program lead the remaining accounts", async () => {
      const { svm, program, admin, poolCreator } = ctx;
      const legacyPool = await createPoolWithSplToken(svm, program, {
        poolCreator,
        payer: poolCreator,
        quoteMint: NATIVE_MINT,
        config: fixedSupplyConfig,
        instructionParams: POOL_INSTRUCTION_PARAMS,
      });
      await completeCurve(ctx, legacyPool);
      await createMeteoraDammV2Metadata(svm, program, {
        payer: admin,
        virtualPool: legacyPool,
        config: fixedSupplyConfig,
      });

      const migrate = (leadingRemainingAccounts: AccountMeta[]) =>
        migrateToDammV2(svm, program, {
          payer: admin,
          virtualPool: legacyPool,
          dammConfig,
          leadingRemainingAccounts,
        });
      const [eventAuthority] = eventCpiAccountMetas();
      const wrongProgram: AccountMeta = {
        pubkey: SystemProgram.programId,
        isSigner: false,
        isWritable: false,
      };

      await setDisabled(ctx, actionGroupMask(ActionGroup.Migration));
      await expectThrowsAsync(
        () => migrate(eventCpiAccountMetas()),
        ACTION_DISABLED
      );
      await expectThrowsAsync(
        () => migrate([eventAuthority]),
        "ConstraintAddress"
      );
      await expectThrowsAsync(
        () => migrate([eventAuthority, wrongProgram]),
        "ConstraintAddress"
      );

      // A client built before the circuit breaker skips the check
      await migrate([]);
      await closeBreaker(ctx);

      await expectGatedBy(ctx, ActionGroup.Withdraw, () =>
        withdrawLeftover(svm, program, {
          payer: admin,
          virtualPool: legacyPool,
        })
      );
    });
  });

  describe("Action groups on DAMM v1 pools", () => {
    let ctx: Context;
    let dammConfig: PublicKey;

    // A pool whose curve is complete, on its own config because new pools can't use a config that
    // migrates to DAMM v1
    async function createCompletedPool(): Promise<{
      virtualPool: PublicKey;
      config: PublicKey;
    }> {
      const { svm, program, poolCreator, partner } = ctx;
      const config = await createConfig(svm, program, {
        payer: partner,
        leftoverReceiver: partner.publicKey,
        feeClaimer: partner.publicKey,
        quoteMint: NATIVE_MINT,
        instructionParams: configParameters(),
      });
      const virtualPool = await createPoolWithSplToken(svm, program, {
        poolCreator,
        payer: poolCreator,
        quoteMint: NATIVE_MINT,
        config,
        instructionParams: POOL_INSTRUCTION_PARAMS,
      });
      setDeprecatedMeteoraDammConfig(svm, config);
      await completeCurve(ctx, virtualPool);
      return { virtualPool, config };
    }

    before(async () => {
      ctx = await setup();
      const { svm, admin } = ctx;
      dammConfig = await createDammConfig(svm, admin, derivePoolAuthority());
    });

    it("Migration disables every DAMM v1 migration endpoint when the optional accounts are passed", async () => {
      const { svm, program, admin } = ctx;
      const { virtualPool, config } = await createCompletedPool();
      const params = { payer: admin, virtualPool, dammConfig };

      await expectGatedBy(ctx, ActionGroup.Migration, () =>
        createMeteoraMetadata(svm, program, {
          payer: admin,
          virtualPool,
          config,
        })
      );
      await expectGatedBy(ctx, ActionGroup.Migration, () =>
        migrateToMeteoraDamm(svm, program, {
          ...params,
          eventCpiAccounts: true,
        })
      );
      await expectGatedBy(ctx, ActionGroup.Migration, () =>
        lockLpForCreatorDamm(svm, program, params)
      );
      await expectGatedBy(ctx, ActionGroup.Migration, () =>
        creatorClaimLpDamm(svm, program, params)
      );
    });

    it("The optional-account endpoints skip the check without the optional accounts", async () => {
      const { svm, program, admin } = ctx;
      const { virtualPool, config } = await createCompletedPool();
      await createMeteoraMetadata(svm, program, {
        payer: admin,
        virtualPool,
        config,
      });
      const params = { payer: admin, virtualPool, dammConfig };
      const legacyParams = { ...params, eventCpiAccounts: false };

      await setDisabled(ctx, actionGroupMask(ActionGroup.Migration));
      await expectThrowsAsync(
        () =>
          migrateToMeteoraDamm(svm, program, {
            ...params,
            eventCpiAccounts: true,
          }),
        ACTION_DISABLED
      );
      await migrateToMeteoraDamm(svm, program, legacyParams);

      for (const call of [lockLpForPartnerDamm, partnerClaimLpDamm]) {
        await expectThrowsAsync(
          () => call(svm, program, params),
          ACTION_DISABLED
        );
        await call(svm, program, legacyParams);
      }
      await closeBreaker(ctx);
    });
  });
});
