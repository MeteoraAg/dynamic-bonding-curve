import {
  AccountRole,
  address,
  appendTransactionMessageInstructions,
  compileTransaction,
  createKeyPairFromBytes,
  createTransactionMessage,
  pipe,
  setTransactionMessageConfig,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransaction,
  type Blockhash,
  type Instruction,
} from "@solana/kit";
import { Keypair, TransactionInstruction } from "@solana/web3.js";
import { FailedTransactionMetadata } from "litesvm";
import { LiteSVM } from "./litesvmCompat";

// The limit that a legacy transaction gets when it doesn't set one. A v1 transaction that doesn't
// set a limit can't load any account data
const LOADED_ACCOUNTS_DATA_SIZE_LIMIT = 64 * 1024 * 1024;

function toKitInstruction(ix: TransactionInstruction): Instruction {
  return {
    programAddress: address(ix.programId.toBase58()),
    accounts: ix.keys.map(({ pubkey, isSigner, isWritable }) => ({
      address: address(pubkey.toBase58()),
      role: isSigner
        ? isWritable
          ? AccountRole.WRITABLE_SIGNER
          : AccountRole.READONLY_SIGNER
        : isWritable
        ? AccountRole.WRITABLE
        : AccountRole.READONLY,
    })),
    data: new Uint8Array(ix.data),
  };
}

// Sends the instructions as a v1 transaction, which can be up to 4096 bytes, for instructions that
// are too large for the 1232 bytes of a legacy transaction. The first signer pays the fee.
//
// A v1 transaction takes its compute unit limit as a field. It doesn't fall back to a default
// limit, so `computeUnitLimit` is required
export async function sendV1TransactionMaybeThrow(
  svm: LiteSVM,
  instructions: TransactionInstruction[],
  signers: Keypair[],
  computeUnitLimit: number
) {
  const message = pipe(
    createTransactionMessage({ version: 1 }),
    (m) =>
      setTransactionMessageFeePayer(
        address(signers[0].publicKey.toBase58()),
        m
      ),
    (m) =>
      setTransactionMessageLifetimeUsingBlockhash(
        {
          blockhash: svm.latestBlockhash() as Blockhash,
          lastValidBlockHeight: BigInt(0),
        },
        m
      ),
    (m) =>
      setTransactionMessageConfig(
        {
          computeUnitLimit,
          loadedAccountsDataSizeLimit: LOADED_ACCOUNTS_DATA_SIZE_LIMIT,
        },
        m
      ),
    (m) =>
      appendTransactionMessageInstructions(
        instructions.map(toKitInstruction),
        m
      )
  );
  const keyPairs = await Promise.all(
    signers.map((signer) => createKeyPairFromBytes(signer.secretKey))
  );
  const transaction = await signTransaction(
    keyPairs,
    compileTransaction(message)
  );

  const result = svm.sendKitTransaction(transaction);
  svm.expireBlockhash();
  if (result instanceof FailedTransactionMetadata) {
    throw Error(result.meta().logs().toString());
  }
}
