import { BN } from "@anchor-lang/core";
import {
  AccountMeta,
  Keypair,
  PublicKey,
  Transaction,
  TransactionInstruction,
} from "@solana/web3.js";
import { expect } from "chai";
import { LiteSVM } from "../utils/litesvmCompat";
import { deriveEventAuthority, deriveOperatorAddress } from "../utils/accounts";
import { sendTransactionMaybeThrow } from "../utils/common";
import { DYNAMIC_BONDING_CURVE_PROGRAM_ID } from "../utils/constants";
import { VirtualCurveProgram } from "../utils/types";

// The order fixes the bit of each group in `disabled_actions`
export enum ActionGroup {
  Swap,
  CreatePool,
  CreateConfig,
  ClaimFee,
  Withdraw,
  Migration,
  PartnerAndCreatorManagement,
}

const ACTION_GROUP_COUNT = Object.values(ActionGroup).filter(
  (v) => typeof v === "number"
).length;

export const ALL_ACTIONS_DISABLED = new BN(1).shln(ACTION_GROUP_COUNT).subn(1);

export function actionGroupMask(...groups: ActionGroup[]): BN {
  return groups.reduce(
    (mask, group) => mask.or(new BN(1).shln(group)),
    new BN(0)
  );
}

export function allActionsDisabledExcept(group: ActionGroup): BN {
  return ALL_ACTIONS_DISABLED.xor(actionGroupMask(group));
}

// The event authority and the program, in the order that `#[event_cpi]` gives them
export function eventCpiAccountMetas(): AccountMeta[] {
  return [
    { pubkey: deriveEventAuthority(), isSigner: false, isWritable: false },
    {
      pubkey: DYNAMIC_BONDING_CURVE_PROGRAM_ID,
      isSigner: false,
      isWritable: false,
    },
  ];
}

// Removes the optional `event_authority` and `program` accounts, which the Anchor client fills in,
// from the instruction of this program, so the transaction has the account layout of a client
// built before the circuit breaker
export function removeOptionalEventCpiAccounts(tx: Transaction) {
  const ix = tx.instructions.find((ix) =>
    ix.programId.equals(DYNAMIC_BONDING_CURVE_PROGRAM_ID)
  )!;
  const [eventAuthority, program] = ix.keys.slice(-2);
  expect(eventAuthority.pubkey.toBase58()).to.equal(
    deriveEventAuthority().toBase58()
  );
  expect(program.pubkey.toBase58()).to.equal(
    DYNAMIC_BONDING_CURVE_PROGRAM_ID.toBase58()
  );
  ix.keys = ix.keys.slice(0, -2);
}

export async function getInitializeCircuitBreakerIx(
  program: VirtualCurveProgram,
  params: { operator: Keypair; payer: Keypair; disabledActions: BN }
): Promise<TransactionInstruction> {
  const { operator, payer, disabledActions } = params;
  return program.methods
    .initializeCircuitBreaker(disabledActions)
    .accountsPartial({
      eventAuthority: deriveEventAuthority(),
      operator: deriveOperatorAddress(operator.publicKey),
      signer: operator.publicKey,
      payer: payer.publicKey,
    })
    .instruction();
}

export async function getCloseCircuitBreakerIx(
  program: VirtualCurveProgram,
  params: { operator: Keypair; rentReceiver: PublicKey }
): Promise<TransactionInstruction> {
  const { operator, rentReceiver } = params;
  return program.methods
    .closeCircuitBreaker()
    .accountsPartial({
      operator: deriveOperatorAddress(operator.publicKey),
      signer: operator.publicKey,
      rentReceiver,
      eventAuthority: deriveEventAuthority(),
    })
    .instruction();
}

export async function initializeCircuitBreaker(
  svm: LiteSVM,
  program: VirtualCurveProgram,
  params: { operator: Keypair; disabledActions: BN }
) {
  const { operator } = params;
  const ix = await getInitializeCircuitBreakerIx(program, {
    ...params,
    payer: operator,
  });
  sendTransactionMaybeThrow(svm, new Transaction().add(ix), [operator]);
}

export async function closeCircuitBreaker(
  svm: LiteSVM,
  program: VirtualCurveProgram,
  params: { operator: Keypair; rentReceiver: PublicKey }
) {
  const ix = await getCloseCircuitBreakerIx(program, params);
  sendTransactionMaybeThrow(svm, new Transaction().add(ix), [params.operator]);
}

// Returns null when the circuit breaker isn't initialized, i.e. every action is enabled
export function getCircuitBreaker(
  svm: LiteSVM,
  program: VirtualCurveProgram
): { disabledActions: BN } | null {
  const account = svm.getAccount(deriveEventAuthority());
  if (!account || account.lamports == 0) {
    return null;
  }
  expect(account.owner.toBase58()).to.equal(
    DYNAMIC_BONDING_CURVE_PROGRAM_ID.toBase58()
  );
  return program.coder.accounts.decode(
    "circuitBreaker",
    Buffer.from(account.data)
  );
}

// Sets `disabled_actions` the way an operator changes it: closes the circuit breaker if it exists
// and initializes it again in the same transaction
export async function setDisabledActions(
  svm: LiteSVM,
  program: VirtualCurveProgram,
  params: { operator: Keypair; disabledActions: BN }
) {
  const { operator } = params;
  const tx = new Transaction();
  if (getCircuitBreaker(svm, program)) {
    tx.add(
      await getCloseCircuitBreakerIx(program, {
        operator,
        rentReceiver: operator.publicKey,
      })
    );
  }
  tx.add(
    await getInitializeCircuitBreakerIx(program, { ...params, payer: operator })
  );
  sendTransactionMaybeThrow(svm, tx, [operator]);
}
