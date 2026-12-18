# Good and Bad Tests

## Good Tests

**Behavior-focused & integration-style**: Exercise real public interfaces instead of mocking internal parts.

```typescript
// GOOD: Tests observable behavior through public API
test("user can checkout with valid cart", async () => {
  const cart = createCart();
  cart.add(product);
  const result = await checkout(cart, paymentMethod);
  expect(result.status).toBe("confirmed");
});
```

Characteristics:
- Verifies behavior callers/users actually care about
- Uses the public interface only
- Survives internal refactoring without changes
- Describes **WHAT**, not **HOW**
- One clear logical behavior per test ("and" in a test name usually means split it)

## Bad Tests

### 1. Implementation-Detail Tests
Coupled to internal collaborators or call order:

```typescript
// BAD: Asserts internal wiring instead of behavior
test("checkout calls paymentService.process", async () => {
  const mockPayment = jest.mock(paymentService);
  await checkout(cart, payment);
  expect(mockPayment.process).toHaveBeenCalledWith(cart.total);
});
```

Red flags:
- Mocking your own internal modules
- Testing private methods
- Asserting exact call counts or call order
- Breaks on refactor when behavior did not change

### 2. Side-Channel Verification
Bypassing the public interface to inspect internal storage:

```typescript
// BAD: Queries database directly instead of public API
test("createUser saves to database", async () => {
  await createUser({ name: "Alice" });
  const row = await db.query("SELECT * FROM users WHERE name = ?", ["Alice"]);
  expect(row).toBeDefined();
});

// GOOD: Verifies observable round-trip through the public API
test("createUser makes user retrievable", async () => {
  const user = await createUser({ name: "Alice" });
  const retrieved = await getUser(user.id);
  expect(retrieved.name).toBe("Alice");
});
```

### 3. Tautological Tests
Expected value is recomputed using the same logic as the implementation:

```typescript
// BAD: Restates implementation logic
test("calculateTotal sums line items", () => {
  const items = [{ price: 10 }, { price: 5 }];
  const expected = items.reduce((sum, i) => sum + i.price, 0);
  expect(calculateTotal(items)).toBe(expected);
});

// GOOD: Uses an independent known-good literal
test("calculateTotal sums line items", () => {
  expect(calculateTotal([{ price: 10 }, { price: 5 }])).toBe(15);
});
```
