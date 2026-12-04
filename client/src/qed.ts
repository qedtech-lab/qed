// qed client: instruction builders and account layouts for the qed launchpad program.
// shared by the canary, the keeper, the api and the site.
import {
  PublicKey, SystemProgram, TransactionInstruction, Connection, Keypair,
} from "@solana/web3.js";
import {
  TOKEN_PROGRAM_ID, MINT_SIZE, createInitializeMint2Instruction, createSetAuthorityInstruction,
  AuthorityType, getAssociatedTokenAddressSync, createAssociatedTokenAccountIdempotentInstruction,
} from "@solana/spl-token";

export const CURVE_SIZE = 208;
export const CONFIG_SIZE = 48;
export const SUPPLY_CAP = 1_000_000_000_000_000n; // 1b, 6 decimals
export const DECIMALS = 6;
export const PLATFORM_BPS = 100n;
export const METADATA_PROGRAM_ID = new PublicKey("metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s");

const u64 = (v: bigint) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(v); return b; };

export function curvePda(programId: PublicKey, curve: PublicKey): [PublicKey, number] {
  return PublicKey.findProgramAddressSync([Buffer.from("curv"), curve.toBuffer()], programId);
}

export function metadataPda(mint: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("metadata"), METADATA_PROGRAM_ID.toBuffer(), mint.toBuffer()], METADATA_PROGRAM_ID)[0];
}

export interface Curve {
  initialized: boolean; bump: number; mint: PublicKey; creator: PublicKey; admin: PublicKey;
  virtualSol: bigint; virtualTok: bigint; realSol: bigint; supply: bigint; maxSupply: bigint;
  devBps: bigint; devShareBps: bigint; accDev: bigint; accHold: bigint; accPlat: bigint;
  roundPot: bigint; roundPaid: bigint; roundSupply: bigint;
}

export function decodeCurve(d: Buffer): Curve {
  if (d.length !== CURVE_SIZE) throw new Error(`curve size ${d.length}`);
  const r = (o: number) => d.readBigUInt64LE(o);
  return {
    initialized: d[0] === 1, bump: d[1],
    mint: new PublicKey(d.subarray(8, 40)), creator: new PublicKey(d.subarray(40, 72)), admin: new PublicKey(d.subarray(72, 104)),
    virtualSol: r(104), virtualTok: r(112), realSol: r(120), supply: r(128), maxSupply: r(136),
    devBps: r(144), devShareBps: r(152), accDev: r(160), accHold: r(168), accPlat: r(176),
    roundPot: r(184), roundPaid: r(192), roundSupply: r(200),
  };
}

// --- pure quotes, same integer maths as the program ---
export function quoteBuy(c: Curve, lamportsIn: bigint) {
  const devFee = (lamportsIn * c.devBps) / 10000n;
  const platFee = (lamportsIn * PLATFORM_BPS) / 10000n;
  const net = lamportsIn - devFee - platFee;
  const tokensOut = (net * c.virtualTok) / (c.virtualSol + net);
  return { devFee, platFee, net, tokensOut };
}
export function quoteSell(c: Curve, tokensIn: bigint) {
  const gross = (tokensIn * c.virtualSol) / (c.virtualTok + tokensIn);
  const devFee = (gross * c.devBps) / 10000n;
  const platFee = (gross * PLATFORM_BPS) / 10000n;
  return { gross, devFee, platFee, net: gross - devFee - platFee };
}

// --- instructions ---
export function ixInitConfig(programId: PublicKey, admin: PublicKey, config: PublicKey) {
  return new TransactionInstruction({ programId, keys: [
    { pubkey: admin, isSigner: true, isWritable: false }, { pubkey: config, isSigner: false, isWritable: true }],
    data: Buffer.from([0]) });
}

export function ixCreate(programId: PublicKey, a: { creator: PublicKey; curve: PublicKey; mint: PublicKey; config: PublicKey },
  bump: number, devBps: bigint, devShareBps: bigint) {
  return new TransactionInstruction({ programId, keys: [
    { pubkey: a.creator, isSigner: true, isWritable: false },
    { pubkey: a.curve, isSigner: false, isWritable: true },
    { pubkey: a.mint, isSigner: false, isWritable: false },
    { pubkey: a.config, isSigner: false, isWritable: false },
    { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false }],
    data: Buffer.concat([Buffer.from([1, bump]), u64(devBps), u64(devShareBps)]) });
}

