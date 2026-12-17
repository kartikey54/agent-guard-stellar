# Any AgentGuard vault can pay, in USDC (testnet, 2026-12-17)

Produced by `node agent/any-vault-demo.mjs`. Every key here was made for this run and thrown away.

- Seller prices in testnet USDC (`CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA`) and accepts any vault whose code hash is `f7169897c93eb492804af68626f82bf3bbd31dac997e3e257dc89df213c1167f`. Its reference vault is `CBKKOMSNE37BRKUSIUJBZTZJKNWXXCSBHYTOEUCMHFYDLSONXKZFFZEJ`; the paying vault below is not that one.
- owner adds a USDC trustline and buys testnet USDC on the testnet DEX: https://stellar.expert/explorer/testnet/tx/2903b84233dee268e39e8f27dd08075dc0bd70e8823ffcc4585354731f433727
- shop adds a USDC trustline: https://stellar.expert/explorer/testnet/tx/2b5c5ffab6b15429a6332e298c9d225221fc7787f57951988b5751846f3db3f9
- new vault `CAYSDDL6IJN33OPULHHHJJONH7JJULE3UEXQABHGMGGPUZXR5ZTSCAFT`, token USDC, policy 10 USDC per payment, 25 per day, co-sign above 5, payees = [shop]
- deploy vault: https://stellar.expert/explorer/testnet/tx/48457644a8c9dbad9351be2b9d86f894c9af3401371e0bde38952b89955da19b
- owner deposits 50 USDC: https://stellar.expert/explorer/testnet/tx/6a540a672aed5dd3c46e5853e1f698d7ef5ac8218e729bed2815730c9c4d10f6
- owner sets the agent policy: https://stellar.expert/explorer/testnet/tx/5dcd08db317be042cdc4a1de0a746640ea0734704d50bd9292545cf2f28a1847
- GET /api/weather -> 402: 1 USDC to the shop, nonce f456b1c5..., vaultWasmHash f7169897...
- agent calls pay_ref on its vault -> Paid: https://stellar.expert/explorer/testnet/tx/2f1935c0a3def1090d77a7f6cc5ae7789d2b8426421fa293427f3e0d2c8ac6e7
- retry with X-PAYMENT naming the new vault -> HTTP 200, X-PAYMENT-RESPONSE set; shop USDC 0.0000000 -> 1.0000000
- same proof again -> HTTP 402 (unknown or expired nonce for this resource)
- /api/report asks for 4 USDC to an address not on the policy; the vault answers Denied (payee not allowed): https://stellar.expert/explorer/testnet/tx/f2a4fe471f107896269bb808318b4f9c04a1b0c6e37ad42aed8da0cdeb79f057
- a proof that names a contract which is not an AgentGuard vault (the USDC token contract) -> HTTP 402 (could not read the paying vault)
