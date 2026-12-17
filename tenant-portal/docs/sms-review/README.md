# Modus resident texting · Review packet

Local draft for Modus Labs, LLC. Scope covers properties managed directly by Modus. No campaign submission, public hosting or live messaging is included.

## Evidence for the campaign

Use the [registration draft](../twilio-registration-draft.md) after checking the business brand and final sender configuration. These captures use fictional details and the actual portal components with offline services. Recheck them against the deployed screens before sharing.

| Location | How consent works |
| --- | --- |
| [Invited resident signup](signup.png) | The box starts unchecked. The resident enters their number and may check the box before continuing. Changing the number clears the choice. |
| [Account settings](settings.png) | Under Settings & Profile, the resident can enable or disable SMS in Notification Preferences. The switch identifies the saved number by its last four digits. |
| [Owner settings](owner.png) | Separate optional consent applies to the designated owner. The pilot button sends only to that owner's verified phone. |
| [Management preview](overview.png) | Internal only. Sample consent and delivery counts. Exclude this image from the campaign. |

Run `node e2e/sms-preview.mjs` for offline checks. Add `--capture` to refresh the images.

The [public evidence preview](consent.html), [full privacy text](privacy.html) and [full terms](terms.html) are the release candidates. Follow the [release instructions](../sms-pilot.md) after review.

## Proposed privacy policy addition for legal review

Modus Labs, LLC records your mobile number and the time, method and status of your SMS consent. We use this information to manage your preferences and deliver property messages. Our messaging providers process phone numbers, message content and delivery information to provide this service. We do not sell mobile information or share mobile numbers, text messaging opt-in data or consent with third parties or affiliates for marketing or promotional purposes.

## Proposed terms addition for legal review

By opting in, you agree to receive recurring informational text messages from Modus Labs, LLC about property notices, maintenance and rent. Consent is optional. You can use the resident portal without agreeing to texts. Message frequency varies. Message and data rates may apply. Reply STOP to unsubscribe or HELP for assistance. You can also turn off texts in your account. After replying STOP, reply START and opt in again through your account to resume messages. Carriers are not liable for delayed or undelivered messages. Texts are notifications only. Ordinary replies are not monitored. For help, sign in to [Modus](https://www.getmodusam.com) and open Messages. See our [privacy policy](https://www.getmodusam.com/privacy).

## Before launch

1. Confirm Twilio approved the business brand for Modus Labs, LLC and the correct EIN. Check the campaign separately. Avoid using the earlier personal registration.
2. Confirm message retention, provider practices and final wording with the policy reviewer. Publish the reviewed terms and privacy policy and verify both links while signed out.
3. Host the two approved resident screenshots at public URLs for reviewers. Check the [Twilio campaign guide](https://help.twilio.com/articles/11847054539547) against the final submission.
4. Confirm sender assignment, signed webhook URLs, delivery callbacks and keyword handling. Verify the configured HELP response gives the Modus website and Messages instructions. Check for duplicate automatic responses.
5. After approval and explicit authorization, use an allowlisted owner phone only. Verify outgoing delivery, an ordinary reply creates no thread, HELP, STOP, blocked delivery, START and renewed portal consent before considering a tenant rollout. Keep automated reminders disabled throughout the pilot.
