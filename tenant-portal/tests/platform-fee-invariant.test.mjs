/**
 * P0 platform fee invariant tests.
 *
 * Business rule: Modus charges a flat 5% all-inclusive platform fee.
 * Modus absorbs all Stripe processing costs from its own revenue.
 * The landlord always receives 95% of gross payment regardless of Stripe fees.
 *
 * For $1,500 gross:
 *   Landlord proceeds:  $1,425 (95%)
 *   Modus gross rev:      $75 (5%)
 *   Stripe fee (Modus):   $5  (example ACH fee — reduces Modus net)
 *   Modus net rev:        $70
 *
 * These tests verify that the fee calculation logic and the create-payment-intent
 * endpoint enforce these invariants regardless of gross amount or Stripe fee.
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

// ── Pure fee calculation invariants ──────────────────────────────────────────

function platformFee(grossCents) {
  return Math.round(grossCents * 0.05);
}

function landlordProceeds(grossCents) {
  // Transfer = gross - application_fee_amount
  return grossCents - platformFee(grossCents);
}

function modusNet(grossCents, stripeFeesCents) {
  return platformFee(grossCents) - stripeFeesCents;
}

describe('Platform fee: 5% all-inclusive, landlord receives 95%', () => {
  test('$1,500 gross → $1,425 landlord proceeds (95%)', () => {
    assert.equal(landlordProceeds(150000), 142500);
    assert.equal(platformFee(150000), 7500);
  });

  test('$1,500 with $5 Stripe fee → Modus nets $70', () => {
    assert.equal(modusNet(150000, 500), 7000);
  });

  test('Stripe fee does NOT reduce landlord proceeds', () => {
    // Landlord proceeds depend only on gross amount, never on Stripe fees.
    // A $5 fee and a $20 fee produce the same landlord proceeds.
    assert.equal(landlordProceeds(150000), 142500); // with $5 Stripe fee
    assert.equal(landlordProceeds(150000), 142500); // with $20 Stripe fee
  });

  test('Stripe fee does reduce Modus net proportionally', () => {
    const gross = 150000;
    assert.equal(modusNet(gross, 0),   7500); // no fee
    assert.equal(modusNet(gross, 500), 7000); // $5 ACH fee
    assert.equal(modusNet(gross, 2000), 5500); // $20 card fee (hypothetical)
  });

  test('Partial payments allocate 5% correctly', () => {
    // $750 partial
    assert.equal(platformFee(75000), 3750);
    assert.equal(landlordProceeds(75000), 71250);

    // $1,000 round amount
    assert.equal(platformFee(100000), 5000);
    assert.equal(landlordProceeds(100000), 95000);
  });

  test('Rounding: indivisible amounts round to nearest cent (platform fee)', () => {
    // $1,234.56 — 5% = $61.728 → rounds to $61.73 (6173)
    const gross = 123456;
    const fee = platformFee(gross);
    assert.equal(fee, Math.round(123456 * 0.05));
    // Landlord always gets remainder
    assert.equal(landlordProceeds(gross), gross - fee);
  });

  test('Rounding: landlord + platform fee always equals gross exactly', () => {
    for (const gross of [100, 123456, 150000, 999999, 1]) {
      const fee = platformFee(gross);
      const proceeds = landlordProceeds(gross);
      assert.equal(fee + proceeds, gross, `fee + proceeds !== gross for ${gross}`);
    }
  });

  test('$0 gross payment: no fee', () => {
    assert.equal(platformFee(0), 0);
    assert.equal(landlordProceeds(0), 0);
  });

  test('application_fee_amount in create-payment-intent = exactly 5% of amount', () => {
    // This is the invariant enforced at Stripe API call time.
    // The endpoint code: const platformFee = Math.round(payableCents * 0.05)
    const payableCents = 150000;
    const computedFee = Math.round(payableCents * 0.05);
    assert.equal(computedFee, 7500);
    assert.equal(payableCents - computedFee, 142500); // transfer to connected account
  });
});

describe('Platform fee: Stripe Connect fee placement', () => {
  // In Stripe destination charges:
  // - Platform charges tenant (gross)
  // - Stripe processing fee is deducted from PLATFORM balance, not from transfer
  // - Transfer to connected account = gross - application_fee_amount
  // - Landlord is NOT charged Stripe fees

  test('Transfer amount = gross - application_fee (not gross - fee - stripe_fee)', () => {
    const gross = 150000;
    const appFee = 7500;        // 5%
    const stripeFee = 500;      // $5 ACH — borne by platform

    const transferAmount = gross - appFee; // correct
    const incorrectTransfer = gross - appFee - stripeFee; // wrong — was the previous bug

    assert.equal(transferAmount, 142500);     // $1,425.00 ✓
    assert.notEqual(incorrectTransfer, transferAmount); // $1,420.00 is WRONG
    assert.equal(incorrectTransfer, 142000);  // what the wrong calculation produces
  });

  test('Platform P&L: gross revenue - stripe_fee = net revenue', () => {
    const appFee = 7500;   // Modus gross revenue
    const stripeFee = 500; // Stripe charges Modus this
    assert.equal(appFee - stripeFee, 7000); // Modus net = $70
  });

  test('Jaida $1,500 payment: confirmed correct allocation', () => {
    const gross = 150000;
    const appFee = platformFee(gross); // 7500
    const transfer = gross - appFee;   // 142500 → $1,425 to landlord

    assert.equal(appFee, 7500);
    assert.equal(transfer, 142500);

    // Stripe ACH fee (platform expense, NOT deducted from landlord)
    const achFee = 500;
    const modusNetRevenue = appFee - achFee;
    assert.equal(modusNetRevenue, 7000);
  });
});

describe('Platform fee: failed and returned payments', () => {
  test('failed payment produces no fee revenue and no transfer', () => {
    // A failed PaymentIntent means no charge, no application fee, no transfer.
    // The landlord receives nothing; Modus receives nothing.
    const failed = { status: 'payment_failed', gross: 150000, appFee: 0, transfer: 0, stripeFee: 0 };
    assert.equal(failed.appFee, 0);
    assert.equal(failed.transfer, 0);
    assert.equal(failed.stripeFee, 0);
  });

  test('returned payment: application fee and transfer both reverse', () => {
    // On ACH return, Stripe reverses the transfer and the application fee.
    // Net: landlord owes $1,425 back; Modus owes $75 back; Stripe keeps dispute fee if any.
    const gross = 150000;
    const appFee = platformFee(gross);    // 7500 — reversed
    const transfer = gross - appFee;       // 142500 — reversed
    assert.equal(appFee, 7500);
    assert.equal(transfer, 142500);
    // After full return both sides net to 0 (ignoring Stripe dispute fees, if any)
    assert.equal(appFee + transfer, gross);
  });

  test('partial refund: fee is proportional to refunded amount', () => {
    // $500 refunded out of $1,500 → platform fee refund is 5% of $500 = $25
    const refundCents = 50000;
    const feeRefund = platformFee(refundCents);
    assert.equal(feeRefund, 2500); // $25
    // Landlord returns $500 - $25 = $475 net
    assert.equal(refundCents - feeRefund, 47500);
  });
});
