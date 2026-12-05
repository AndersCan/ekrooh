# Breaking changes

Changes to a stored or wire format that a device or app on another version
can notice. Each entry names the version that first carries the change and
what the other side sees. The full notes are in [CHANGELOG.md](CHANGELOG.md).

## 0.9.0 (date set at release)

- **Sync wire v2.** Each connection starts with a room proof line (`v: 2`),
  and values are sent only after the peer's proof checks out.
  - Who: devices and apps on `@ekrooh/bare` 0.7.0 or earlier.
  - What they see: they still count a 0.9.0 device as connected, but receive
    none of its values. Each device prints "update @ekrooh/bare on both
    devices" when it receives a value from the other version.
  - What to do: update `@ekrooh/bare` to 0.9.0 on every device in the room.
