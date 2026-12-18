# When to Mock

Mock **only at true system boundaries**:
- External HTTP APIs (payments, email, third-party SaaS)
- Clocks, timers, and randomness
- External storage/network only when an isolated local test database or temp directory (`$env:TEMP`) is impractical

Do **not** mock:
- Your own modules, classes, or helper functions
- Internal collaborators
- Anything you own and can run fast in-process or in an isolated temp workspace

## Designing for Clean Boundary Fakes

### 1. Inject External Dependencies
Pass boundary clients in rather than instantiating them inside business logic:

```typescript
// Easy to test with a boundary fake
function processPayment(order: Order, paymentClient: PaymentClient) {
  return paymentClient.charge(order.total);
}

// Hard to test — hard-wired external dependency
function processPayment(order: Order) {
  const client = new StripeClient(process.env.STRIPE_KEY);
  return client.charge(order.total);
}
```

### 2. Prefer Typed SDK Operations Over Generic Fetchers
Expose one small method per external operation instead of one generic multiplexer that forces conditional logic inside test doubles:

```typescript
// GOOD: Each operation has a clear, typed contract
const api = {
  getUser: (id: string) => fetch(`/users/${id}`),
  getOrders: (userId: string) => fetch(`/users/${userId}/orders`),
  createOrder: (data: OrderInput) => fetch("/orders", { method: "POST", body: JSON.stringify(data) }),
};

// BAD: Every test double must parse URLs and branch on options
const api = {
  fetch: (endpoint: string, options?: RequestInit) => fetch(endpoint, options),
};
```

Benefits:
- Each fake returns one concrete shape
- Zero branching logic inside test setup
- Immediately clear which external endpoints a test depends on
- Full compile-time type checking per operation
