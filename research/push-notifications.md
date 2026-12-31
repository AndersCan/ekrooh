# Research: push notifications for p2p apps

Status: **not planned**. `docs/ROADMAP.md` lists a push relay under "Not doing",
because it breaks "no server to run". This records what push would take, so the
work can start here if that changes. Checked 2026-12-26.

Use case: in [justus](https://github.com/AndersCan/justus), someone wants a photo
that no connected phone has. They tap "Ask Sam", and Sam gets a notification to
open the app.

## Recommendation

1. **First, no server.** "Ask Sam" opens the system share sheet with a ready
   message and a link to the item. No permission prompt, no new data shared.
2. **Then push, if people use it.** An opt-in Ekrooh plugin for the phone side,
   plus a small stateless gateway that the app's author runs. Ekrooh hosts nothing.

## Why push needs a server

One phone cannot push to another. Each push goes through Apple (APNs) or Google
(FCM), and the sender must hold a secret:

- **APNs:** a signing key that "must remain private" [1]. A team-scoped key covers
  every app of the team, so it can never ship inside an app.
- **FCM:** an OAuth token from a service account [2], called from "your app server
  or trusted environment" [3].

## Design

1. **Opt in.** The app asks for notification permission and gets a push token.
2. **Wake address.** The phone encrypts `{platform, token, expiry}` with the
   gateway's public key and shares the result with the group. The gateway can open
   it, so it needs no user database. Peers never see the raw token. Make a new
   address per group, so people in two groups cannot tell from the address that it
   is the same phone, and renew it when the app opens. The gateway still can: each
   address opens to the same token.
3. **Ask.** The asking phone picks a holder and posts that wake address to the gateway.
4. **Push.** The gateway checks the expiry, applies a rate limit per address, and
   calls APNs or FCM. The text is fixed and generic: "Someone in an album is asking
   for a photo". The caller cannot supply text.
5. **Transfer.** The holder taps, the app opens, and the normal p2p sync runs.
6. **Answer.** Both apps must run at the same time. If the asker has left, the
   holder's app pushes back "Sam is here now".

The gateway sees IP addresses, tokens and timing. It does not see names, groups or
content. Apple and Google see that a push happened.

Names in the text would need encrypted content that the phone opens before showing
it: on iOS, a Notification Service Extension (about 30 seconds per message [4]).
Leave this out of the first version.

## Platform limits

| Limit                   | iOS                                                                             | Android                                                                                                    |
| ----------------------- | ------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Permission              | Asked at runtime [5]                                                            | `POST_NOTIFICATIONS`, asked at runtime from Android 13 [6]                                                 |
| Waking without a tap    | Do not rely on it: not guaranteed, at most two or three an hour, 30 seconds [7] | A high-priority message may start a foreground service, but not if FCM lowers its priority [8]             |
| App was force-quit      | A background push does not launch it [9]                                        | Not checked                                                                                                |
| Payload                 | 4 KB [10]                                                                       | Not checked                                                                                                |
| Without Google or Apple | None                                                                            | [UnifiedPush](https://unifiedpush.org/developers/spec/android/), where the user installs a distributor app |

So the first version is a visible notification that a person taps, on both systems.

App Review 4.5.4: push "must not be required for the app to function, and should not
be used to send sensitive personal or confidential information" [11]. The app needs
an off switch and must work with push refused.

## What to build

**Ekrooh plugin (`vendor.push`), opt-in**

- Requests: permission state, ask permission, get token. Events: token changed,
  opened from a notification (including a cold start).
- Pattern to copy: `core.permissions` in `plugins/permissions/`,
  `ios/Sources/BareHost/DefaultHostPlugins.swift` and
  `android/src/main/java/to/holepunch/bare/android/DefaultHostPlugins.kt`.
- An app can also register its own host plugin through `HostPluginRegistry`, so a
  trial can live in the app with no Ekrooh change.
- Firebase must be a separate Android module. Apps without push must get no Google
  dependency and no new permission. New Gradle dependencies also need
  `gradle/verification-metadata.xml` updated.

**App**

- The wake address record, readable by members only, and removed when push is off.
- The "Ask" button, shown when no connected peer has the item, and an off switch.
- Push capability on iOS, `google-services.json` on Android.
- New privacy policy and store privacy answers. justus now promises that it "sends
  data to no third-party service"; push makes that untrue.

**Gateway**

- One stateless function plus a short-lived rate-limit counter. No request logs.
- Direct APNs for iOS and FCM for Android. FCM can also reach iOS [12], but then
  Google sees iOS pushes too.

**Accounts:** an APNs key, a Firebase project (Cloud Messaging is no-cost [13]) and
somewhere to host the gateway.

## Risks

- **Removed members keep old wake addresses.** They can send the fixed text until
  the address expires. Keep the expiry short and the rate limit strict.
- **The gateway key is a single point of trust.** With a leaked key, anyone holding a
  wake address can read its push token. Plan key rotation from the start.
- **Asking everyone is noisy.** Ask one or two holders, those seen most recently.

## Not chosen: Holepunch `blind-push`

[`blind-push`](https://registry.npmjs.org/blind-push) 1.3.0 sends encrypted
notifications from Hypercore data. It needs an always-on blind peer as well as a push
forwarder, and [`blind-push-gateway`](https://registry.npmjs.org/blind-push-gateway)
1.0.0 calls itself a proof of concept. Look again if it matures, or if names in the
text become a must.

## Open questions

- Does the vision allow a feature whose gateway the app's author must run?
- How long should a wake address last? Too short, and people who rarely open the app
  cannot be asked, and they are the ones worth asking.
- May a high-priority message start a transfer on Android without a tap? The roadmap
  allows background work only once a transfer has started.

## Sources

1. [Token-based connection to APNs](https://developer.apple.com/documentation/usernotifications/establishing-a-token-based-connection-to-apns)
2. [FCM HTTP v1](https://firebase.google.com/docs/cloud-messaging/send/v2-api)
3. [Firebase Admin setup](https://firebase.google.com/docs/admin/setup)
4. [Modifying content in newly delivered notifications](https://developer.apple.com/documentation/usernotifications/modifying-content-in-newly-delivered-notifications)
5. [Asking permission to use notifications](https://developer.apple.com/documentation/usernotifications/asking-permission-to-use-notifications)
6. [Android notification permission](https://developer.android.com/develop/ui/views/notifications/notification-permission)
7. [Pushing background updates](https://developer.apple.com/documentation/usernotifications/pushing-background-updates-to-your-app) and [generating a remote notification](https://developer.apple.com/documentation/usernotifications/generating-a-remote-notification)
8. [Restrictions on starting a foreground service from the background](https://developer.android.com/develop/background-work/services/fgs/restrictions-bg-start)
9. [`didReceiveRemoteNotification`](<https://developer.apple.com/documentation/uikit/uiapplicationdelegate/application(_:didreceiveremotenotification:fetchcompletionhandler:)>)
10. [Sending notification requests to APNs](https://developer.apple.com/documentation/usernotifications/sending-notification-requests-to-apns)
11. [App Review Guidelines](https://developer.apple.com/app-store/review/guidelines/)
12. [FCM on iOS: certificates and keys](https://firebase.google.com/docs/cloud-messaging/ios/certs)
13. [Firebase pricing](https://firebase.google.com/pricing)
