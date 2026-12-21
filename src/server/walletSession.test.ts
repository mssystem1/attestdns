import assert from "node:assert/strict";
import { test } from "node:test";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { capability, createMemoryJournal } from "./journalStore.js";
import { createWalletSessions, WalletSessionError } from "./walletSession.js";

test("wallet history uses domain-bound single-use signatures and expiring private sessions", async () => {
  let now = Date.now(); const store = createMemoryJournal(() => now);
  const auth = createWalletSessions(store, "https://ai-pulse.tech", { now: () => now });
  const owner = privateKeyToAccount(generatePrivateKey()); const attacker = privateKeyToAccount(generatePrivateKey());
  const challenge = await auth.challenge(owner.address);
  assert.match(challenge.message, /Origin: https:\/\/ai-pulse.tech/);
  assert.match(challenge.message, /cannot authorize a payment, transaction or credential grant/);
  const signature = await owner.signMessage({ message: challenge.message });
  const results = await Promise.allSettled([auth.authorize(challenge.nonce, signature), auth.authorize(challenge.nonce, signature)]);
  assert.equal(results.filter(result => result.status === "fulfilled").length, 1);
  const session = results.find(result => result.status === "fulfilled"); if (session?.status !== "fulfilled") throw new Error();
  assert.equal(await auth.authenticate(session.value.token), owner.address.toLowerCase());
  await assert.rejects(auth.authenticate(capability()), WalletSessionError);
  const wrong = await auth.challenge(owner.address);
  await assert.rejects(auth.authorize(wrong.nonce, await attacker.signMessage({ message: wrong.message })), WalletSessionError);
  now += 900_001; await assert.rejects(auth.authenticate(session.value.token), WalletSessionError);
});

test("history cursors preserve jobs created at the same millisecond", async () => {
  const store = createMemoryJournal();
  const ids = ["a", "b", "c"].map(letter => "att_" + letter.repeat(32));
  for (const id of ids) await store.index("owner", id, 1234);
  const first = await store.history("owner", "+", 2);
  const second = await store.history("owner", first[1]!, 2);
  assert.equal(new Set([...first, ...second]).size, 3);
});