export function ixBuy(programId: PublicKey, buyer: PublicKey, curve: PublicKey, mint: PublicKey, lamports: bigint, minOut: bigint) {
  const [pda] = curvePda(programId, curve);
  const ata = getAssociatedTokenAddressSync(mint, buyer);
  return new TransactionInstruction({ programId, keys: [
    { pubkey: buyer, isSigner: true, isWritable: true },
    { pubkey: curve, isSigner: false, isWritable: true },
    { pubkey: pda, isSigner: false, isWritable: false },
    { pubkey: mint, isSigner: false, isWritable: true },
    { pubkey: ata, isSigner: false, isWritable: true },
    { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
    { pubkey: SystemProgram.programId, isSigner: false, isWritable: false }],
    data: Buffer.concat([Buffer.from([2]), u64(lamports), u64(minOut)]) });
}

export function ixSell(programId: PublicKey, seller: PublicKey, curve: PublicKey, mint: PublicKey, tokens: bigint, minOut: bigint) {
  const ata = getAssociatedTokenAddressSync(mint, seller);
  return new TransactionInstruction({ programId, keys: [
    { pubkey: seller, isSigner: true, isWritable: true },
    { pubkey: curve, isSigner: false, isWritable: true },
    { pubkey: mint, isSigner: false, isWritable: true },
    { pubkey: ata, isSigner: false, isWritable: true },
    { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false }],
    data: Buffer.concat([Buffer.from([3]), u64(tokens), u64(minOut)]) });
}

const twoAcc = (programId: PublicKey, signer: PublicKey, curve: PublicKey, op: number, signerWritable = true) =>
  new TransactionInstruction({ programId, keys: [
    { pubkey: signer, isSigner: true, isWritable: signerWritable }, { pubkey: curve, isSigner: false, isWritable: true }],
    data: Buffer.from([op]) });
export const ixClaimDev = (p: PublicKey, creator: PublicKey, curve: PublicKey) => twoAcc(p, creator, curve, 4);
export const ixClaimPlatform = (p: PublicKey, admin: PublicKey, curve: PublicKey) => twoAcc(p, admin, curve, 5);
export const ixStartRound = (p: PublicKey, admin: PublicKey, curve: PublicKey) => twoAcc(p, admin, curve, 7, false);

export function ixPayHolder(programId: PublicKey, admin: PublicKey, curve: PublicKey, holder: PublicKey, holderTokenAcc: PublicKey, amount: bigint) {
  return new TransactionInstruction({ programId, keys: [
    { pubkey: admin, isSigner: true, isWritable: false },
    { pubkey: curve, isSigner: false, isWritable: true },
    { pubkey: holder, isSigner: false, isWritable: true },
    { pubkey: holderTokenAcc, isSigner: false, isWritable: false },
    { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false }],
    data: Buffer.concat([Buffer.from([6]), u64(amount)]) });
}

/** metaplex CreateMetadataAccountV3, hand-encoded (immutable: nobody can change name, ticker or image later). */
export function ixCreateMetadata(mint: PublicKey, authority: PublicKey, payer: PublicKey, name: string, symbol: string, uri: string) {
  const str = (s: string) => { const b = Buffer.from(s, "utf8"); const l = Buffer.alloc(4); l.writeUInt32LE(b.length); return Buffer.concat([l, b]); };
  const data = Buffer.concat([
    Buffer.from([33]), str(name), str(symbol), str(uri),
    Buffer.from([0, 0]),   // seller fee bps u16
    Buffer.from([0, 0, 0]), // creators, collection, uses: none
    Buffer.from([0]),      // is_mutable = false
    Buffer.from([0]),      // collection details: none
  ]);
  return new TransactionInstruction({ programId: METADATA_PROGRAM_ID, keys: [
    { pubkey: metadataPda(mint), isSigner: false, isWritable: true },
    { pubkey: mint, isSigner: false, isWritable: false },
    { pubkey: authority, isSigner: true, isWritable: false },
    { pubkey: payer, isSigner: true, isWritable: true },
    { pubkey: authority, isSigner: false, isWritable: false },
    { pubkey: SystemProgram.programId, isSigner: false, isWritable: false }], data });
}

/** every instruction to launch a coin in one tx: curve + mint accounts, metadata, authority to the pda, create. */
export async function launchIxs(conn: Connection, programId: PublicKey, config: PublicKey, creator: PublicKey,
  curve: Keypair, mint: Keypair, meta: { name: string; symbol: string; uri: string }, devBps: bigint, devShareBps: bigint) {
  const [pda, bump] = curvePda(programId, curve.publicKey);
  const curveRent = await conn.getMinimumBalanceForRentExemption(CURVE_SIZE);
  const mintRent = await conn.getMinimumBalanceForRentExemption(MINT_SIZE);
  return [
    SystemProgram.createAccount({ fromPubkey: creator, newAccountPubkey: curve.publicKey, lamports: curveRent, space: CURVE_SIZE, programId }),
    SystemProgram.createAccount({ fromPubkey: creator, newAccountPubkey: mint.publicKey, lamports: mintRent, space: MINT_SIZE, programId: TOKEN_PROGRAM_ID }),
    createInitializeMint2Instruction(mint.publicKey, DECIMALS, creator, null),
    ixCreateMetadata(mint.publicKey, creator, creator, meta.name, meta.symbol, meta.uri),
    createSetAuthorityInstruction(mint.publicKey, creator, AuthorityType.MintTokens, pda),
    ixCreate(programId, { creator, curve: curve.publicKey, mint: mint.publicKey, config }, bump, devBps, devShareBps),
  ];
}

export { getAssociatedTokenAddressSync, createAssociatedTokenAccountIdempotentInstruction };
