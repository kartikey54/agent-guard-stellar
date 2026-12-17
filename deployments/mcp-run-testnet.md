# MCP client run on testnet

Vault `CBKKOMSNE37BRKUSIUJBZTZJKNWXXCSBHYTOEUCMHFYDLSONXKZFFZEJ`.

- owner sets policy for MCP agent GCUN5RNWK5MFGCL3GOYAOJGMX3TQNOGWIIXD4LZOJAXPD2CN4FEPD66S: tx 9507e97f0cdeb543542ffed262e1c4bfd58483594833d12a0e745f3c9262ff8e
- tools: agentguard_paid_fetch, agentguard_pay, agentguard_wait_for_cosign, agentguard_status
- agentguard_paid_fetch /api/weather -> HTTP 200, vault Paid, tx cb41ceb4ee089ce6e2706daaa555f21cc61e054fbf4bc88720acfd7cee00169a, X-PAYMENT-RESPONSE ok
- agentguard_paid_fetch /api/report -> HTTP 402, vault Denied (payee not allowed), tx f3f9e51a2554f4b5d8064831b4841e7cabf90b98a6ce59da8705bf703eac88a0
