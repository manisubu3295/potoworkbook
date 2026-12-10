# Usability test: scan to approved PO in under 5 minutes

Required before release (spec section 0a): **3 staff users complete scan to approved PO unaided in under 5 minutes.** Record every stumble and fix it before release.

This has **not been run yet**. It needs real office staff, on their own phones, on the staging server.

## Set-up

- Staging server with the client's districts and sites, and one Admin account for the approver.
- Three staff accounts that have never used the app (first sign-in shows the short tour).
- Each tester gets one real paper bill or WhatsApp photo they have not seen in the app, and their own phone.
- One observer per tester, with a stopwatch and this sheet. The observer does not help, except to say "carry on as you think best".

## Task given to each tester (read it out, nothing more)

> "This bill is from the site at ___. Put it in the app and get the purchase order approved. Tell me when you are done."

The approver is in the room and approves when the order arrives (time the approval separately).

## What to record per tester

| Step | Start (mm:ss) | Done (mm:ss) | Stumbles (what, where, how long) |
|---|---|---|---|
| Sign in |  |  |  |
| Choose year and site |  |  |  |
| Upload / photograph the bill |  |  |  |
| Wait for reading |  |  |  |
| Check the bill (fix amber fields) |  |  |  |
| Quotation step |  |  |  |
| Create the PO, send for approval |  |  |  |
| **Total (sign-in to sent)** |  |  |  |
| Approval by Admin |  |  |  |

A stumble is any pause over 10 seconds, a wrong tap that needed going back, a question to the observer, or a visible error message.

## Pass

All three testers reach "sent for approval" unaided, and sign-in to approved PO is under 5 minutes for each.

## After the test

1. List every stumble, with the screen and what was expected.
2. Fix each one (wording, button placement, defaults, help text).
3. Re-run with one new tester to confirm the fixes.

## Reference timing

The automated end-to-end test (`npm run test:e2e`) runs the same path with the synthetic timber bill in about 30 seconds on desktop and on a phone-sized screen. That proves the path works, not that people find it easy.
