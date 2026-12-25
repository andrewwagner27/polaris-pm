// How long a bank payment takes, said the same way everywhere (F-31). create-payment-intent repeats it in its e-mail.
export const BANK_PAYMENT_TIME = "4–6 business days";
// Rent due on the 1st can be paid through the 5th; the late fee is added on the 6th (database: a2_assess_late_fees).
export const GRACE_DAY = 5;
