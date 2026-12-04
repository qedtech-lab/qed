/-
  qed: an open-source solana launchpad written in lean 4 on lean-svm.

  every coin trades on a virtual constant-product curve (quote sol).
  the dev sets a fee from 0 to 5% at create and splits it between
  themselves and the coin's holders. the platform takes 1% on top.
  fees accrue inside the curve account and leave only through
  claimDev (creator), claimPlatform (admin) and payHolder (admin keeper,
  capped by each holder's pro-rata share of the holders' pot).

  config account (48 bytes, owned by this program):
    [0]       initialized : u8
    [8..40]   admin       : Pubkey

  curve account (208 bytes, owned by this program):
    [0]        initialized : u8
    [1]        bump        : u8   (pda mint authority: ["curv", curve_key, bump])
    [8..40]    mint        : Pubkey
    [40..72]   creator     : Pubkey
    [72..104]  admin       : Pubkey (platform + keeper, copied from config)
    [104..112] virtualSol  : u64
    [112..120] virtualTok  : u64
    [120..128] realSol     : u64
    [128..136] supply      : u64
    [136..144] maxSupply   : u64
    [144..152] devBps      : u64  (0..500)
    [152..160] devShareBps : u64  (part of the dev fee kept by the dev, 0..10000; the rest goes to holders)
    [160..168] accDev      : u64
    [168..176] accHold     : u64
    [176..184] accPlat     : u64
    [184..192] roundPot    : u64  (holders' pot snapshotted by startRound)
    [192..200] roundPaid   : u64  (paid out of the current round so far)
    [200..208] roundSupply : u64  (supply snapshotted by startRound)

  the mint handed to create must be a plain 82-byte spl mint (no extensions), zero supply,
  6 decimals, no freeze authority, and its mint authority must already be the curve's pda
  ["curv", curve, bump]. supply + virtual tokens always equals 1b, so supply stays under 1b.
  every account slot must be a full entry: an account passed twice in one instruction is
  refused with AccountBorrowFailed (the runtime gives a repeat as an 8-byte stub).
-/
import LeanSVM

open LeanSVM
open LeanSVM.Math
open LeanSVM.CPI

namespace Qed.Launchpad

private abbrev tagCurv : UInt32 := 0x76727563 -- "curv" LE

-- config layout
private abbrev gInit  : UInt64 := 0
private abbrev gAdmin : UInt64 := 8
private abbrev gSize  : UInt64 := 48

-- curve layout
private abbrev cInit    : UInt64 := 0
private abbrev cBump    : UInt64 := 1
private abbrev cMint    : UInt64 := 8
private abbrev cCreator : UInt64 := 40
private abbrev cAdmin   : UInt64 := 72
private abbrev cVSol    : UInt64 := 104
private abbrev cVTok    : UInt64 := 112
private abbrev cRSol    : UInt64 := 120
private abbrev cSupply  : UInt64 := 128
private abbrev cMaxSup  : UInt64 := 136
private abbrev cDevBps  : UInt64 := 144
private abbrev cShare   : UInt64 := 152
private abbrev cAccDev  : UInt64 := 160
private abbrev cAccHold : UInt64 := 168
private abbrev cAccPlat : UInt64 := 176
private abbrev cRPot    : UInt64 := 184
private abbrev cRPaid   : UInt64 := 192
private abbrev cRSupply : UInt64 := 200
private abbrev cSize    : UInt64 := 208

-- launch constants (same for every coin)
abbrev platformBps : Nat := 100              -- 1% on top
abbrev maxDevBps   : Nat := 500              -- the dev fee can never pass 5%
private abbrev kVSol   : UInt64 := 30000000000              -- 30 sol virtual
private abbrev kVTok   : UInt64 := 1000000000000000         -- 1b virtual tokens (6 decimals) = the cap
private abbrev kMaxSup : UInt64 := 1000000000000000         -- 1b supply cap (6 decimals)

/-! ### pure maths (what the theorems are about) -/

/-- dev fee on an amount. -/
def devFee (amt devBps : Nat) : Nat := (amt * devBps) / 10000
/-- platform fee on an amount (1%). -/
def platFee (amt : Nat) : Nat := (amt * platformBps) / 10000
/-- the dev's own part of the dev fee. -/
def devPart (amt devBps share : Nat) : Nat := (devFee amt devBps * share) / 10000
/-- the holders' part of the dev fee. -/
def holdPart (amt devBps share : Nat) : Nat := devFee amt devBps - devPart amt devBps share
/-- sol that reaches the curve on a buy. -/
def netIn (amt devBps : Nat) : Nat := amt - devFee amt devBps - platFee amt
/-- tokens out of a buy. -/
def calcBuyTokens (vSol vTok amt devBps : Nat) : Nat :=
  let n := netIn amt devBps
  (n * vTok) / (vSol + n)
/-- gross sol out of a sell (before fees). -/
def calcSellGross (vSol vTok tokensIn : Nat) : Nat := (tokensIn * vSol) / (vTok + tokensIn)
/-- most a holder can be paid in one call: their share of the holders' pot. -/
def holderCap (pot bal supply : Nat) : Nat := (pot * bal) / supply
/-- the 1b cap (6 decimals). -/
abbrev supplyCap : Nat := 1000000000000000
/-- the keeper's payout check, exactly as `handlePayHolder` runs it. -/
def payoutOk (roundPot roundPaid roundSupply bal amount : Nat) : Bool :=
  amount > 0 && roundSupply > 0 && bal ≤ roundSupply &&
  amount ≤ holderCap roundPot bal roundSupply && roundPaid + amount ≤ roundPot

/-! ### helpers -/

@[noinline] private def checkCurve (curve : AccountView) (progId : Ptr) : SolanaM Unit := do
  SolanaM.require (← AccountView.isWritable curve) Err.invalidAccountData
  SolanaM.require (← pubkeyEq (AccountView.ownerPtr curve) progId) Err.illegalOwner
  SolanaM.require ((← AccountView.dataLen curve) == cSize) Err.invalidAccountData
  SolanaM.require ((← AccountView.readDataU8 curve cInit) == 1) Err.uninitializedAccount

/-- the mint must be a plain spl mint whose authority is already this curve's pda:
    sha256("curv" ‖ curve ‖ bump ‖ program id ‖ "ProgramDerivedAddress") == mint authority. -/
@[noinline] private def checkMintPda (mint curve : AccountView) (progId : Ptr) (bump : UInt8) : SolanaM Unit := do
  SolanaM.require ((← AccountView.dataLen mint) == 82) Err.invalidAccountData
  SolanaM.require ((← AccountView.readDataU32 mint 0) == 1) Err.invalidAccountData   -- mint authority set
  SolanaM.require ((← AccountView.readDataU64 mint 36) == 0) Err.invalidAccountData  -- zero supply
  SolanaM.require ((← AccountView.readDataU8 mint 44) == 6) Err.invalidAccountData   -- 6 decimals
  SolanaM.require ((← AccountView.readDataU8 mint 45) == 1) Err.invalidAccountData   -- initialized
  SolanaM.require ((← AccountView.readDataU32 mint 46) == 0) Err.invalidAccountData  -- no freeze authority
  let buf ← stackAlloc 144
  storeU32 buf 0 tagCurv
  storeU8  buf 4 bump
  storeU64 buf 8  0x446d6172676f7250   -- "ProgramD"
  storeU64 buf 16 0x6441646576697265   -- "erivedAd"
  storeU32 buf 24 0x73657264           -- "dres"
  storeU8  buf 28 0x73                 -- "s"
  let sl := buf + 32
  storeU64 sl 0  buf
  storeU64 sl 8  4
  storeU64 sl 16 (AccountView.keyPtr curve)
  storeU64 sl 24 32
  storeU64 sl 32 (buf + 4)
  storeU64 sl 40 1
  storeU64 sl 48 progId
  storeU64 sl 56 32
  storeU64 sl 64 (buf + 8)
  storeU64 sl 72 21
  let digest := buf + 112
  let rc ← sha256 sl 5 digest
  SolanaM.require (rc == 0) Err.invalidArgument
  SolanaM.require (← pubkeyEq digest (AccountView.dataPtr mint + 4)) Err.invalidAccountData

/-- every account slot after the first must be a full entry (marker 0xff), never an
    8-byte duplicate stub: reading a stub as an account would read the next account's bytes.
    an account passed twice is refused with AccountBorrowFailed. -/
@[noinline] private def nd (acc : AccountView) : SolanaM Unit :=
  AccountView.requireNonDup acc Err.accountBorrowFailed

/-- move `amt` lamports out of the program-owned curve to `dst` (no cpi). -/
@[noinline] private def payOut (curve dst : AccountView) (amt : UInt64) : SolanaM Unit := do
  let cl ← AccountView.lamports curve
  let ncl ← checkedSub64 cl amt Err.insufficientFunds
  let dl ← AccountView.lamports dst
  let ndl ← checkedAdd64 dl amt
  AccountView.setLamports curve ncl
  AccountView.setLamports dst ndl

/-- split a fee base into (dev, holders, platform) and add it to the curve's pots. -/
@[noinline] private def accrue (curve : AccountView) (amt : UInt64) : SolanaM UInt64 := do
  let devBps ← AccountView.readDataU64 curve cDevBps
  let share  ← AccountView.readDataU64 curve cShare
  let dFee ← mulDiv64 amt devBps 10000
  let pFee ← mulDiv64 amt 100 10000
  let dPart ← mulDiv64 dFee share 10000
  let hPart := dFee - dPart
  let accDev  ← AccountView.readDataU64 curve cAccDev
  let accHold ← AccountView.readDataU64 curve cAccHold
  let accPlat ← AccountView.readDataU64 curve cAccPlat
  AccountView.writeDataU64 curve cAccDev  (← checkedAdd64 accDev dPart)
  AccountView.writeDataU64 curve cAccHold (← checkedAdd64 accHold hPart)
  AccountView.writeDataU64 curve cAccPlat (← checkedAdd64 accPlat pFee)
  checkedAdd64 dFee pFee

/-! ### instructions -/

/-- op 0: one-time config. accounts: [admin (signer), config (w)] -/
@[noinline] private def handleInitConfig (a0 : AccountView) (progId : Ptr) : SolanaM Unit := do
  let admin := a0
  let config ← AccountView.nextCursor admin
  nd config
  SolanaM.require (← AccountView.isSigner admin) Err.missingRequiredSignature
  SolanaM.require (← AccountView.isWritable config) Err.invalidAccountData
  SolanaM.require (← pubkeyEq (AccountView.ownerPtr config) progId) Err.illegalOwner
  SolanaM.require ((← AccountView.dataLen config) == gSize) Err.invalidAccountData
  SolanaM.require ((← AccountView.readDataU8 config gInit) == 0) Err.accountAlreadyInitialized
  zeroWords (AccountView.dataPtr config) 0 (gSize >>> 3)
  AccountView.writeDataU8 config gInit 1
  pubkeyCopy (AccountView.dataPtr config + gAdmin) (AccountView.keyPtr admin)

/-- op 1: create a coin. accounts: [creator (signer), curve (w), mint, config, tokProg]
    data: [1]=bump u8, [2..10]=devBps u64, [10..18]=devShareBps u64 -/
@[noinline] private def handleCreate (a0 : AccountView) (progId ixPtr : Ptr) (ixLen : UInt64) : SolanaM Unit := do
  SolanaM.require (ixLen >= 18) Err.invalidInstructionData
  let creator := a0
  let curve   ← AccountView.nextCursor creator
  let mint    ← AccountView.nextCursor curve
  let config  ← AccountView.nextCursor mint
  let tokProg ← AccountView.nextCursor config
  nd curve
  nd mint
  nd config
  nd tokProg
  SolanaM.require (← AccountView.isSigner creator) Err.missingRequiredSignature
  SolanaM.require (← AccountView.isWritable curve) Err.invalidAccountData
  SolanaM.require (← pubkeyEq (AccountView.ownerPtr curve) progId) Err.illegalOwner
  SolanaM.require ((← AccountView.dataLen curve) == cSize) Err.invalidAccountData
  SolanaM.require ((← AccountView.readDataU8 curve cInit) == 0) Err.accountAlreadyInitialized
  SolanaM.require (← pubkeyEq (AccountView.ownerPtr config) progId) Err.illegalOwner
  SolanaM.require ((← AccountView.dataLen config) == gSize) Err.invalidAccountData
  SolanaM.require ((← AccountView.readDataU8 config gInit) == 1) Err.uninitializedAccount
  checkTokenOr2022Prog tokProg
  SolanaM.require (← pubkeyEq (AccountView.ownerPtr mint) (AccountView.keyPtr tokProg)) Err.illegalOwner

  let bump   ← loadU8  ixPtr 1
  let devBps ← loadU64 ixPtr 2
  let share  ← loadU64 ixPtr 10
  SolanaM.require (devBps <= 500 && share <= 10000) Err.invalidArgument
  checkMintPda mint curve progId bump

  zeroWords (AccountView.dataPtr curve) 0 (cSize >>> 3)
  AccountView.writeDataU8  curve cInit 1
  AccountView.writeDataU8  curve cBump bump
  pubkeyCopy (AccountView.dataPtr curve + cMint)    (AccountView.keyPtr mint)
  pubkeyCopy (AccountView.dataPtr curve + cCreator) (AccountView.keyPtr creator)
  pubkeyCopy (AccountView.dataPtr curve + cAdmin)   (AccountView.dataPtr config + gAdmin)
  AccountView.writeDataU64 curve cVSol   kVSol
  AccountView.writeDataU64 curve cVTok   kVTok
  AccountView.writeDataU64 curve cMaxSup kMaxSup
  AccountView.writeDataU64 curve cDevBps devBps
  AccountView.writeDataU64 curve cShare  share

/-- op 2: buy. accounts: [buyer (signer,w), curve (w), pdaAuth, mint (w), buyerAta (w), tokProg, sysProg]
    data: [1..9]=lamportsIn, [9..17]=minTokensOut -/
@[noinline] private def handleBuy (a0 : AccountView) (progId ixPtr : Ptr) (ixLen : UInt64) : SolanaM Unit := do
  SolanaM.require (ixLen >= 17) Err.invalidInstructionData
  let buyer    := a0
  let curve    ← AccountView.nextCursor buyer
  let pdaAuth  ← AccountView.nextCursor curve
  let mint     ← AccountView.nextCursor pdaAuth
  let buyerAta ← AccountView.nextCursor mint
  let tokProg  ← AccountView.nextCursor buyerAta
  let sysProg  ← AccountView.nextCursor tokProg
  nd curve
  nd pdaAuth
  nd mint
  nd buyerAta
  nd tokProg
  nd sysProg
  SolanaM.require (← AccountView.isSigner buyer) Err.missingRequiredSignature
  checkCurve curve progId
  checkTokenOr2022Prog tokProg
  checkSystemProg sysProg
  SolanaM.require (← pubkeyEq (AccountView.dataPtr curve + cMint) (AccountView.keyPtr mint)) Err.invalidAccountData
  SolanaM.require (!(← pubkeyEq (AccountView.keyPtr buyer) (AccountView.keyPtr curve))) Err.invalidArgument

  let lamportsIn   ← loadU64 ixPtr 1
  let minTokensOut ← loadU64 ixPtr 9
  SolanaM.require (lamportsIn > 0) Err.invalidArgument

  let vSol   ← AccountView.readDataU64 curve cVSol
  let vTok   ← AccountView.readDataU64 curve cVTok
  let rSol   ← AccountView.readDataU64 curve cRSol
  let supply ← AccountView.readDataU64 curve cSupply
  let maxSup ← AccountView.readDataU64 curve cMaxSup

  let fees ← accrue curve lamportsIn
  let netSol ← checkedSub64 lamportsIn fees Err.invalidArgument
  let newVSol ← checkedAdd64 vSol netSol
  let tokensOut ← mulDiv64 netSol vTok newVSol
  SolanaM.require (tokensOut >= minTokensOut && tokensOut > 0 && tokensOut < vTok) Err.invalidArgument
  let newSupply ← checkedAdd64 supply tokensOut
  SolanaM.require (newSupply <= maxSup) Err.invalidArgument

  systemTransfer sysProg buyer curve lamportsIn
  let bump ← AccountView.readDataU8 curve cBump
  tokenMintToSigned tokProg mint buyerAta pdaAuth tokensOut tagCurv (AccountView.keyPtr curve) bump

  AccountView.writeDataU64 curve cVSol newVSol
  AccountView.writeDataU64 curve cVTok (vTok - tokensOut)
  AccountView.writeDataU64 curve cRSol (← checkedAdd64 rSol netSol)
  AccountView.writeDataU64 curve cSupply newSupply

/-- op 3: sell. accounts: [seller (signer,w), curve (w), mint (w), sellerAta (w), tokProg]
    data: [1..9]=tokensIn, [9..17]=minLamportsOut -/
@[noinline] private def handleSell (a0 : AccountView) (progId ixPtr : Ptr) (ixLen : UInt64) : SolanaM Unit := do
  SolanaM.require (ixLen >= 17) Err.invalidInstructionData
  let seller    := a0
  let curve     ← AccountView.nextCursor seller
  let mint      ← AccountView.nextCursor curve
  let sellerAta ← AccountView.nextCursor mint
  let tokProg   ← AccountView.nextCursor sellerAta
  nd curve
  nd mint
  nd sellerAta
  nd tokProg
  SolanaM.require (← AccountView.isSigner seller) Err.missingRequiredSignature
  SolanaM.require (← AccountView.isWritable seller) Err.invalidAccountData
  checkCurve curve progId
  checkTokenOr2022Prog tokProg
  SolanaM.require (← pubkeyEq (AccountView.dataPtr curve + cMint) (AccountView.keyPtr mint)) Err.invalidAccountData
  SolanaM.require (!(← pubkeyEq (AccountView.keyPtr curve) (AccountView.keyPtr seller))) Err.invalidArgument

  let tokensIn       ← loadU64 ixPtr 1
  let minLamportsOut ← loadU64 ixPtr 9
  SolanaM.require (tokensIn > 0) Err.invalidArgument

  let vSol   ← AccountView.readDataU64 curve cVSol
  let vTok   ← AccountView.readDataU64 curve cVTok
  let rSol   ← AccountView.readDataU64 curve cRSol
  let supply ← AccountView.readDataU64 curve cSupply
  SolanaM.require (tokensIn <= supply) Err.insufficientFunds

  let newVTok ← checkedAdd64 vTok tokensIn
  let grossSol ← mulDiv64 tokensIn vSol newVTok
  SolanaM.require (grossSol <= rSol) Err.insufficientFunds
  let fees ← accrue curve grossSol
  let netSol ← checkedSub64 grossSol fees Err.insufficientFunds
  SolanaM.require (netSol >= minLamportsOut && netSol > 0) Err.insufficientFunds

  tokenBurn tokProg sellerAta mint seller tokensIn
  payOut curve seller netSol

  AccountView.writeDataU64 curve cVSol (vSol - grossSol)
  AccountView.writeDataU64 curve cVTok newVTok
  AccountView.writeDataU64 curve cRSol (rSol - grossSol)
  AccountView.writeDataU64 curve cSupply (supply - tokensIn)

/-- op 4: the dev claims their part. accounts: [creator (signer,w), curve (w)] -/
@[noinline] private def handleClaimDev (a0 : AccountView) (progId : Ptr) : SolanaM Unit := do
  let creator := a0
  let curve ← AccountView.nextCursor creator
  nd curve
  SolanaM.require (← AccountView.isSigner creator) Err.missingRequiredSignature
  SolanaM.require (← AccountView.isWritable creator) Err.invalidAccountData
  checkCurve curve progId
  SolanaM.require (← pubkeyEq (AccountView.dataPtr curve + cCreator) (AccountView.keyPtr creator)) Err.invalidAccountData
  let amt ← AccountView.readDataU64 curve cAccDev
  SolanaM.require (amt > 0) Err.insufficientFunds
  AccountView.writeDataU64 curve cAccDev 0
  payOut curve creator amt

/-- op 5: the platform claims its 1%. accounts: [admin (signer,w), curve (w)] -/
@[noinline] private def handleClaimPlatform (a0 : AccountView) (progId : Ptr) : SolanaM Unit := do
  let admin := a0
  let curve ← AccountView.nextCursor admin
  nd curve
  SolanaM.require (← AccountView.isSigner admin) Err.missingRequiredSignature
  SolanaM.require (← AccountView.isWritable admin) Err.invalidAccountData
  checkCurve curve progId
  SolanaM.require (← pubkeyEq (AccountView.dataPtr curve + cAdmin) (AccountView.keyPtr admin)) Err.invalidAccountData
  let amt ← AccountView.readDataU64 curve cAccPlat
  SolanaM.require (amt > 0) Err.insufficientFunds
  AccountView.writeDataU64 curve cAccPlat 0
  payOut curve admin amt

/-- op 6: the keeper pays one holder from the holders' pot, never more than their share.
    accounts: [admin (signer), curve (w), holder (w), holderTokenAcc, tokProg]
    data: [1..9]=amount -/
@[noinline] private def handlePayHolder (a0 : AccountView) (progId ixPtr : Ptr) (ixLen : UInt64) : SolanaM Unit := do
  SolanaM.require (ixLen >= 9) Err.invalidInstructionData
  let admin    := a0
  let curve    ← AccountView.nextCursor admin
  let holder   ← AccountView.nextCursor curve
  let holdAcc  ← AccountView.nextCursor holder
  let tokProg  ← AccountView.nextCursor holdAcc
  nd curve
  nd holder
  nd holdAcc
  nd tokProg
  SolanaM.require (← AccountView.isSigner admin) Err.missingRequiredSignature
  SolanaM.require (← AccountView.isWritable holder) Err.invalidAccountData
  checkCurve curve progId
  checkTokenOr2022Prog tokProg
  SolanaM.require (← pubkeyEq (AccountView.dataPtr curve + cAdmin) (AccountView.keyPtr admin)) Err.invalidAccountData
  -- the token account is a real token account of this coin, owned by this holder
  SolanaM.require (← pubkeyEq (AccountView.ownerPtr holdAcc) (AccountView.keyPtr tokProg)) Err.illegalOwner
  SolanaM.require (← pubkeyEq (AccountView.dataPtr holdAcc) (AccountView.dataPtr curve + cMint)) Err.invalidAccountData
  SolanaM.require (← pubkeyEq (AccountView.dataPtr holdAcc + 32) (AccountView.keyPtr holder)) Err.invalidAccountData
  SolanaM.require (!(← pubkeyEq (AccountView.keyPtr holder) (AccountView.keyPtr curve))) Err.invalidArgument

  let amount ← loadU64 ixPtr 1
  let bal    ← AccountView.readDataU64 holdAcc 64
  let rPot   ← AccountView.readDataU64 curve cRPot
  let rPaid  ← AccountView.readDataU64 curve cRPaid
  let rSup   ← AccountView.readDataU64 curve cRSupply
  let pot    ← AccountView.readDataU64 curve cAccHold
  SolanaM.require (amount > 0 && rSup > 0 && bal <= rSup) Err.invalidArgument
  let cap ← mulDiv64 rPot bal rSup
  SolanaM.require (amount <= cap) Err.insufficientFunds
  let newPaid ← checkedAdd64 rPaid amount
  SolanaM.require (newPaid <= rPot) Err.insufficientFunds
  let newPot ← checkedSub64 pot amount Err.insufficientFunds
  AccountView.writeDataU64 curve cRPaid newPaid
  AccountView.writeDataU64 curve cAccHold newPot
  payOut curve holder amount

/-- op 7: the keeper opens a payout round: snapshot the holders' pot and the supply.
    accounts: [admin (signer), curve (w)] -/
@[noinline] private def handleStartRound (a0 : AccountView) (progId : Ptr) : SolanaM Unit := do
  let admin := a0
  let curve ← AccountView.nextCursor admin
  nd curve
  SolanaM.require (← AccountView.isSigner admin) Err.missingRequiredSignature
  checkCurve curve progId
  SolanaM.require (← pubkeyEq (AccountView.dataPtr curve + cAdmin) (AccountView.keyPtr admin)) Err.invalidAccountData
  let pot    ← AccountView.readDataU64 curve cAccHold
  let supply ← AccountView.readDataU64 curve cSupply
  SolanaM.require (pot > 0 && supply > 0) Err.invalidArgument
  AccountView.writeDataU64 curve cRPot pot
  AccountView.writeDataU64 curve cRPaid 0
  AccountView.writeDataU64 curve cRSupply supply

def entrypoint (input : Ptr) : SolanaM Unit := do
  let (n, a0, ix, progId) ← Input.parseIxOnly input
  SolanaM.require (ix.len >= 1) Err.invalidInstructionData
  let op ← loadU8 ix.ptr 0
  if op == 0 then
    SolanaM.require (n >= 2) Err.notEnoughAccountKeys
    handleInitConfig a0 progId
  else if op == 1 then
    SolanaM.require (n >= 5) Err.notEnoughAccountKeys
    handleCreate a0 progId ix.ptr ix.len
  else if op == 2 then
    SolanaM.require (n >= 7) Err.notEnoughAccountKeys
    handleBuy a0 progId ix.ptr ix.len
  else if op == 3 then
    SolanaM.require (n >= 5) Err.notEnoughAccountKeys
    handleSell a0 progId ix.ptr ix.len
  else if op == 4 then
    SolanaM.require (n >= 2) Err.notEnoughAccountKeys
    handleClaimDev a0 progId
  else if op == 5 then
    SolanaM.require (n >= 2) Err.notEnoughAccountKeys
    handleClaimPlatform a0 progId
  else if op == 6 then
    SolanaM.require (n >= 5) Err.notEnoughAccountKeys
    handlePayHolder a0 progId ix.ptr ix.len
  else if op == 7 then
    SolanaM.require (n >= 2) Err.notEnoughAccountKeys
    handleStartRound a0 progId
  else
    SolanaM.fail Err.invalidInstructionData

/-! ### theorems (kernel-checked, 0 `sorry`) -/

/-- the dev fee is never more than 5% of the amount. -/
theorem dev_fee_le_five (amt devBps : Nat) (h : devBps ≤ maxDevBps) :
    devFee amt devBps * 20 ≤ amt := by
  unfold devFee maxDevBps at *
  have : amt * devBps ≤ amt * 500 := Nat.mul_le_mul_left amt h
  have hd : (amt * devBps) / 10000 * 10000 ≤ amt * devBps := Nat.div_mul_le_self _ _
  omega

/-- the dev's part plus the holders' part is exactly the dev fee: nothing lost, nothing made up. -/
theorem fee_split_exact (amt devBps share : Nat) (h : share ≤ 10000) :
    devPart amt devBps share + holdPart amt devBps share = devFee amt devBps := by
  unfold holdPart devPart
  have h1 : devFee amt devBps * share ≤ devFee amt devBps * 10000 := Nat.mul_le_mul_left _ h
  have h2 : (devFee amt devBps * share) / 10000 ≤ (devFee amt devBps * 10000) / 10000 :=
    Nat.div_le_div_right h1
  have h3 : (devFee amt devBps * 10000) / 10000 = devFee amt devBps := Nat.mul_div_cancel _ (by decide)
  omega

/-- the platform fee is exactly 1% (rounded down) and never more than the amount. -/
theorem plat_fee_le_one (amt : Nat) : platFee amt * 100 ≤ amt := by
  unfold platFee platformBps
  have hd : (amt * 100) / 10000 * 10000 ≤ amt * 100 := Nat.div_mul_le_self _ _
  omega

/-- every fee together (dev + platform) is at most 6% of the amount, so a trade always has sol left. -/
theorem fees_le_amount (amt devBps : Nat) (h : devBps ≤ maxDevBps) :
    devFee amt devBps + platFee amt ≤ amt := by
  have a := dev_fee_le_five amt devBps h
  have b := plat_fee_le_one amt
  omega

/-- a buy never lowers the curve's k. -/
theorem buy_preserves_k (vSol vTok amt devBps : Nat) :
    let n := netIn amt devBps
    (vSol + n) * (vTok - calcBuyTokens vSol vTok amt devBps) ≥ vSol * vTok := by
  dsimp only [calcBuyTokens]
  generalize netIn amt devBps = n
  by_cases hz : vSol + n = 0
  · have hv0 : vSol = 0 := by omega
    simp [hv0]
  · have hmul : (n * vTok) / (vSol + n) * (vSol + n) ≤ n * vTok := Nat.div_mul_le_self _ _
    rw [Nat.mul_sub_left_distrib]
    have hsub : (vSol + n) * ((n * vTok) / (vSol + n)) ≤ n * vTok := by simpa [Nat.mul_comm] using hmul
    have hexp : (vSol + n) * vTok = vSol * vTok + n * vTok := Nat.add_mul vSol n vTok
    omega

/-- a buy never takes the last token. -/
theorem buy_never_takes_last (vSol vTok amt devBps : Nat) (hs : vSol > 0) (ht : vTok > 0) :
    calcBuyTokens vSol vTok amt devBps < vTok := by
  dsimp only [calcBuyTokens]
  generalize netIn amt devBps = n
  have hpos : 0 < vSol + n := by omega
  apply (Nat.div_lt_iff_lt_mul hpos).mpr
  have : n * vTok < (vSol + n) * vTok := Nat.mul_lt_mul_of_pos_right (by omega) ht
  simpa [Nat.mul_comm] using this

/-- a sell never pays out more sol than the curve's sol reserve. -/
theorem sell_bounded_by_reserve (vSol vTok tokensIn : Nat) (hs : vSol > 0) (ht : vTok > 0) :
    calcSellGross vSol vTok tokensIn < vSol := by
  dsimp only [calcSellGross]
  have hpos : 0 < vTok + tokensIn := by omega
  apply (Nat.div_lt_iff_lt_mul hpos).mpr
  have : tokensIn * vSol < (vTok + tokensIn) * vSol := by
    rw [Nat.add_mul]
    have : 0 < vTok * vSol := Nat.mul_pos ht hs
    omega
  simpa [Nat.mul_comm] using this

/-- a holder is never paid more than the whole holders' pot. -/
theorem holder_cap_le_pot (pot bal supply : Nat) (h : bal ≤ supply) :
    holderCap pot bal supply ≤ pot := by
  unfold holderCap
  by_cases hz : supply = 0
  · simp [hz]
  · have h1 : pot * bal ≤ pot * supply := Nat.mul_le_mul_left pot h
    have h2 : (pot * bal) / supply ≤ (pot * supply) / supply := Nat.div_le_div_right h1
    have h3 : (pot * supply) / supply = pot := Nat.mul_div_cancel pot (by omega)
    omega

/-- a payout the program accepts never takes a round past its pot. -/
theorem round_never_overpays (roundPot roundPaid roundSupply bal amount : Nat)
    (h : payoutOk roundPot roundPaid roundSupply bal amount = true) :
    roundPaid + amount ≤ roundPot ∧ amount ≤ roundPot := by
  unfold payoutOk at h
  simp only [Bool.and_eq_true, decide_eq_true_eq] at h
  have hc := holder_cap_le_pot roundPot bal roundSupply h.1.1.2
  omega

/-- supply + virtual tokens starts at 1b and a buy keeps it there, so supply stays under 1b. -/
theorem supply_stays_under_cap (supply vSol vTok amt devBps : Nat)
    (hinv : supply + vTok = supplyCap) (hs : vSol > 0) (ht : vTok > 0) :
    supply + calcBuyTokens vSol vTok amt devBps < supplyCap ∧
    (supply + calcBuyTokens vSol vTok amt devBps) + (vTok - calcBuyTokens vSol vTok amt devBps) = supplyCap := by
  have h := buy_never_takes_last vSol vTok amt devBps hs ht
  omega

end Qed.Launchpad
