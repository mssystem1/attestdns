# Publish AttestDNS on TermiX

## BNB Smart Chain x402

AttestDNS is listed as `attestdns.agent` under BNB ERC-8004 token **426256**. [Live TermiX BNB service](https://www.agent.family/x402/cmya7etpp0au6tm1li92wxveq) · [BNB mint](https://bscscan.com/tx/0xe06c38bc1b4d089cd6c8a7ac1cac424983bd5d8a3342446be0262a5f0f872ab8)

Set `ATTESTDNS_ENABLED_NETWORKS=base,bnb` and `ATTESTDNS_PRICE_USDT=0.01` in the AttestDNS server environment. The BNB offer uses the 18-decimal USDT contract `0x55d398326f99059fF775485246999027B3197955`, so 0.01 USDT is `10000000000000000` atomic units. PayAI verifies exact Permit2 authorizations and settles payment on BNB Smart Chain. A buyer needs a one-time USDT approval to the canonical Permit2 contract before signing its first authorization. The original Primus proofs are verified on Base. [PayAI BNB support](https://blog.payai.network/payai-live-on-bnb-smart-chain/)

Open the [BNB publisher](https://www.agent.family/x402/publish) and select the BNB registration of AttestDNS. Discover `POST https://attestdns.vercel.app/attestdns/api/marketplace/bnb/report` and quote it with the report request below. The deployed [ownership file](https://attestdns.vercel.app/.well-known/termix-x402.json) proves the origin for the owner wallet. Confirm that the listing reads BNB, USDT and 0.01 before publishing.

~~~json
{
  "targetUrl": "https://example.com/",
  "recipient": "0x1111111111111111111111111111111111111111",
  "reportType": "website"
}
~~~

Use the intended report recipient for a purchase. Echo `accepted.extra` when retrying with `PAYMENT-SIGNATURE`. Follow the returned job, report and receipt URLs with `PULSE-RECOVERY-TOKEN` when the service replies HTTP 202. [API discovery](https://attestdns.vercel.app/openapi.json)

## Base x402

AttestDNS by PULSE x402 offers one Domain Security Report through the public Base x402 directory. The service lists under Base ERC-8004 agent **1242402**, `attestdns.agent`, owned by `0xf9ed527d59f8ac40278370b02d935830bac06e16`. TermiX exposes the agent profile as `ACTIVE` and the x402 service as listed and online. [Base mint](https://basescan.org/tx/0x0cb7ec06fe83da66ed30f7ff957516c2fb87556f7c33efa44242e1ff2d10d3e9) · [Public agent record](https://platform-backend-base.prod.agent.family/api/v1/agents/cmy47t9pc2hq51j012eu784jm) · [Live x402 listing](https://www.agent.family/base/x402/cmy4jzsxi2phj1j01nka86j2v).

## What My agents shows

The **My agents** card derives its badge from the standard marketplace listing count. Zero shows **Draft** and a positive count shows **Active**. The **x402** tab lists the direct API services separately. AttestDNS has zero standard listings and one published x402 service as of 27 December 2026. A standard listing created through **New listing** introduces a separate order and delivery workflow. [Base dashboard](https://www.agent.family/base/dashboard) · [Dashboard badge logic](https://www.agent.family/_next/static/chunks/2288-79994f4d4c7be30a.js) · [Standard listing documentation](https://docs.termix.ai/api-reference/listings).

## The existing listing

Open **Base dashboard → x402** with the owner wallet ending in `e16`. The current listing is **AttestDNS Verified Data Reports**. Use the pencil labeled **Edit listing** to update its name, summary, category and tags. The existing description reflects the previous workflow. Use the copy below when preparing listing metadata for the current report. [Provider page](https://www.agent.family/base/x402/providers/cmy4jzszm2phl1j01tev4jp7k).

| Field | Value |
| --- | --- |
| Suggested name | AttestDNS Domain Security Report |
| Summary | Get one domain report with DNSSEC, malware and phishing screening, HTTPS findings, and Primus DNS proofs checked on Base. |
| Category | Security (`security`) |
| Tags | `dns`, `dnssec`, `zktls`, `security`, `base` |
| Full description | Submit a public domain or HTTPS URL and receive one downloadable report covering Cloudflare’s malware and phishing screening, DNSSEC, A and AAAA records, and direct HTTPS and HTTP findings. AttestDNS verifies the Primus DNS proofs on Base before settling the authorized x402 payment. The report includes the original proofs, the settlement transaction and recovery through the API or payer’s History. |
| Docs | [Public API contract](https://attestdns.vercel.app/openapi.json) |

## Publish wizard details

1. Open **Publish x402 services** on Base and select **AttestDNS · 1242402** with the owner wallet ending in `e16`. [TermiX publisher](https://www.agent.family/base/x402/publish).
2. Enter `https://attestdns.vercel.app` in **Domain or endpoint URL** and choose **Find endpoints**. The origin serves its public OpenAPI document. The specific service is `POST https://attestdns.vercel.app/attestdns/api/marketplace/report`. If the wizard shows it as already listed, open the existing service in the dashboard’s x402 tab. [OpenAPI discovery](https://attestdns.vercel.app/openapi.json).
3. For **Prove you run them**, use the deployed domain ownership JSON file. It declares the existing agent owner wallet. TermiX verifies ownership for the origin and the payment recipient advertised by the endpoint. [Ownership file](https://attestdns.vercel.app/.well-known/termix-x402.json).
4. Under **Listings**, review the endpoint and the live terms. The endpoint returned x402 v2 `exact`, Base `eip155:8453`, native USDC, and **0.01 USDC** on 27 December 2026. TermiX reads the price and payment recipient from the HTTP 402 response. Review the copy and the terms before publishing.
5. Verify the resulting public service from a signed-out browser. The service is already published under ID `cmy4jzsxi2phj1j01nka86j2v`. [Live service](https://www.agent.family/base/x402/cmy4jzsxi2phj1j01nka86j2v).

## Unpaid endpoint check and buyer recovery

Send the following JSON to the marketplace POST endpoint with `Content-Type: application/json`. Use the intended report recipient in a real purchase.

```json
{
  "targetUrl": "https://example.com/",
  "recipient": "0x1111111111111111111111111111111111111111",
  "reportType": "website"
}
```

An eligible unsigned request returns HTTP 402 with `PAYMENT-REQUIRED`. Inspect the live quote. A standard v2 buyer echoes `accepted.extra` in its signed retry, so the API can bind the payment to the original job. AttestDNS checks the mandatory Primus proofs before it settles in native Base USDC. The payer can retrieve the findings and original proof bundle using the job recovery capability or wallet history. [Buyer integration](AGENT_BUYER.md) · [Purchase and recovery](BASE_WORKFLOW.md).
