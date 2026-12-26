# Roadmap

What we plan for Ekrooh, in order. The size in brackets is a rough guess: S, M or L. For what Ekrooh is and is not, see [`vision.md`](../vision.md).

## Status

**Growing.** The main work is letting a transfer that has started finish after you leave the app. [justus](https://github.com/AndersCan/justus), the photo-sharing app built on Ekrooh, proves it. Then comes 1.0.

## Vision

Someone who can build a web page can ship a phone app whose devices talk directly to each other, with no server to run.

Ekrooh starts an app and pauses it, so its author does not have to. When someone leaves while a transfer is running, Ekrooh helps finish it, as far as the phone allows. Otherwise nothing runs in the background. What is sent is the app's business.

## Now

1. **Everyone runs one current version (M).** Ekrooh uses [mantaq](https://github.com/AndersCan/mantaq) for its connection state machine. First mantaq publishes, then Ekrooh releases on that version, then justus upgrades both at once. If mantaq has no new release, we use `@mantaq/core` 0.12.0.

   _Done when:_ an Ekrooh release uses the current `@mantaq/core`, the starter (`examples/vote`) pins that release, and justus on both shares a photo between two devices.

2. **A transfer that has started finishes after you leave the app (L, one phone system at a time).** A new Ekrooh API, proven in justus after the upgrade in item 1. Its design is written down and agreed before the work starts. Background transfers use Wi-Fi only.
   - Android: a user-initiated transfer job on 14 and later, a background service on 10 to 13.
   - iPhone: a short extra time, then a clean pause. On iOS 26 and later, a continued task with visible progress.

   _Done when:_ on real phones, three justus photos arrive after going Home at once, and reopening the app reconnects. On Android 10 to 13, Android 14 and later, and iOS 26 and later, 200 photos arrive with the sending phone locked, a rising count shows, and cancel stops it. Apps that do not use this get no new permission.

3. **A newcomer can trust the page and name the app (S).** The README promises desktop, but only an example exists. Renaming the "Vote" starter is manual. Starting an app stays a copy of the starter, plus one naming step.

   _Done when:_ the README calls desktop an example, and one command renames every "Vote" and `com.example` in the phone projects.

## Next

4. **Apps stop copying the start code (M).** The code that starts and pauses the backend moves into Ekrooh. justus and the starter switch to it during item 2 and prove it.

   _Done when:_ neither has its own `BareRuntime.swift` or worklet start in `MainActivity.kt`, and each pauses and returns on a real phone.

## Later

5. **1.0: updates stop breaking apps (S).** After item 2 is proven in justus.

   _Done when:_ CI passes values between the last release and the new one, both ways. justus and the starter run 1.0.0. The release notes list what is promised. That covers Ekrooh's own surfaces, not `@mantaq/core`, which we pin to an exact version until it reaches its own 1.0.

   Other apps built on Ekrooh do not hold up 1.0. Each moves to it when it needs a fix from a newer release.

## Not doing

- Quiet catch-up, timed wake-ups or an always-on phone. Background work happens only once a transfer has started.
- Desktop or a home computer as a target. Phones come first.
- A push relay or hosted helper. It breaks "no server to run". What push would take: [`research/push-notifications.md`](../research/push-notifications.md).
- Rooms and messages as features. Those belong to the app.
- A Bluetooth plugin, React Native, Flutter or over-the-air updates. No app needs them.
