import { NATIVE_MINT } from "@solana/spl-token";
import { Keypair, PublicKey } from "@solana/web3.js";
import { BN } from "bn.js";
import { expect } from "chai";
import { SwapMode } from "../instructions/userInstructions";
import { deriveDammPoolAddress, derivePoolAuthority } from "../utils/accounts";
import {
  createVirtualCurveProgram,
  expectThrowsAsync,
  getDbcProgramErrorCodeHexString,
  getMint,
} from "../utils/common";
import {
  setDeprecatedMeteoraDammConfig,
  setMeteoraDammConfig,
  setMeteoraDammLockEscrow,
  setMigratedMeteoraDammPool,
} from "../utils/deprecatedMeteoraDamm";
import { getVirtualPool } from "../utils/fetcher";
import { LiteSVM } from "../utils/litesvmCompat";
import { generateAndFund, startSvm } from "../utils/svm";
import { getTokenBalance } from "../utils/token";
import { Pool, VirtualCurveProgram } from "../utils/types";
import {
  creatorWithdrawSurplus,
  transferCreator,
} from "./instructions/creatorInstructions";
import {
  createMeteoraMetadata,
  creatorClaimLpDamm,
  lockLpDamm,
  migrateToMeteoraDamm,
  partnerClaimLpDamm,
} from "./instructions/meteoraMigration";
import {
  ClaimTradeFeeParams,
  claimTradingFee,
  createConfigForSwapDamm,
  createConfigForSwapDammDeprecated,
  CreateConfigForSwapParams,
  partnerWithdrawSurplus,
} from "./instructions/partnerInstructions";
import {
  createPoolWithSplToken,
  swap2,
  Swap2Params,
} from "./instructions/userInstructions";

const DEPRECATED_ENDPOINT =
  getDbcProgramErrorCodeHexString("DeprecatedEndpoint");

// All amounts differ, so that a claim of the wrong share gives a wrong balance
const LP_AMOUNTS = {
  partnerLockedLiquidity: new BN(55_000),
  partnerLiquidity: new BN(20_000),
  creatorLockedLiquidity: new BN(5_000),
  creatorLiquidity: new BN(10_000),
};

describe("Backwards compatibility - DAMM full flow", () => {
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
  let dammConfig: PublicKey;

  before(async () => {
    svm = startSvm();
    admin = generateAndFund(svm);
    operator = generateAndFund(svm);
    partner = generateAndFund(svm);
    user = generateAndFund(svm);
    poolCreator = generateAndFund(svm);
    program = createVirtualCurveProgram();
  });

  it("createConfigSplTokenForSwapDamm with deprecated meteora damm migration option", async () => {
    const params: CreateConfigForSwapParams = {
      payer: partner,
      leftoverReceiver: partner.publicKey,
      feeClaimer: partner.publicKey,
      quoteMint: NATIVE_MINT,
    };
    await expectThrowsAsync(async () => {
      await createConfigForSwapDammDeprecated(svm, program, params);
    }, getDbcProgramErrorCodeHexString("DeprecatedMigrationOption"));
  });

  it("createConfigSplTokenForSwapDamm", async () => {
    const params: CreateConfigForSwapParams = {
      payer: partner,
      leftoverReceiver: partner.publicKey,
      feeClaimer: partner.publicKey,
      quoteMint: NATIVE_MINT,
    };
    config = await createConfigForSwapDamm(svm, program, params);
  });

  it("initializeVirtualPoolWithSplToken", async () => {
    virtualPool = await createPoolWithSplToken(svm, program, {
      poolCreator,
      payer: operator,
      quoteMint: NATIVE_MINT,
      config,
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

  it("swap2", async () => {
    const params: Swap2Params = {
      config,
      payer: user,
      pool: virtualPool,
      inputTokenMint: NATIVE_MINT,
      outputTokenMint: virtualPoolState.baseMint,
      swapMode: SwapMode.PartialFill,
      referralTokenAccount: null,
    };
    await swap2(svm, program, params);
  });

  it("migrationMeteoraDammCreateMetadata", async () => {
    await createMeteoraMetadata(svm, program, {
      payer: admin,
      virtualPool,
      config,
    });
  });

  it("migrateMeteoraDamm is deprecated", async () => {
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

  it("migrateMeteoraDammLockLpToken is deprecated", async () => {
    const lpMint = await setMigratedMeteoraDammPool(
      svm,
      program,
      admin,
      virtualPool,
      LP_AMOUNTS
    );
    const dammPool = deriveDammPoolAddress(
      dammConfig,
      virtualPoolState.baseMint,
      NATIVE_MINT
    );
    await setMeteoraDammLockEscrow(svm, dammPool, lpMint, partner.publicKey);

    await expectThrowsAsync(
      () =>
        lockLpDamm(svm, program, {
          payer: partner,
          virtualPool,
          dammPool,
          owner: partner.publicKey,
        }),
      DEPRECATED_ENDPOINT
    );
  });

  describe("pool that already migrated and locked its LP", () => {
    let lpMint: PublicKey;

    before(async () => {
      lpMint = await setMigratedMeteoraDammPool(
        svm,
        program,
        admin,
        virtualPool,
        { ...LP_AMOUNTS, partnerLockedStatus: 1, creatorLockedStatus: 1 }
      );
    });

    it("partnerWithdrawSurplus", async () => {
      await partnerWithdrawSurplus(svm, program, {
        feeClaimer: partner,
        virtualPool,
      });
    });

    it("creatorWithdrawSurplus", async () => {
      await creatorWithdrawSurplus(svm, program, {
        creator: poolCreator,
        virtualPool,
      });
    });

    it("claimTradingFee", async () => {
      const claimTradingFeeParams: ClaimTradeFeeParams = {
        feeClaimer: partner,
        pool: virtualPool,
      };
      await claimTradingFee(svm, program, claimTradingFeeParams);
    });

    it("migrateMeteoraDammClaimLpToken - partner", async () => {
      await partnerClaimLpDamm(svm, program, { payer: partner, virtualPool });

      expect(getTokenBalance(svm, lpMint, partner.publicKey)).eq(
        BigInt(20_000)
      );
    });

    it("migrateMeteoraDammClaimLpToken - creator", async () => {
      await creatorClaimLpDamm(svm, program, {
        payer: poolCreator,
        virtualPool,
      });

      expect(getTokenBalance(svm, lpMint, poolCreator.publicKey)).eq(
        BigInt(10_000)
      );
    });

    it("unauthorize transfer pool creator", async () => {
      const errorCodeUnauthorized =
        getDbcProgramErrorCodeHexString("Unauthorized");
      const newCreator = Keypair.generate().publicKey;

      await expectThrowsAsync(async () => {
        await transferCreator(svm, program, virtualPool, partner, newCreator);
      }, errorCodeUnauthorized);
    });

    it("transferPoolCreator", async () => {
      const newCreator = Keypair.generate().publicKey;
      await transferCreator(svm, program, virtualPool, poolCreator, newCreator);

      expect(getVirtualPool(svm, program, virtualPool).creator.toString()).eq(
        newCreator.toString()
      );
    });
  });
});
