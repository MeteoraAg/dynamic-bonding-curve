import { Keypair, PublicKey } from "@solana/web3.js";
import { BN } from "bn.js";
import { expect } from "chai";
import {
  creatorClaimLpDamm,
  partnerClaimLpDamm,
} from "./instructions/meteoraMigration";
import { deriveMigrationMetadataAddress } from "./utils/accounts";
import {
  createDbcConfig,
  createPoolAndSwapForMigration,
  createVirtualCurveProgram,
} from "./utils/common";
import {
  setDeprecatedMeteoraDammConfig,
  setMigratedMeteoraDammPool,
} from "./utils/deprecatedMeteoraDamm";
import { getMeteoraDammMigrationMetadata } from "./utils/fetcher";
import { LiteSVM } from "./utils/litesvmCompat";
import { generateAndFund, startSvm } from "./utils/svm";
import { getTokenBalance } from "./utils/token";
import { VirtualCurveProgram } from "./utils/types";

const DAMM_V2_MIGRATION_OPTION = 1;

describe("Claim lp on meteora damm", () => {
  let svm: LiteSVM;
  let program: VirtualCurveProgram;
  let poolCreator: Keypair;
  let virtualPool: PublicKey;
  let lpMint: PublicKey;

  async function setupMigratedPool(partner: Keypair) {
    const config = await createDbcConfig(
      svm,
      program,
      DAMM_V2_MIGRATION_OPTION,
      0, // migration fee option: 25 bps
      { poolFeeBps: 0, collectFeeMode: 0, dynamicFee: 0 },
      partner
    );
    virtualPool = await createPoolAndSwapForMigration(
      svm,
      program,
      config,
      poolCreator
    );
    setDeprecatedMeteoraDammConfig(svm, config);
    // All amounts differ, so that a claim of the wrong share gives a wrong balance
    lpMint = await setMigratedMeteoraDammPool(
      svm,
      program,
      generateAndFund(svm),
      virtualPool,
      {
        partnerLockedLiquidity: new BN(55_000),
        partnerLiquidity: new BN(20_000),
        creatorLockedLiquidity: new BN(5_000),
        creatorLiquidity: new BN(10_000),
      }
    );
  }

  function getClaimStatus() {
    const { partnerClaimStatus, creatorClaimStatus } =
      getMeteoraDammMigrationMetadata(
        svm,
        program,
        deriveMigrationMetadataAddress(virtualPool)
      );
    return { partnerClaimStatus, creatorClaimStatus };
  }

  beforeEach(() => {
    svm = startSvm();
    program = createVirtualCurveProgram();
    poolCreator = generateAndFund(svm);
  });

  it("Self partnered creator claims both shares at once", async () => {
    await setupMigratedPool(poolCreator);

    await creatorClaimLpDamm(svm, program, { payer: poolCreator, virtualPool });

    expect(getTokenBalance(svm, lpMint, poolCreator.publicKey)).eq(
      BigInt(30_000)
    );
    expect(getClaimStatus()).deep.eq({
      partnerClaimStatus: 1,
      creatorClaimStatus: 1,
    });
  });

  it("Creator claims only the creator share", async () => {
    await setupMigratedPool(generateAndFund(svm));

    await creatorClaimLpDamm(svm, program, { payer: poolCreator, virtualPool });

    expect(getTokenBalance(svm, lpMint, poolCreator.publicKey)).eq(
      BigInt(10_000)
    );
    expect(getClaimStatus()).deep.eq({
      partnerClaimStatus: 0,
      creatorClaimStatus: 1,
    });
  });

  it("Partner claims only the partner share", async () => {
    const partner = generateAndFund(svm);
    await setupMigratedPool(partner);

    await partnerClaimLpDamm(svm, program, { payer: partner, virtualPool });

    expect(getTokenBalance(svm, lpMint, partner.publicKey)).eq(BigInt(20_000));
    expect(getClaimStatus()).deep.eq({
      partnerClaimStatus: 1,
      creatorClaimStatus: 0,
    });
  });
});
