# Payments

A payments backend in Go: customers open wallets, deposit money, convert currencies and pay each other. There's a web app for customers, and one for the reviewers who decide on risky payments. Seven services share one Go module, `github.com/nuroqzavitex/payments`. Every movement of money is recorded in a double-entry ledger.

## Architecture

```mermaid
flowchart LR
    client([Customer]) -->|web app, or JSON API| gateway

    gateway -->|HTTP| auth
    gateway -->|gRPC, HTTP| wallet
    gateway -->|HTTP| transfer
    gateway -->|HTTP| webhook
    transfer -->|gRPC: hold, capture, release| wallet

    wallet -->|WALLET stream| nats{{NATS JetStream}}
    transfer -->|TRANSFER stream| nats
    nats --> notification
    nats --> webhook

    notification -->|look up an address| auth
    notification -->|SMTP| mail([Email])
    webhook -->|signed HTTP| receiver([Customer's server])

    reviewer([Reviewer]) -->|browser| admin
    admin -->|sign-in| gateway
    admin -->|reviews, mTLS| transfer
    admin -->|reconciliation, mTLS| wallet
```

| Service | Ports | What it does |
|---|---|---|
| gateway | 8080 public, 9080 metrics, 9088 internal | The only public entry point: serves the customers' web app, checks tokens, limits rates, routes requests |
| wallet | 8081, gRPC 9081, internal 9091 | The ledger: wallets, deposits, holds, currency conversion, statements, reconciliation |
| auth | 8082, internal 9082 | Users, passwords (argon2id), access tokens (EdDSA) and rotating refresh tokens |
| transfer | 8083, internal 9083 | Runs transfers as sagas, with risk checks and manual review |
| notification | 8084 | Turns events into emails, with retries and a dead-letter queue |
| webhook | 8085 | Delivers signed webhooks, with retries, a delivery log and replay |
| admin | 8086, 9086 metrics | The reviewers' web app, and the API behind it |

Each service except the gateway and admin has its own PostgreSQL database, and can only connect to that one. Redis holds rate limits, risk counters and a cache of idempotency keys.

## How a transfer works

`POST /v1/transfers` answers `202 Accepted` right away. The transfer service then moves the money in steps, and `GET /v1/transfers/{id}` shows where it is.

```mermaid
stateDiagram-v2
    [*] --> pending
    pending --> funds_held: allowed, money held
    pending --> in_review: needs review, money held
    pending --> failed: denied or refused
    in_review --> funds_held: approved
    in_review --> compensating: rejected or timed out
    funds_held --> completed: captured
    funds_held --> compensating: capture refused
    compensating --> reversed: money returned
    completed --> [*]
    failed --> [*]
    reversed --> [*]
```

1. **Screen.** The risk engine looks at the amount, the sender's recent transfers, and the receiving wallet. It allows the transfer, sends it to review, or denies it.
2. **Hold.** The money leaves the sender's wallet for a holds account.
3. **Review**, if the engine asked for one. A reviewer approves or rejects the transfer. After 24 hours without an answer, it is rejected.
4. **Capture or release.** The receiver gets the money, or the sender gets it back.

A step that fails for a temporary reason is retried with backoff. Every step is idempotent, so a retry never moves money twice.

## Rules the code keeps

- **Money is an integer.** Amounts are `int64` counts of minor units, such as cents, and never floats.
- **The ledger balances.** In every transaction, debits equal credits in each currency. Wallet balances come from ledger entries.
- **History is append-only.** The services' database roles can't update or delete ledger entries or risk decisions.
- **Retries are safe.** Requests that move money carry an `Idempotency-Key`.
- **Events aren't lost.** They are written to an outbox in the same database transaction as the change they describe, then published to NATS. Consumers handle duplicates.
- **The books are checked.** A scheduled job reconciles the ledger, daily by default, and reports anything that doesn't add up.

## Security

- The gateway checks access tokens, and wallet, transfer and webhook check them again.
- gRPC and internal endpoints use mutual TLS, and each one lists the services that may call it.
- Each database has an owner role for migrations and a restricted role for the running service.
- Only users with the `reviewer` role can decide on a transfer, and never on one they sent. Every decision goes to an audit log.
- In the customers' web app, the refresh token is in an `HttpOnly` cookie that page scripts can't read, and the access token is only in memory.
- The admin service keeps reviewers' tokens on the server. The browser only gets an `HttpOnly` session cookie, which ends after 30 minutes without use, or 12 hours.
- Webhooks are signed with HMAC-SHA256, following [Standard Webhooks](https://www.standardwebhooks.com).

## Run it

You need Go 1.26, Docker, `make` and OpenSSL.

```bash
make keys    # signing keys for access tokens, in secrets/
make certs   # development certificates for mutual TLS, valid for a week
docker compose --profile app up -d --build --wait
```

This starts the infrastructure, runs the migrations, and starts all seven services. Open http://localhost:8080, create an account, open a wallet and add some money. To see a payment arrive, create a second account in a private window, and send it to that account's wallet ID.

To try the API, open [`api/gateway.http`](api/gateway.http) with the VS Code [REST Client](https://marketplace.visualstudio.com/items?itemName=humao.rest-client) extension and send the requests in order. The other files in [`api/`](api) cover transfers, currency conversion, risk reviews, webhooks and reports.

| UI | URL |
|---|---|
| Customers' web app | http://localhost:8080 |
| Review desk, for reviewers | http://localhost:8086 |
| Mailpit, for the emails | http://localhost:8025 |
| Jaeger, for traces | http://localhost:16686 |
| Prometheus | http://localhost:9090 |
| Grafana | http://localhost:3000 |

### Review a transfer

Create an account in the web app, then make it a reviewer:

```bash
make reviewer EMAIL=dana@example.com
```

Sign in at http://localhost:8086. The queue shows the transfers that are waiting, the one that runs out of time first at the top. Each one shows why it was held and what else its sender did. Approving or rejecting needs a note. By default, transfers of $1,000 or more always need a review.

### Work on it

To work on one service, start only the infrastructure with `docker compose up -d`, then run the service from source with `make run-wallet`, or `run-auth`, `run-transfer`, `run-notification`, `run-webhook` or `run-gateway`. Add `ARGS=-migrate` the first time, to create a service's tables. The gateway has none.

The web apps are in [`web/app`](web/app), for customers, and [`web/admin`](web/admin), for reviewers. They use React and TypeScript, and need Node.js 24. `make web` builds both. The gateway serves the first, and `make run-admin` the second. For changes that show up as you save, also run `npm run dev` in the app's directory.

## Test it

| Command | What it runs |
|---|---|
| `make test` | Unit tests, without Docker |
| `make test-integration` | Every test, against PostgreSQL, Redis and NATS in throwaway containers |
| `make test-web` | The web apps' type checks and tests |
| `make test-race` | The same, with the race detector, as in CI |
| `make loadtest-up`, then `make loadtest` | A k6 load test of transfers through the gateway |
| `make chaos-up`, then `go run ./cmd/chaos -duration 3m -faults chaos/gameday.sh` | Transfers while services crash and the network fails, then a check that no money was lost or moved twice |

## Deploy it

One [Dockerfile](Dockerfile) builds the services, and [another](Dockerfile.web) the two with a web app inside, gateway and admin. One [Helm chart](deploy/helm/payments) deploys them all, except admin for now. [`deploy/kind`](deploy/kind) has a local Kubernetes cluster to try it on. CI lints, tests and builds the images on every push to `main`.

## Repository layout

| Path | What's there |
|---|---|
| [`cmd/`](cmd) | One program per service, plus development tools |
| [`internal/`](internal) | Each service's code, and what they share in [`internal/platform`](internal/platform) |
| [`web/`](web) | The web apps, for customers and for reviewers |
| [`db/`](db) | Migrations and SQL queries, per database |
| [`proto/`](proto), [`gen/`](gen) | The gRPC contract, and the code generated from it |
| [`deploy/`](deploy) | Configuration for PostgreSQL, Prometheus, Grafana, Helm and kind |
| [`loadtest/`](loadtest), [`chaos/`](chaos) | Load tests and the chaos scenario |

After changing SQL queries or `.proto` files, run `make generate`. It needs [`sqlc`](https://sqlc.dev), [`buf`](https://buf.build), `protoc-gen-go` and `protoc-gen-go-grpc`.

## Current limits

- Exchange rates come from a [development file](internal/fx/devrates.json), not a live provider. With `APP_ENV=production`, the wallet and transfer services refuse to start until a real one is added.
- The admin service keeps sessions in memory, so it runs as one replica, and a restart signs everyone out.
- Deposits are simulated: they aren't connected to a bank or a card processor.

## License

[MIT](LICENSE)
